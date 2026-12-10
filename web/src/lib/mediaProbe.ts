import type { CutSize } from '@latent/shared';

/**
 * How big a file is, without downloading it.
 *
 * One byte is asked for; the answer's `Content-Range` says how many there are
 * in all (`bytes 0-0/24117248`). Every route a clip plays through passes byte
 * ranges on, because that is how a player seeks. A server that ignores the
 * range answers with the whole file and its length, and the body is dropped
 * unread. `null` when neither says.
 */
export async function fileBytes(url: string, signal?: AbortSignal): Promise<number | null> {
  try {
    const response = await fetch(url, { headers: { Range: 'bytes=0-0' }, signal });
    const range = response.headers.get('content-range');
    const length = response.headers.get('content-length');
    void response.body?.cancel().catch(() => undefined);
    if (!response.ok) return null;
    const total = range ? Number(range.split('/')[1]) : NaN;
    if (Number.isFinite(total) && total > 0) return total;
    const whole = response.status === 200 ? Number(length) : NaN;
    return Number.isFinite(whole) && whole > 0 ? whole : null;
  } catch {
    return null;
  }
}

/**
 * The size a player shows a clip at, read from its header alone.
 *
 * A detached video element with `preload="metadata"` fetches only as much of
 * the file as it takes to know its size, and reports it already turned
 * upright, as it would play. `null` when the browser cannot open it in time.
 */
export function videoSize(url: string, timeoutMs = 15_000): Promise<CutSize | null> {
  return new Promise((resolve) => {
    const element = document.createElement('video');
    element.preload = 'metadata';
    element.muted = true;
    const done = (size: CutSize | null) => {
      clearTimeout(timer);
      element.removeAttribute('src');
      element.load();
      resolve(size);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    element.onloadedmetadata = () =>
      done(
        element.videoWidth > 0 && element.videoHeight > 0
          ? { width: element.videoWidth, height: element.videoHeight }
          : null,
      );
    element.onerror = () => done(null);
    element.src = url;
  });
}
