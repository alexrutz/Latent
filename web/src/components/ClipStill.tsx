import { useEffect, useRef, useState } from 'react';

import { browseThumbUrl, imageUrl } from '../api/client';
import { cn } from './ui';

/** The folders ComfyUI itself serves through `/view`, by their browse root key. */
const VIEWABLE_ROOTS = new Set(['output', 'input', 'temp']);

/**
 * A still of a clip picked from a folder: a reference like `output/monday/walk.mp4`.
 *
 * The thumbnail comes from comfyllama on the ComfyUI machine, which takes a
 * frame a little way into the clip. That needs a comfyllama new enough to do
 * it — and Latent only updates ComfyUI's copy when it starts ComfyUI itself,
 * so a ComfyUI on a rented box or started by hand can be older, and answer
 * with an error. Then the browser takes the frame instead: the clip through
 * `/api/view`, which serves byte ranges, so only enough of the file to show
 * one frame is fetched. That works for ComfyUI's own folders; for any other
 * the tile stays blank, as it did.
 *
 * The fallback is mounted only once the tile is on screen: a folder of forty
 * clips is forty video elements otherwise, each fetching the start of its file.
 */
export function ClipStill({
  reference,
  className,
  testId,
}: {
  reference: string;
  className?: string;
  testId?: string;
}) {
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(false);
  const holder = useRef<HTMLSpanElement>(null);

  useEffect(() => setFailed(false), [reference]);

  useEffect(() => {
    if (!failed || visible) return;
    const element = holder.current;
    if (!element || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [failed, visible]);

  const fallback = viewableClip(reference);

  if (!failed) {
    return (
      <img
        src={browseThumbUrl(reference)}
        alt=""
        loading="lazy"
        data-testid={testId}
        className={cn('object-cover', className)}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <span ref={holder} className={cn('block', className)}>
      {fallback && visible && (
        <video
          src={`${fallback}#t=0.5`}
          data-testid={testId}
          muted
          playsInline
          preload="metadata"
          className="pointer-events-none size-full object-cover"
        />
      )}
    </span>
  );
}

/** The clip's own URL, when it lives in a folder ComfyUI serves. */
export function viewableClip(reference: string): string | null {
  const parts = reference.split('/');
  const root = parts.shift() ?? '';
  const filename = parts.pop();
  if (!VIEWABLE_ROOTS.has(root) || !filename) return null;
  return imageUrl({ filename, subfolder: parts.join('/'), type: root as 'output' });
}
