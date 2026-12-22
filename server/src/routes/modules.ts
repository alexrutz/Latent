import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import {
  friendlyFieldNames,
  isApiScope,
  MODULE_API_VERSION,
  resolveInputs,
  type ApiScope,
  type GenerationRecord,
  type ModuleLogLine,
  type ModulesResponse,
} from '@latent/shared';

import { LlamaClient } from '../chat/llama.js';
import { allowed } from '../modules/access.js';
import type { ModuleRegistry } from '../modules/registry.js';
import type { AppContext } from './context.js';
import { toConfig } from './connections.js';
import { queueBatch } from './generate.js';

/** How long a signed file address works. */
const FILE_URL_SECONDS = 6 * 60 * 60;
/** A module's storage, all keys together. */
const MAX_STORAGE_BYTES = 20 * 1024 * 1024;
const MAX_VALUE_BYTES = 1024 * 1024;
const MAX_JOBS = 16;

/** The `/api/v1` routes reached with a signed address rather than a sign-in. */
export const SIGNED_V1_PATHS = new Set(['/api/v1/files/view', '/api/v1/files/thumb']);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.wasm': 'application/wasm',
};

/**
 * What a module page may load: its own files and Latent's signed addresses,
 * nothing from the internet, and nothing that leaves through a form.
 */
const MODULE_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

