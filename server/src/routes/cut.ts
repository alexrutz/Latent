import { createHash } from 'node:crypto';

import type { FastifyInstance } from 'fastify';

import {
  buildCutGraph,
  cleanCutFolder,
  cutPrefix,
  DEFAULT_CUT_FOLDER,
  formatCutTime,
  playsInVideoElement,
  referenceParts,
  referenceToImage,
  validParts,
  validSize,
  type ComfyImageRef,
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

    /*
     * Where the clip is: a gallery file, or a file picked in the folder
     * browser. A browsed file in ComfyUI's own folders is the same as a
     * gallery one; anywhere else, it is fetched through comfyllama.
     */
    let source: ComfyImageRef | null = body.source ?? null;
    let browsed: { root: string; path: string } | null = null;
    if (!source && typeof body.reference === 'string') {
      source = referenceToImage(body.reference);
      if (!source) browsed = referenceParts(body.reference);
    }
    const filename = source?.filename ?? browsed?.path.split('/').pop() ?? '';
    if (!filename || !playsInVideoElement(filename) || (!source && !browsed)) {
      return reply.code(400).send({ error: 'Choose a video to cut.' } satisfies CutResult);
    }
    const type = source?.type ?? 'output';
    if (source && !VIEWABLE.has(type)) {
      return reply.code(400).send({ error: 'That clip is not one ComfyUI can hand back.' });
    }
    const parts = validParts(body.parts);
    if (!parts) {
      return reply.code(400).send({
        error: 'The parts to keep have to be in order, inside the clip, and not overlap.',
      } satisfies CutResult);
    }
    const mode = body.mode === 'separate' ? 'separate' : 'join';
    const folder =
      body.folder === undefined || body.folder === null
        ? DEFAULT_CUT_FOLDER
        : cleanCutFolder(body.folder);
    if (folder === null) {
      return reply.code(400).send({
        error:
          'That folder cannot be used: it has to be a folder inside ComfyUI’s output folder, without “..”, a drive letter or characters like : * ? " < > |.',
      } satisfies CutResult);
    }
    // Absent is "keep the clip's size"; present but nonsense is a mistake to say out loud.
    const size = body.size === undefined || body.size === null ? null : validSize(body.size);
    if (body.size && !size) {
      return reply.code(400).send({
        error: 'The size to scale to has to be even on both sides, between 16 and 8192 pixels.',
      } satisfies CutResult);
    }
    const name = cleanName(body.name) || filename.replace(/\.[^.]+$/, '');

    let clip: string;
    if (source && type === 'input') {
      // Already where Load Video reads from: no copy needed.
      clip = source.subfolder ? `${source.subfolder}/${source.filename}` : source.filename;
    } else {
      /*
       * Copied under a name that belongs to the clip, so cutting the same clip
       * again replaces the copy instead of piling up another one each time.
       */
      try {
        const response = source
          ? await ctx.orchestrator.client.view({
              filename: source.filename,
              subfolder: source.subfolder ?? '',
              type: type as 'output',
            })
          : await ctx.orchestrator.client.browseFile(browsed!.root, browsed!.path);
        if (!response.ok) throw new Error('ComfyUI could not hand that clip back.');
        const bytes = Buffer.from(await response.arrayBuffer());
        const extension = (filename.split('.').pop() ?? 'mp4').toLowerCase();
        const where = source
          ? `${type}/${source.subfolder ?? ''}/${source.filename}`
          : `browse:${browsed!.root}/${browsed!.path}`;
        const key = createHash('sha1').update(where).digest('hex').slice(0, 12);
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
    }

    const objectInfo = await ctx.orchestrator.objectInfo().catch(() => ({}));
    const built = buildCutGraph(clip, parts, objectInfo, {
      mode,
      prefix: cutPrefix(folder, slug(name)),
      size,
    });
    if ('error' in built) return { error: built.error } satisfies CutResult;

    const seconds = parts.reduce((total, part) => total + (part.end - part.start), 0);
    const what =
      (mode === 'separate'
        ? `${parts.length} part${parts.length === 1 ? '' : 's'}, each on its own`
        : `${parts.length} part${parts.length === 1 ? '' : 's'}, ${formatCutTime(seconds)}`) +
      (size ? `, ${size.width}×${size.height}` : '');
    try {
      const result = await ctx.orchestrator.submit({
        graph: built.graph,
        workflowId: null,
        workflowName: 'Cut',
        title: `${name} — cut: ${what}`,
        values: {},
        seeds: {},
        params: [
          ...(size
            ? [
                {
                  key: 'size',
                  label: 'Size',
                  value: `${size.width} × ${size.height}`,
                  primary: true,
                },
              ]
            : []),
          ...parts.map((part, index) => ({
            key: `part${index + 1}`,
            label: `Part ${index + 1}`,
            value: `${formatCutTime(part.start)} – ${formatCutTime(part.end)}`,
            primary: index < 3,
          })),
        ],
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
