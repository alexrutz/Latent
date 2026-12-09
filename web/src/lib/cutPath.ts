import type { ComfyImageRef } from '@latent/shared';

/** The cut screen with a clip open: what the viewer's Cut button goes to. */
export function cutPath(clip: ComfyImageRef, title?: string): string {
  const query = new URLSearchParams({
    f: clip.filename,
    s: clip.subfolder ?? '',
    t: clip.type ?? 'output',
  });
  if (title) query.set('n', title);
  return `/cut?${query.toString()}`;
}