function typeOf(path: string): string {
  const dot = path.lastIndexOf('.');
  return TYPES[path.slice(dot).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Modules: Latent's own screens for them, their files, and `/api/v1`.
 *
 * `/api/modules` and `/api/keys` are for Latent's page (signed in, like
 * every other `/api` route). `/modules/<id>/<signature>/…` serves a module's
 * files to its sealed page, which carries no sign-in — the signature in the
 * address is what lets it in. `/api/v1` is what modules, keys and the
 * developer's AI use: see `guardV1` for who may do what.
 */
export function registerModuleRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  registry: ModuleRegistry,
): void {
  const response = (): ModulesResponse => ({
    folders: registry.folders(),
    modules: registry.list(),
    apiVersion: MODULE_API_VERSION,
  });

  /* ---------------------------------------------------------------- */
  /* Latent's own page                                                 */
  /* ---------------------------------------------------------------- */

  app.get('/api/modules', async () => response());

  app.post('/api/modules/reload', async () => {
    registry.scan();
    return response();
  });

  app.post<{ Body: { path?: unknown } }>('/api/modules/folders', async (request, reply) => {
    const path = typeof request.body?.path === 'string' ? request.body.path.trim() : '';
    if (!path || !isAbsolute(path)) {
      return reply
        .code(400)
        .send({ error: 'Give the whole path of a folder, like D:\\AI\\latent-modules.' });
    }
    if (!existsSync(path) || !statSync(path).isDirectory()) {
      return reply
        .code(400)
        .send({ error: `There is no folder at ${path} on the machine Latent runs on.` });
    }
    ctx.store.addModuleFolder(resolve(path));
    registry.scan();
    return response();
  });

  app.delete<{ Body: { path?: unknown } }>('/api/modules/folders', async (request, reply) => {
    const path = typeof request.body?.path === 'string' ? request.body.path : '';
    if (!ctx.store.removeModuleFolder(path)) {
      return reply.code(404).send({ error: 'That folder is not in the list.' });
    }
    registry.scan();
    return response();
  });

  app.put<{ Params: { id: string }; Body: { enabled?: unknown } }>(
    '/api/modules/:id/enabled',
    async (request, reply) => {
      if (typeof request.body?.enabled !== 'boolean') {
        return reply.code(400).send({ error: 'Say whether it is on: {"enabled": true}.' });
      }
      ctx.store.setModuleEnabled(request.params.id, request.body.enabled);
      return response();
    },
  );

  app.get<{ Params: { id: string }; Querystring: { since?: string } }>(
    '/api/modules/:id/log',
    async (request) => ({
      lines: registry.readLog(request.params.id, Number(request.query.since) || 0),
    }),
  );

  /** What a module page wrote or threw, passed on by Latent's page. */
  app.post<{ Params: { id: string }; Body: { lines?: unknown } }>(
    '/api/modules/:id/log',
    async (request, reply) => {
      const lines = Array.isArray(request.body?.lines) ? request.body.lines : [];
      const clean = lines
        .slice(0, 200)
        .map((line) => line as Partial<ModuleLogLine>)
        .filter((line) => typeof line?.text === 'string')
        .map((line) => ({
          level: line.level === 'error' || line.level === 'warn' ? line.level : ('info' as const),
          text: String(line.text),
        }));
      registry.log(request.params.id, clean);
      return reply.code(204).send();
    },
  );

  app.get('/api/keys', async () => ({ keys: ctx.store.listApiKeys() }));

  app.post<{ Body: { name?: unknown; scopes?: unknown } }>('/api/keys', async (request, reply) => {
    const name =
      typeof request.body?.name === 'string' ? request.body.name.trim().slice(0, 60) : '';
    const scopes = Array.isArray(request.body?.scopes)
      ? [...new Set(request.body.scopes.filter(isApiScope))]
      : [];
    if (!name) return reply.code(400).send({ error: 'Give the key a name, like "OpenClaw".' });
    if (scopes.length === 0) return reply.code(400).send({ error: 'Choose what the key may do.' });
    return reply.code(201).send(ctx.store.createApiKey(name, scopes as ApiScope[]));
  });

  app.delete<{ Params: { id: string } }>('/api/keys/:id', async (request, reply) => {
    if (!ctx.store.deleteApiKey(request.params.id)) {
      return reply.code(404).send({ error: 'No such key.' });
    }
    return reply.code(204).send();
  });

  /* ---------------------------------------------------------------- */
  /* A module's files, for its sealed page                             */
  /* ---------------------------------------------------------------- */

  /** The bridge a module page includes: `<script src="/modules/sdk/latent-sdk.js">`. */
  app.get('/modules/sdk/latent-sdk.js', async (_request, reply) => {
    const path = join(ctx.config.kitDir, 'latent-sdk.js');
    if (!existsSync(path))
      return reply.code(404).send('latent-sdk.js is missing from modules-kit.');
    return reply
      .header('content-type', 'text/javascript; charset=utf-8')
      .header('cache-control', 'no-cache')
      .send(readFileSync(path));
  });

  app.get<{ Params: { id: string; sig: string; '*': string } }>(
    '/modules/:id/:sig/*',
    async (request, reply) => {
      const { id, sig } = request.params;
      if (!registry.verifyModule(id, sig)) {
        return reply.code(403).send('This address has expired: open the module from Latent again.');
      }
      const path = registry.file(id, request.params['*'] || 'index.html');
      if (!path) return reply.code(404).send('There is no such file in the module.');
      return reply
        .header('content-type', typeOf(path))
        .header('content-security-policy', MODULE_CSP)
        .header('x-content-type-options', 'nosniff')
        .header('cache-control', 'no-cache')
        .send(createReadStream(path));
    },
  );

  /* ---------------------------------------------------------------- */
  /* /api/v1                                                           */
  /* ---------------------------------------------------------------- */

  /** A file's signed addresses: full size, and a small picture of it. */
  const signedFile = (root: string, path: string) => {
    const exp = Math.floor(Date.now() / 1000) + FILE_URL_SECONDS;
    const query = (kind: string) => {
      const sig = registry.sign(`${kind}:${root}/${path}:${exp}`);
      return new URLSearchParams({ root, path, exp: String(exp), sig }).toString();
    };
    return {
      url: `/api/v1/files/view?${query('view')}`,
      thumbUrl: `/api/v1/files/thumb?${query('thumb')}`,
    };
  };

  const fileOf = (image: GenerationRecord['images'][number]) => {
    const subfolder = (image.subfolder ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const root = image.type ?? 'output';
    const path = subfolder ? `${subfolder}/${image.filename}` : image.filename;
    return {
      ...(typeof image.id === 'number' ? { id: image.id } : {}),
      name: image.filename,
      kind: image.kind ?? 'image',
      root,
      path,
      rating: image.rating ?? 0,
      ...signedFile(root, path),
    };
  };

  const runOf = (record: GenerationRecord) => ({
    id: record.id,
    status: record.status,
    error: record.error,
    title: record.title,
    workflow: record.workflowName,
    createdAt: record.createdAt,
    completedAt: record.completedAt,
    settings: record.params.map((param) => ({ label: param.label, value: param.value })),
    files: record.images.map(fileOf),
  });

  app.get('/api/v1', async (request) => ({
    apiVersion: MODULE_API_VERSION,
    via: request.access?.via,
    scopes: [...(request.access?.scopes ?? [])],
    module: request.access?.moduleId ?? null,
  }));

  app.get<{ Querystring: { limit?: string; cursor?: string; kind?: string } }>(
    '/api/v1/gallery',
    async (request, reply) => {
      if (!allowed(request, reply, 'gallery:read')) return;
      const limit = Number(request.query.limit ?? 20);
      const page = ctx.store.listGenerations({
        limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : 20,
        cursor: request.query.cursor ?? null,
        ...(request.query.kind === 'video' ? { kind: 'video' as const } : {}),
      });
      return { items: page.items.map(runOf), nextCursor: page.nextCursor };
    },
  );

  app.get<{ Params: { id: string } }>('/api/v1/gallery/:id', async (request, reply) => {
    if (!allowed(request, reply, 'gallery:read')) return;
    const record = ctx.store.getGeneration(request.params.id);
    if (!record) return reply.code(404).send({ error: 'No run with that id.' });
    return runOf(record);
  });

  /** Rate one file of a run: the same as tapping the stars, archiving included. */
  app.put<{ Params: { id: string }; Body: { file?: unknown; rating?: unknown } }>(
    '/api/v1/gallery/:id/rating',
    async (request, reply) => {
      if (!allowed(request, reply, 'gallery:write')) return;
      const record = ctx.store.getGeneration(request.params.id);
      if (!record) return reply.code(404).send({ error: 'No run with that id.' });
      const wanted = request.body?.file;
      const image =
        record.images.find((candidate) => candidate.id === wanted) ??
        record.images.find((candidate) => candidate.filename === wanted) ??
        (wanted === undefined ? record.images[0] : undefined);
      if (!image) return reply.code(404).send({ error: 'That file is not in this run.' });
      const answer = await app.inject({
        method: 'PUT',
        url: `/api/gallery/${encodeURIComponent(record.id)}/rating`,
        headers: { authorization: `Bearer ${ctx.auth.issueToken() ?? ''}` },
        payload: { image, rating: request.body?.rating },
      });
      if (answer.statusCode >= 400) {
        return reply.code(answer.statusCode).send(answer.json());
      }
      const updated = ctx.store.getGeneration(record.id);
      return updated ? runOf(updated) : reply.code(404).send({ error: 'The run went away.' });
    },
  );

  /** A workflow and its inputs, under the names a job can use. */
  const describeWorkflow = (id: string) => {
    const detail = ctx.store.getWorkflow(id);
    if (!detail) return null;
    const names = friendlyFieldNames(detail.schema.fields);
    return {
      id: detail.id,
      name: detail.name,
      inputs: detail.schema.fields
        .filter((field) => !field.hidden)
        .map((field) => ({
          name: names.get(field.id),
          id: field.id,
          label: field.label,
          role: field.role,
          type: field.control,
          default: detail.lastValues?.[field.id] ?? field.defaultValue,
          ...(field.options ? { options: field.options } : {}),
          ...(field.min !== undefined ? { min: field.min } : {}),
          ...(field.max !== undefined ? { max: field.max } : {}),
        })),
    };
  };

  const findWorkflow = (wanted: string) => {
    const all = ctx.store.listWorkflows();
    return (
      all.find((workflow) => workflow.id === wanted) ??
      all.find((workflow) => workflow.name.toLowerCase() === wanted.toLowerCase()) ??
      null
    );
  };

  app.get('/api/v1/workflows', async (request, reply) => {
    if (!allowed(request, reply, 'generate')) return;
    return {
      workflows: ctx.store
        .listWorkflows()
        .filter((workflow) => workflow.visible)
        .map((workflow) => describeWorkflow(workflow.id))
        .filter(Boolean),
    };
  });

  app.post<{
    Body: { workflow?: unknown; inputs?: unknown; count?: unknown; seed?: unknown };
  }>('/api/v1/jobs', async (request, reply) => {
    if (!allowed(request, reply, 'generate')) return;
    const body = request.body ?? {};
    const workflow = typeof body.workflow === 'string' ? findWorkflow(body.workflow) : null;
    if (!workflow) {
      return reply.code(400).send({
        error: `Name a workflow by id or name. There are: ${ctx.store
          .listWorkflows()
          .map((item) => `"${item.name}"`)
          .join(', ')}.`,
      });
    }
    const detail = ctx.store.getWorkflow(workflow.id)!;
    const inputs =
      typeof body.inputs === 'object' && body.inputs !== null && !Array.isArray(body.inputs)
        ? (body.inputs as Record<string, unknown>)
        : {};
    const resolved = resolveInputs(detail.schema.fields, inputs);
    if ('error' in resolved) return reply.code(400).send({ error: resolved.error });
    const count = Math.min(Math.max(Math.floor(Number(body.count ?? 1)) || 1, 1), MAX_JOBS);
    const queued = await queueBatch(ctx, {
      workflowId: workflow.id,
      values: { ...detail.lastValues, ...resolved.values } as GenerationRecord['values'],
      randomizeSeeds: body.seed !== 'keep',
      lockedSeedFields: [],
      batchCount: count,
    });
    if ('notFound' in queued) return reply.code(404).send({ error: 'That workflow is gone.' });
    if (queued.error && queued.generationIds.length === 0) {
      return reply.code(502).send({ error: queued.error });
    }
    return reply
      .code(202)
      .send({ jobs: queued.generationIds, ...(queued.error ? { warning: queued.error } : {}) });
  });

  app.get<{ Params: { id: string } }>('/api/v1/jobs/:id', async (request, reply) => {
    if (!allowed(request, reply, 'generate')) return;
    const record = ctx.store.getGeneration(request.params.id);
    if (!record) return reply.code(404).send({ error: 'No job with that id.' });
    return runOf(record);
  });

  /** Signed addresses for files in the folders comfyllama lets the browser read. */
  app.post<{ Body: { references?: unknown } }>('/api/v1/files/sign', async (request, reply) => {
    if (!allowed(request, reply, 'media:read')) return;
    const references = Array.isArray(request.body?.references) ? request.body.references : [];
    const files = references
      .filter((reference): reference is string => typeof reference === 'string')
      .slice(0, 500)
      .map((reference) => {
        const cut = reference.indexOf('/');
        if (cut <= 0 || reference.split('/').includes('..'))
          return { reference, error: 'Not a folder/path reference.' };
        const root = reference.slice(0, cut);
        const path = reference.slice(cut + 1);
        return { reference, ...signedFile(root, path) };
      });
    return { files };
  });

  /** A file, by its signed address: the page's `<img>` and `<video>` carry no sign-in. */
  const serveSigned =
    (kind: 'view' | 'thumb') =>
    async (
      request: FastifyRequest<{
        Querystring: { root?: string; path?: string; exp?: string; sig?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const { root = '', path = '', exp = '', sig = '' } = request.query;
      const expires = Number(exp);
      if (
        !root ||
        !path ||
        !Number.isFinite(expires) ||
        expires < Date.now() / 1000 ||
        !registry.verify(`${kind}:${root}/${path}:${expires}`, sig)
      ) {
        return reply.code(403).send({ error: 'This file address has expired or is not valid.' });
      }
      const comfy = ctx.orchestrator.client;
      let upstream: Response;
      try {
        if (kind === 'thumb') {
          upstream = await comfy.browseThumbnail(root, path);
        } else if (root === 'output' || root === 'input' || root === 'temp') {
          const cut = path.lastIndexOf('/');
          upstream = await comfy.view(
            {
              filename: cut < 0 ? path : path.slice(cut + 1),
              subfolder: cut < 0 ? '' : path.slice(0, cut),
              type: root,
            },
            request.headers.range ? { range: request.headers.range } : undefined,
          );
        } else {
          upstream = await comfy.browseFile(
            root,
            path,
            request.headers.range ? { range: request.headers.range } : undefined,
          );
        }
      } catch {
        return reply.code(404).send({ error: 'That file could not be read.' });
      }
      if (!upstream.ok || !upstream.body) {
        return reply
          .code(upstream.status === 404 ? 404 : 502)
          .send({ error: 'That file could not be read.' });
      }
      reply
        .code(upstream.status === 206 ? 206 : 200)
        .header('content-type', upstream.headers.get('content-type') ?? typeOf(path))
        .header('accept-ranges', 'bytes')
        .header('cache-control', 'private, max-age=3600');
      for (const name of ['content-range', 'content-length']) {
        const value = upstream.headers.get(name);
        if (value) reply.header(name, value);
      }
      return reply.send(Readable.fromWeb(upstream.body as WebReadableStream<Uint8Array>));
    };

  app.get('/api/v1/files/view', serveSigned('view'));
  app.get('/api/v1/files/thumb', serveSigned('thumb'));

  /* A module's own shelf of saved values. */

  const storageOwner = (request: FastifyRequest, reply: FastifyReply): string | null => {
    const id = request.access?.moduleId;
    if (!id) {
      void reply.code(400).send({
        error: 'Which module’s storage? A key names it with ?module=<id>.',
      });
      return null;
    }
    return id;
  };

  app.get('/api/v1/storage', async (request, reply) => {
    const owner = storageOwner(request, reply);
    if (!owner) return;
    return { keys: ctx.store.moduleStorageKeys(owner) };
  });

  app.get<{ Params: { key: string } }>('/api/v1/storage/:key', async (request, reply) => {
    const owner = storageOwner(request, reply);
    if (!owner) return;
    const value = ctx.store.moduleStorageGet(owner, request.params.key);
    return {
      key: request.params.key,
      value: value === undefined ? null : value,
      found: value !== undefined,
    };
  });

  app.put<{ Params: { key: string }; Body: { value?: unknown } }>(
    '/api/v1/storage/:key',
    async (request, reply) => {
      const owner = storageOwner(request, reply);
      if (!owner) return;
      const key = request.params.key;
      if (key.length === 0 || key.length > 200) {
        return reply.code(400).send({ error: 'A storage key is 1 to 200 characters.' });
      }
      const text = JSON.stringify(request.body?.value ?? null);
      if (text.length > MAX_VALUE_BYTES) {
        return reply.code(413).send({ error: 'One value may be at most 1 MB.' });
      }
      const current = ctx.store.moduleStorageGet(owner, key);
      const before = current === undefined ? 0 : key.length + JSON.stringify(current).length;
      if (
        ctx.store.moduleStorageBytes(owner) - before + key.length + text.length >
        MAX_STORAGE_BYTES
      ) {
        return reply.code(413).send({ error: 'A module may keep at most 20 MB.' });
      }
      ctx.store.moduleStorageSet(owner, key, request.body?.value ?? null);
      return { key, saved: true };
    },
  );

  app.delete<{ Params: { key: string } }>('/api/v1/storage/:key', async (request, reply) => {
    const owner = storageOwner(request, reply);
    if (!owner) return;
    return {
      key: request.params.key,
      removed: ctx.store.moduleStorageDelete(owner, request.params.key),
    };
  });

  /** One question to the connected model server, one answer. */
  app.post<{ Body: { prompt?: unknown; system?: unknown; maxTokens?: unknown } }>(
    '/api/v1/llm',
    async (request, reply) => {
      if (!allowed(request, reply, 'llm')) return;
      const prompt = typeof request.body?.prompt === 'string' ? request.body.prompt : '';
      if (!prompt.trim()) return reply.code(400).send({ error: 'Send a "prompt" to ask.' });
      const active = ctx.store.getActiveConnection('llama');
      if (!active) {
        return reply
          .code(503)
          .send({ error: 'No model server is chosen in Latent (Connections).' });
      }
      const client = new LlamaClient(toConfig(active), ctx.store.getSettings().chat);
      try {
        const maxTokens = Number(request.body?.maxTokens);
        const { answer: text } = await client.complete(
          typeof request.body?.system === 'string'
            ? request.body.system
            : 'You are a helpful assistant.',
          prompt,
          Number.isFinite(maxTokens) && maxTokens > 0
            ? { maxTokens: Math.min(maxTokens, 32_000) }
            : {},
        );
        return { text };
      } catch (error) {
        return reply
          .code(502)
          .send({ error: error instanceof Error ? error.message : 'The model did not answer.' });
      } finally {
        await client.close();
      }
    },
  );

  /* For a developer — you, or the AI writing modules for you. */

  app.get('/api/v1/modules', async (request, reply) => {
    if (!allowed(request, reply, 'modules')) return;
    return response();
  });

  app.post('/api/v1/modules/reload', async (request, reply) => {
    if (!allowed(request, reply, 'modules')) return;
    registry.scan();
    return response();
  });

  app.post<{ Body: { path?: unknown } }>('/api/v1/modules/check', async (request, reply) => {
    if (!allowed(request, reply, 'modules')) return;
    const path = typeof request.body?.path === 'string' ? request.body.path : '';
    if (!path)
      return reply.code(400).send({ error: 'Send the "path" of the module folder or zip.' });
    const result = registry.checkPath(path);
    if ('error' in result) return reply.code(400).send(result);
    return result.info;
  });

  app.get<{ Params: { id: string }; Querystring: { since?: string } }>(
    '/api/v1/modules/:id/log',
    async (request, reply) => {
      if (!allowed(request, reply, 'modules')) return;
      return { lines: registry.readLog(request.params.id, Number(request.query.since) || 0) };
    },
  );

  /** The guide, the SDK's types and the examples, as this Latent has them. */
  app.get('/api/v1/kit', async (request, reply) => {
    if (!allowed(request, reply, 'modules')) return;
    return { files: kitFiles(ctx.config.kitDir) };
  });

  app.get<{ Params: { '*': string } }>('/api/v1/kit/*', async (request, reply) => {
    if (!allowed(request, reply, 'modules')) return;
    const root = resolve(ctx.config.kitDir);
    const target = resolve(root, request.params['*']);
    if (!target.startsWith(root + sep) || !existsSync(target) || !statSync(target).isFile()) {
      return reply
        .code(404)
        .send({ error: 'No such file in the module kit. GET /api/v1/kit lists them.' });
    }
    return reply.header('content-type', typeOf(target)).send(readFileSync(target));
  });

  mkdirSync(ctx.config.modulesDir, { recursive: true });
}

function kitFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, prefix: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(dir, entry.name), path);
      else found.push(path);
    }
  };
  walk(root, '');
  return found.sort();
}
