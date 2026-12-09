import { createHash } from 'node:crypto';

import type { FastifyInstance } from 'fastify';

import {
  buildCutGraph,
  formatCutTime,
  playsInVideoElement,
  validParts,
  type CutRequest,
  type CutResult,
} from '@latent/shared';

import type { AppContext } from './context.js';

/** The folders ComfyUI serves through `/view`, and so can hand a clip back from. */
const VIEWABLE = new Set(['output', 'input', 'temp']);

/**
 * Cutting a video: the kept parts of a clip, exported as a ComfyUI run.
 *
 * The cuts are made in the browser, which is already decoding the clip to play
 * it. This copies the clip into ComfyUI's input folder, where Load Video can
 * read it, and queues the graph `buildCutGraph` makes. The result is a run
 * like any other: it shows on the live bar, and lands in the gallery when it
 * is done.
 */
export function registerCutRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post<{ Body: Partial<CutRequest> }>('/api/cut', async (request, reply) => {
    const body = request.body ?? {};
    const source = body.source;
    if (!source?.filename || !playsInVideoElement(source.filename)) {
      return reply.code(400).send({ error: 'Choose a video to cut.' } satisfies CutResult);
    }
    const type = source.type ?? 'output';
    if (!VIEWABLE.has(type)) {
      return reply.code(400).send({ error: 'That clip is not one ComfyUI can hand back.' });
    }
    const parts = validParts(body.parts);
    if (!parts) {
      return reply.code(400).send({
        error: 'The parts to keep have to be in order, inside the clip, and not overlap.',
      } satisfies CutResult);
    }
    const mode = body.mode === 'separate' ? 'separate' : 'join';
    const name = cleanName(body.name) || source.filename.replace(/\.[^.]+$/, '');

    /*
     * Copied under a name that belongs to the clip, so cutting the same clip
     * again replaces the copy instead of piling up another one each time.
     */
    let clip: string;
    try {
      const response = await ctx.orchestrator.client.view({
        filename: source.filename,
        subfolder: source.subfolder ?? '',
        type: type as 'output',
      });
      if (!response.ok) throw new Error('ComfyUI could not hand that clip back.');
      const bytes = Buffer.from(await response.arrayBuffer());
      const extension = (source.filename.split('.').pop() ?? 'mp4').toLowerCase();
      const key = createHash('sha1')
        .update(`${type}/${source.subfolder ?? ''}/${source.filename}`)
        .digest('hex')
        .slice(0, 12);
      const uploaded = await ctx.orchestrator.client.uploadImage(
        bytes,
        `latent-cut-${key}.${extension}`,
        { type: 'input', overwrite: true, contentType: `video/${extension}` },
      );
      clip = uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name;
    } catch (cause) {
      return {
        error: cause instanceof Error ? cause.message : 'Could not copy the clip to ComfyUI.',
      } satisfies CutResult;
    }

    const objectInfo = await ctx.orchestrator.objectInfo().catch(() => ({}));
    const built = buildCutGraph(clip, parts, objectInfo, {
      mode,
      prefix: `Latent/cut/${slug(name)}`,
    });
    if ('error' in built) return { error: built.error } satisfies CutResult;

    const seconds = parts.reduce((total, part) => total + (part.end - part.start), 0);
    const what =
      mode === 'separate'
        ? `${parts.length} part${parts.length === 1 ? '' : 's'}, each on its own`
        : `${parts.length} part${parts.length === 1 ? '' : 's'}, ${formatCutTime(seconds)}`;
    try {
      const result = await ctx.orchestrator.submit({
        graph: built.graph,
        workflowId: null,
        workflowName: 'Cut',
        title: `${name} — cut: ${what}`,
        values: {},
        seeds: {},
        params: parts.map((part, index) => ({
          key: `part${index + 1}`,
          label: `Part ${index + 1}`,
          value: `${formatCutTime(part.start)} – ${formatCutTime(part.end)}`,
          primary: index < 3,
        })),
      });
      return { generationId: result.generationId } satisfies CutResult;
    } catch (cause) {
      return {
        error: cause instanceof Error ? cause.message : 'ComfyUI refused the cut.',
      } satisfies CutResult;
    }
  });
}

/** A name for the export: printable, one line, not absurdly long. */
function cleanName(value: unknown): string {
  if (typeof value !== 'string') return '';
  // Control characters out by code point: a name is one printable line.
  const printable = [...value].filter((char) => char.charCodeAt(0) >= 0x20).join('');
  return printable.trim().slice(0, 80);
}

function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'clip'
  );
}
