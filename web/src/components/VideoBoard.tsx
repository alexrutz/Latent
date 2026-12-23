import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';

import {
  acceptFor,
  joinParts,
  MAX_VIDEO_SECONDS,
  MAX_VIDEO_SEGMENTS,
  openLines,
  orderedMedia,
  PLAN_LINES,
  segmentsFor,
  textIsBehind,
  textParts,
  wordCount,
} from '@latent/shared';
import type { MediaKind, PlanLine, VideoChat, VideoMedia } from '@latent/shared';

import { api, browseThumbUrl } from '../api/client';
import { useChatStore } from '../state/chat';
import { FolderImagePicker } from './FolderImagePicker';
import { PromptDiff, promptChanged } from './PromptDiff';
import { ThinkingBlock } from './ThinkingBlock';
import { Button, cn, ErrorNote, Sheet, Spinner } from './ui';

/**
 * What a conversation about a video holds beside its words.
 *
 * The media and the card stay at the top while the talk scrolls, because the
 * card is what the talk is for: it shows what is settled and what is not. The
 * model fills it in, and any line of it can be tapped and written by hand. The
 * finished text is read and corrected in a sheet of its own.
 */

/** The card: media, the six lines, folded down to two rows until it is wanted. */
export const VideoBoard = memo(function VideoBoard({ video }: { video: VideoChat }) {
  const [open, setOpen] = useState(false);
  /** The line being written, or the medium whose use is. */
  const [editing, setEditing] = useState<string | null>(null);
  const store = useChatStore.getState;
  const { plan } = video;
  const missing = openLines(plan);
  const media = orderedMedia(video.media);
  const done = (line: string | null) =>
    setEditing((current) => (current === line ? null : current));

  return (
    <section
      data-testid="video-card"
      aria-label="The video so far"
      className="mx-3 mb-1 shrink-0 rounded-xl border border-line bg-surface"
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs"
      >
        <span aria-hidden className="text-muted">
          {open ? '▾' : '▸'}
        </span>
        <span className="min-w-0 flex-1 truncate">
          {missing.length === 0
            ? plan.happens
            : missing.length === PLAN_LINES.length + 1
              ? 'Nothing decided yet'
              : `Still open: ${missing.join(', ')}`}
        </span>
        {plan.seconds !== null && (
          <span className="shrink-0 text-muted tabular-nums">{plan.seconds} s</span>
        )}
      </button>

      {!open && media.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto px-3 pb-2">
          {media.map((one) => (
            <button
              key={one.id}
              type="button"
              onClick={() => {
                setOpen(true);
                setEditing(one.id);
              }}
              className="flex shrink-0 items-center gap-1.5 rounded-lg bg-surface-2 py-0.5 pr-2 pl-0.5 text-[11px]"
            >
              <Preview one={one} className="size-7" />
              {one.name}
              {one.use === '' && (
                <span aria-label="not said what it is for" className="text-accent">
                  ?
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {open && (
        <div className="max-h-[45svh] divide-y divide-line overflow-y-auto overscroll-contain border-t border-line">
          {media.map((one) => (
            <div key={one.id} className="flex items-start gap-2 px-3 py-2">
              <Preview one={one} className="size-11" />
              <Line
                label={one.soundName ? `${one.name} · its sound: ${one.soundName}` : one.name}
                value={one.use}
                hint="What is it for?"
                editing={editing === one.id}
                onEdit={() => setEditing(one.id)}
                onDone={(use) => {
                  done(one.id);
                  if (use !== one.use) {
                    void store().changeVideo((id) => api.setMediaUse(id, one.id, use));
                  }
                }}
              />
              <button
                type="button"
                aria-label={`Remove ${one.name}`}
                onClick={() => void store().changeVideo((id) => api.removeMedia(id, one.id))}
                className="grid size-8 shrink-0 place-items-center rounded-lg text-muted active:bg-surface-2"
              >
                ✕
              </button>
            </div>
          ))}
          {PLAN_LINES.map(({ key, label, hint }) => (
            <div key={key} className="flex px-3 py-2">
              <Line
                label={label}
                value={plan[key]}
                hint={hint}
                mine={plan.mine.includes(key)}
                editing={editing === key}
                onEdit={() => setEditing(key)}
                onDone={(text) => {
                  done(key);
                  if (text !== plan[key]) {
                    void store().changeVideo((id) =>
                      api.setPlan(id, { [key]: text } as Partial<Record<PlanLine, string>>),
                    );
                  }
                }}
              />
            </div>
          ))}
          <LengthLine video={video} />
        </div>
      )}
    </section>
  );
});

/** One line of the card: tap it to write it, and leave it to keep it. */
function Line({
  label,
  value,
  hint,
  mine = false,
  editing,
  onEdit,
  onDone,
}: {
  label: string;
  value: string;
  hint: string;
  mine?: boolean;
  editing: boolean;
  onEdit: () => void;
  onDone: (value: string) => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  /** Kept as typed: what the model puts on the card meanwhile must not take it. */
  const [typed, setTyped] = useState(value);
  useEffect(() => {
    if (!editing) return;
    setTyped(value);
    box.current?.focus();
    // Only when it is opened: `value` can change under somebody's hands.
  }, [editing]);

  if (editing) {
    return (
      <label className="min-w-0 flex-1 text-[11px] text-muted">
        {label}
        <textarea
          ref={box}
          value={typed}
          rows={Math.min(8, Math.max(2, Math.ceil(typed.length / 42)))}
          placeholder={hint}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={() => onDone(typed.trim())}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onDone(value);
          }}
          className="mt-1 w-full resize-none rounded-lg border border-accent bg-surface-2 px-2.5 py-1.5 text-sm leading-relaxed text-body focus:outline-none"
        />
      </label>
    );
  }
  return (
    <button
      type="button"
      onClick={onEdit}
      aria-label={`Edit ${label}`}
      className="min-w-0 flex-1 text-left"
    >
      <span className="block text-[11px] text-muted">
        {label}
        {mine && ' · yours'}
      </span>
      <span
        className={cn(
          'block text-sm leading-snug break-words whitespace-pre-wrap',
          value === '' && 'text-muted italic',
        )}
      >
        {value || 'open'}
      </span>
    </button>
  );
}

function LengthLine({ video }: { video: VideoChat }) {
  const { plan } = video;
  const store = useChatStore.getState;
  const field =
    'w-16 rounded-lg border border-line bg-surface-2 px-2 py-1 text-right text-sm text-body tabular-nums focus:border-accent focus:outline-none';
  return (
    <div className="flex items-center gap-3 px-3 py-2 text-[11px] text-muted">
      <span className="flex-1">Length{plan.mine.includes('seconds') && ' · yours'}</span>
      <NumberBox
        label="Seconds"
        value={plan.seconds}
        most={MAX_VIDEO_SECONDS}
        className={field}
        onChange={(seconds) =>
          // A number of segments picked for the old length does not fit the new one.
          void store().changeVideo((id) => api.setPlan(id, { seconds, segments: null }))
        }
      />
      <NumberBox
        label="Segments"
        value={plan.segments}
        placeholder={String(segmentsFor(plan))}
        most={MAX_VIDEO_SEGMENTS}
        className={field}
        onChange={(segments) => void store().changeVideo((id) => api.setPlan(id, { segments }))}
      />
    </div>
  );
}

function NumberBox({
  label,
  value,
  most,
  placeholder = '',
  className,
  onChange,
}: {
  label: string;
  value: number | null;
  most: number;
  placeholder?: string;
  className: string;
  onChange: (value: number | null) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <label className="flex items-center gap-1.5">
      {label}
      <input
        type="number"
        inputMode="decimal"
        min={1}
        max={most}
        value={typed ?? value ?? ''}
        placeholder={placeholder}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={() => {
          if (typed === null) return;
          const number = Number.parseFloat(typed);
          const next = number > 0 ? Math.min(number, most) : null;
          setTyped(null);
          if (next !== value) onChange(next);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className={className}
      />
    </label>
  );
}

function Preview({ one, className }: { one: VideoMedia; className: string }) {
  if (one.kind === 'audio') {
    return (
      <span
        aria-hidden
        className={cn(
          'grid shrink-0 place-items-center rounded-md bg-surface-3 text-sm',
          className,
        )}
      >
        ♪
      </span>
    );
  }
  return (
    <span className={cn('relative block shrink-0', className)}>
      <img
        src={browseThumbUrl(one.value)}
        alt=""
        loading="lazy"
        className="size-full rounded-md bg-surface-3 object-cover"
      />
      {one.kind === 'video' && (
        <span
          aria-hidden
          className="absolute inset-0 grid place-items-center text-[10px] text-white drop-shadow"
        >
          ▶
        </span>
      )}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Adding media                                                        */
/* ------------------------------------------------------------------ */

/** Where a file comes from: this device, or a folder on the ComfyUI machine. */
export function AddMedia({ open, onClose }: { open: boolean; onClose: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState<MediaKind | null>(null);
  const store = useChatStore.getState;

  return (
    <>
      <Sheet open={open} onClose={onClose} title="Add to the video" closeLabel="Cancel">
        <div className="space-y-2">
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => {
              fileRef.current?.click();
            }}
          >
            From this device
          </Button>
          {(
            [
              ['image', 'Picture from a folder or the gallery'],
              ['video', 'Clip from a folder or the gallery'],
              ['audio', 'Sound from a folder'],
            ] as const
          ).map(([kind, label]) => (
            <Button
              key={kind}
              variant="secondary"
              className="w-full"
              onClick={() => {
                onClose();
                setPicking(kind);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      </Sheet>
      <input
        ref={fileRef}
        type="file"
        aria-label="Media from this device"
        accept={(['image', 'video', 'audio'] as const).map(acceptFor).join(',')}
        multiple
        className="hidden"
        onChange={(event) => {
          onClose();
          if (event.target.files) void store().uploadMedia([...event.target.files]);
          event.target.value = '';
        }}
      />
      <FolderImagePicker
        open={picking !== null}
        kind={picking ?? 'image'}
        onClose={() => setPicking(null)}
        onPicked={(reference) => {
          setPicking(null);
          void store().addMedia(reference);
        }}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* The text                                                            */
/* ------------------------------------------------------------------ */

/** The text being written, as a sign of life rather than something to read. */
export function WritingText({ text, thinking }: { text: string; thinking: string }) {
  return (
    <div className="space-y-1">
      {thinking !== '' && <ThinkingBlock text={thinking} live={text === ''} />}
      <div
        data-testid="writing-text"
        className="rounded-xl border border-line bg-surface px-3 py-2 text-xs text-muted"
      >
        <div className="flex items-center gap-2">
          <Spinner className="size-3" />
          <span>
            {text !== ''
              ? `Writing: ${wordCount(text)} words`
              : thinking !== ''
                ? 'Thinking the text through…'
                : 'Getting ready to write the text…'}
          </span>
        </div>
        {text !== '' && (
          <p className="mt-1 max-h-16 overflow-hidden break-words opacity-60">{text.slice(-240)}</p>
        )}
      </div>
    </div>
  );
}

/** That there is a text, and the two things to do with it. */
export const TextStrip = memo(function TextStrip({
  video,
  busy,
}: {
  video: VideoChat;
  busy: boolean;
}) {
  const [reading, setReading] = useState(false);
  const [starting, setStarting] = useState(false);
  const store = useChatStore.getState;
  const { text } = video;
  if (!text) return null;
  const behind = textIsBehind(video);

  const generate = async () => {
    setStarting(true);
    await store().generateVideo();
    setStarting(false);
  };

  return (
    <>
      <div
        data-testid="video-text"
        className="mx-3 mb-1 flex items-center gap-2 rounded-xl border border-accent/40 bg-accent/10 py-1.5 pr-1.5 pl-3 text-xs"
      >
        <span className="min-w-0 flex-1">
          Text: {wordCount(text.text)} words, {text.seconds} s
          {text.segments > 1 && ` in ${text.segments} segments`}
          {behind && (
            <span className="block text-[11px] text-muted">
              The card has changed since. Press ✦ to write it again.
            </span>
          )}
        </span>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => setReading(true)}>
          Read
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={busy}
          busy={starting}
          onClick={() => void generate()}
        >
          Generate
        </Button>
      </div>
      {reading && <TextSheet video={video} onClose={() => setReading(false)} />}
    </>
  );
});

/** The text, part by part: read it, correct it, see what the last change did. */
function TextSheet({ video, onClose }: { video: VideoChat; onClose: () => void }) {
  const store = useChatStore.getState;
  const text = video.text;
  const [parts, setParts] = useState(() => textParts(text?.text ?? ''));
  const [comparing, setComparing] = useState(false);
  const [wish, setWish] = useState('');
  /** Showing what H3 gets instead of what is edited here. */
  const [asSent, setAsSent] = useState(false);
  const chatId = useChatStore((state) => state.chat?.id ?? '');
  const sent = useQuery({
    queryKey: ['video-prompts', chatId, text?.text],
    queryFn: () => api.videoPrompts(chatId),
    enabled: asSent,
    retry: false,
  });
  const workflows = useQuery({ queryKey: ['video-workflows'], queryFn: api.videoWorkflows });

  const written = joinParts(parts);
  const changed = text !== null && written !== joinParts(textParts(text.text));
  const before = new Map(textParts(text?.previous ?? '').map((part) => [part.title, part.body]));

  const save = async () => {
    if (changed) await store().changeVideo((id) => api.setVideoText(id, written));
  };

  if (!text) return null;
  return (
    <Sheet
      open
      full
      wide
      onClose={() => {
        // Closed is kept, like every line of the card.
        void save();
        onClose();
      }}
      title="The text"
    >
      <div className="space-y-4">
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (wish.trim() === '') return;
            // What was corrected here goes first, or the change would be made without it.
            void save().then(() => store().askForPrompt({ change: wish.trim() }));
            onClose();
          }}
        >
          <textarea
            aria-label="What should be different?"
            value={wish}
            rows={2}
            placeholder="What should be different?"
            onChange={(event) => setWish(event.target.value)}
            className="min-w-0 flex-1 resize-none rounded-xl border border-line bg-surface px-3 py-2 text-sm leading-relaxed focus:border-accent focus:outline-none"
          />
          <Button type="submit" variant="primary" size="sm" disabled={wish.trim() === ''}>
            Change
          </Button>
        </form>

        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              // Of the text as it stands here, corrections and all.
              if (!asSent) void save();
              setAsSent(!asSent);
            }}
          >
            {asSent ? 'Back to the text' : 'The prompts H3 gets'}
          </Button>
        </div>

        {asSent && (
          <>
            {sent.isPending && <Spinner className="size-4 text-muted" />}
            {sent.error && <ErrorNote>{sent.error.message}</ErrorNote>}
            {sent.data?.prompts.map((prompt, index) => (
              <Part
                key={index}
                title={
                  sent.data.prompts.length > 1 ? `Prompt of segment ${index + 1}` : 'The prompt'
                }
              >
                <p className="rounded-xl bg-surface-2 px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap select-text">
                  {prompt}
                </p>
              </Part>
            ))}
          </>
        )}

        {text.previous !== null && !changed && !asSent && (
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setComparing(!comparing)}>
              {comparing ? 'Edit it' : 'What the last change did'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                const { previous } = text;
                if (previous === null) return;
                setComparing(false);
                setParts(textParts(previous));
                void store().changeVideo((id) => api.setVideoText(id, previous));
              }}
            >
              Take it back
            </Button>
          </div>
        )}

        {!asSent &&
          parts.map((part, index) => (
            <Part key={`${index}-${part.title}`} title={part.title}>
              {comparing ? (
                promptChanged(before.get(part.title) ?? '', part.body) ? (
                  <PromptDiff previous={before.get(part.title) ?? ''} next={part.body} />
                ) : (
                  <p className="text-sm text-muted">Nothing changed here.</p>
                )
              ) : (
                <textarea
                  aria-label={part.title}
                  value={part.body}
                  // As tall as what is in it, so the sheet is the only thing that scrolls.
                  rows={Math.max(
                    3,
                    Math.ceil(part.body.length / 40) + part.body.split('\n').length,
                  )}
                  onChange={(event) =>
                    setParts((current) =>
                      current.map((one, at) =>
                        at === index ? { ...one, body: event.target.value } : one,
                      ),
                    )
                  }
                  className="[field-sizing:content] w-full resize-none rounded-xl border border-line bg-surface-2 px-3 py-2 text-sm leading-relaxed focus:border-accent focus:outline-none"
                />
              )}
            </Part>
          ))}

        {(workflows.data?.length ?? 0) > 1 && (
          <label className="flex items-center gap-2 text-xs text-muted">
            Workflow
            <select
              value={video.workflowId || workflows.data?.[0]?.id}
              onChange={(event) =>
                void store().changeVideo((id) =>
                  api.setPlan(id, { workflowId: event.target.value }),
                )
              }
              className="min-w-0 flex-1 rounded-lg border border-line bg-surface-2 px-2 py-1.5 text-sm text-body"
            >
              {workflows.data?.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {workflows.data?.length === 0 && (
          <ErrorNote>
            No workflow has a Prompt Writer in it, so there is nothing to generate this with yet.
          </ErrorNote>
        )}
      </div>
    </Sheet>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-medium text-muted">{title}</h3>
      {children}
    </section>
  );
}
