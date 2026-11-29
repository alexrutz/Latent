import { useLiveStore } from '../state/live';

/**
 * The sampler's latest preview: a still, or a short clip that loops.
 *
 * A still is what ComfyUI's own previews are. KJNodes' Model Preview Override
 * — the preview a MiniMax H3 or LTX workflow shows on its sampler — sends a
 * video model's frames so far as an MP4 instead, which an `<img>` cannot play.
 * Muted, inline and looping, so it plays on a phone without a tap and reads as
 * the moving picture it is. Labelled as an image either way: to whoever cannot
 * see it, it is the same thing.
 */
export function LivePreview({
  src,
  alt,
  className,
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const kind = useLiveStore((state) => (state.previewUrl === src ? state.previewKind : 'image'));
  if (kind === 'video') {
    return (
      <video
        key={src}
        src={src}
        role="img"
        aria-label={alt || undefined}
        autoPlay
        loop
        muted
        playsInline
        className={className}
      />
    );
  }
  return <img src={src} alt={alt} className={className} />;
}
