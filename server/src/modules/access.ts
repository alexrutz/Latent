import type { FastifyReply, FastifyRequest } from 'fastify';

import { API_SCOPES, type ApiScope } from '@latent/shared';

import type { AppContext } from '../routes/context.js';
import type { ModuleRegistry } from './registry.js';

/** Who is asking on `/api/v1`, and what they may do. */
export interface Access {
  via: 'session' | 'key';
  scopes: ReadonlySet<ApiScope>;
  /** The module the request is made for: its storage, its log. */
  moduleId: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    access?: Access;
  }
}

/** The header Latent's own page sets when it calls on behalf of a module. */
export const MODULE_HEADER = 'x-latent-module';

const ALL_SCOPES = new Set<ApiScope>(API_SCOPES.map((scope) => scope.value));

/**
 * The gate in front of `/api/v1`: a key, or Latent's own signed-in page.
 *
 * - A key (`Authorization: Bearer lat_…`) may do what its scopes say, and
 *   nothing outside `/api/v1` — it is checked here and nowhere else, so it
 *   opens no other route whatever it is presented to.
 * - The signed-in page calling for a module sends the module's id in
 *   `x-latent-module`; it may then do what that module's manifest asks for,
 *   and only while the module is loaded and switched on. The page is
 *   Latent's own code, which is why it is trusted to say which module it is
 *   speaking for: the module's sealed frame cannot reach this API at all.
 * - The signed-in page on its own may do everything here.
 */
export function guardV1(ctx: AppContext, registry: ModuleRegistry) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const header = request.headers.authorization ?? '';
    const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1] ?? '';
    if (bearer.startsWith('lat_')) {
      const key = ctx.store.useApiKey(bearer);
      if (!key) {
        await reply
          .code(401)
          .send({ error: 'That API key is not known. Make one in Settings → Modules.' });
        return;
      }
      request.access = { via: 'key', scopes: new Set(key.scopes), moduleId: moduleParam(request) };
      return;
    }
    if (!ctx.auth.isAuthenticated(request)) {
      await reply
        .code(401)
        .send({ error: 'Sign in, or send an API key as "Authorization: Bearer lat_…".' });
      return;
    }
    const moduleId = request.headers[MODULE_HEADER];
    if (typeof moduleId === 'string' && moduleId !== '') {
      const manifest = registry.active(moduleId);
      if (!manifest) {
        await reply
          .code(403)
          .send({ error: `The module "${moduleId}" is not loaded or is switched off.` });
        return;
      }
      request.access = {
        via: 'session',
        scopes: new Set(manifest.permissions ?? []),
        moduleId,
      };
      return;
    }
    request.access = { via: 'session', scopes: ALL_SCOPES, moduleId: moduleParam(request) };
  };
}

/** A developer's key names the module it works on with `?module=`. */
function moduleParam(request: FastifyRequest): string | null {
  const value = (request.query as Record<string, unknown> | undefined)?.module;
  return typeof value === 'string' && value !== '' ? value : null;
}

/** True when the request may do `scope`; otherwise answers 403 and returns false. */
export function allowed(request: FastifyRequest, reply: FastifyReply, scope: ApiScope): boolean {
  if (request.access?.scopes.has(scope)) return true;
  const label = API_SCOPES.find((entry) => entry.value === scope)?.label ?? scope;
  void reply.code(403).send({
    error:
      request.access?.via === 'key'
        ? `This key may not "${label}" (scope "${scope}"). Make a key with that scope in Settings → Modules.`
        : `This module may not "${label}": add "${scope}" to "permissions" in its latent-module.json.`,
  });
  return false;
}
