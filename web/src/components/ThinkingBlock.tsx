import { useEffect, useRef, useState } from 'react';

/**
 * The model's reasoning, folded away.
 *
 * Worth having — it is often where the interesting part of a suggestion is —
 * and worth keeping out of the way, because it is usually several times longer
 * than the answer.
 */
export function ThinkingBlock({ text, live = false }: { text: string; live?: boolean }) {
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  /** Cleared the moment you scroll up, so reading is possible while it writes. */
  const [follow, setFollow] = useState(true);

  /*
   * Its own scroll, capped, and it follows only while you let it.
   *
   * Reasoning arrives faster than anyone reads, so following it unconditionally
   * meant the text you were half-way through was gone before you finished the
   * line — and there was no way to hold it still. Scrolling up stops the
   * follow; scrolling back to the end resumes it, which is the behaviour of
   * every log viewer worth using.
   */
  useEffect(() => {
    if (!open || !follow) return;
    const element = body.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [open, follow, text]);

  return (
    <div className="rounded-lg border border-line/60 bg-surface/60">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-[11px] text-muted"
      >
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        {live ? 'Thinking…' : 'Thinking'}
        {open && live && !follow && (
          <span className="ml-auto text-[10px] text-accent">paused — scroll down to follow</span>
        )}
      </button>
      {open && (
        <div
          ref={body}
          data-testid="thinking-body"
          onScroll={(event) => {
            const element = event.currentTarget;
            const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
            setFollow(distance < 24);
          }}
          // Capped and scrollable: a model's reasoning runs to paragraphs, and
          // at full height it pushes the answer off the screen entirely.
          className="max-h-48 overflow-y-auto overscroll-contain px-2 pb-1.5"
        >
          <p className="text-[11px] leading-relaxed text-muted whitespace-pre-wrap">{text}</p>
        </div>
      )}
    </div>
  );
}
