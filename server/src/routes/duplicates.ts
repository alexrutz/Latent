import type { FastifyInstance } from 'fastify';

import {
  comfyRefOf,
  fileKey,
  type DuplicateKind,
  type DuplicateScanStatus,
  type RemoveCopiesResult,
  type RemoveCopy,
} from '@latent/shared';

import { ComfyError } from '../comfy/client.js';
import type { AppContext } from './context.js';

const KINDS = new Set<DuplicateKind>(['image', 'video', 'audio']);

/** What to say when comfyllama answers with nothing at these addresses. */
const NO_COMFYLLAMA =
  'Finding duplicates needs comfyllama on the ComfyUI machine, updated: restart ComfyUI from the Supervisor to bring it up to date.';

/**
 * Identical files in the folders ComfyUI's machine lets the browser read.
 *
 * comfyllama does the work, on the machine the files are on: the scan runs
 * there in the background, and removal re-checks every copy against the one
 * kept before it goes. What Latent adds is the gallery: which runs show a
 * file (so the scan can say so, and the default keeps that copy), and moving
 * a removed copy's runs onto the copy that stayed, so no run loses its
 * picture.
 */
export function registerDuplicateRoutes(app: FastifyInstance, ctx: AppContext): void {
  const client = () => ctx.orchestrator.client;

  /** The gallery runs that show a file, for the files ComfyUI serves. */
  const usesOf = (file: { root: string; path: string }) => {
    const ref = comfyRefOf(file);
    return ref ? ctx.store.galleryUsesOf(ref) : [];
  };

  const withGallery = (status: DuplicateScanStatus): DuplicateScanStatus => {
    if (!status.result) return status;
    return {
      ...status,
      result: {
        ...status.result,
        groups: status.result.groups.map((group) => ({
          ...group,
          files: group.files.map((file) => {
            const gallery = usesOf(file);
            return gallery.length > 0 ? { ...file, gallery } : file;
          }),
        })),
      },
    };
  };

  const failed = (cause: unknown) => {
    if (cause instanceof ComfyError && (cause.status === 404 || cause.status === 405)) {
      return { status: 502, error: NO_COMFYLLAMA };
    }
    if (cause instanceof ComfyError && cause.status === 400) {
      const detail = cause.detail as { error?: string } | undefined;
      return { status: 400, error: detail?.error ?? cause.message };
    }
    return {
      status: 502,
      error: cause instanceof Error ? cause.message : 'ComfyUI did not answer.',
    };
  };

  app.get('/api/duplicates', async (_request, reply) => {
    try {
      return withGallery(await client().duplicatesStatus());
    } catch (cause) {
      const { status, error } = failed(cause);
      return reply.code(status).send({ error });
    }
  });

  app.post<{ Body: { roots?: unknown; kinds?: unknown } }>(
    '/api/duplicates/scan',
    async (request, reply) => {
      const body = request.body ?? {};
      const roots = Array.isArray(body.roots)
        ? body.roots.filter((root): root is string => typeof root === 'string' && root !== '')
        : [];
      const kinds = Array.isArray(body.kinds)
        ? body.kinds.filter((kind): kind is DuplicateKind => KINDS.has(kind as DuplicateKind))
        : [];
      try {
        return withGallery(
          await client().startDuplicates({
            ...(roots.length > 0 ? { roots } : {}),
            ...(kinds.length > 0 ? { kinds } : {}),
          }),
        );
      } catch (cause) {
        const { status, error } = failed(cause);
        return reply.code(status).send({ error });
      }
    },
  );

  app.delete('/api/duplicates/scan', async (_request, reply) => {
    try {
      return await client().cancelDuplicates();
    } catch (cause) {
      const { status, error } = failed(cause);
      return reply.code(status).send({ error });
    }
  });

  app.post<{ Body: { remove?: unknown } }>('/api/duplicates/remove', async (request, reply) => {
    const wanted = Array.isArray(request.body?.remove) ? request.body.remove : null;
    if (!wanted || wanted.length === 0) {
      return reply.code(400).send({ error: 'Say which copies to remove.' });
    }
    const valid = (value: unknown): value is RemoveCopy => {
      const item = value as Partial<RemoveCopy> | null;
      return (
        typeof item?.root === 'string' &&
        typeof item.path === 'string' &&
        typeof item.keep?.root === 'string' &&
        typeof item.keep.path === 'string'
      );
    };
    const requests = wanted.filter(valid);
    if (requests.length !== wanted.length) {
      return reply
        .code(400)
        .send({ error: 'Each copy needs its folder, its path and the copy kept.' });
    }

    /*
     * A copy the gallery shows can only go if the kept copy is one the
     * gallery can show instead: in ComfyUI's output, input or temp folder.
     * Otherwise those runs would be left pointing at nothing.
     */
    const skipped: RemoveCopiesResult['skipped'] = [];
    const allowed = requests.filter((item) => {
      if (usesOf(item).length > 0 && !comfyRefOf(item.keep)) {
        skipped.push({
          root: item.root,
          path: item.path,
          reason:
            'The gallery shows this copy, and the one kept is in a folder the gallery cannot show. Keep this one instead.',
        });
        return false;
      }
      return true;
    });

    let result: Omit<RemoveCopiesResult, 'galleryMoved'> = { removed: [], skipped: [] };
    if (allowed.length > 0) {
      try {
        result = await client().removeCopies(allowed);
      } catch (cause) {
        const { status, error } = failed(cause);
        return reply.code(status).send({ error });
      }
    }

    // Each removed copy's runs now show the copy that stayed.
    const keepOf = new Map(allowed.map((item) => [fileKey(item), item.keep]));
    let galleryMoved = 0;
    for (const removed of result.removed) {
      const from = comfyRefOf(removed);
      const keep = keepOf.get(fileKey(removed));
      const to = keep ? comfyRefOf(keep) : null;
      if (from && to) galleryMoved += ctx.store.repointImages(from, to);
    }
    request.log.info(
      { removed: result.removed.length, skipped: result.skipped.length + skipped.length },
      'Removed duplicate copies',
    );
    return {
      removed: result.removed,
      skipped: [...skipped, ...result.skipped],
      galleryMoved,
    } satisfies RemoveCopiesResult;
  });
}
