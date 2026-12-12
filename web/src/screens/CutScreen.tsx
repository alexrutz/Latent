import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';

import {
  cleanCutFolder,
  cutTimes,
  DEFAULT_CUT_FOLDER,
  estimateCutBytes,
  formatBytes,
  formatCutTime,
  keptLength,
  keptParts,
  moveCut,
  partAt,
  playsInVideoElement,
  referenceParts,
  referenceToImage,
  removeCut,
  scaledSize,
  setKeep,
  shortSidesFor,
  sizeChange,
  splitAt,
  wholeClip,
  type ComfyImageRef,
  type CutMode,
  type CutRequest,
  type CutPart,
  type CutSize,
  type GenerationRecord,
} from '@latent/shared';

import { api, imageUrl, thumbnailUrl } from '../api/client';
import { FolderImagePicker } from '../components/FolderImagePicker';
import { fileBytes, videoSize } from '../lib/mediaProbe';
import { Toggle } from '../components/ParamControl';
import { Button, Card, cn, EmptyState, ErrorNote, Sheet, Spinner } from '../components/ui';

/**
 * Cutting videos: mark cuts on a clip, keep or drop the parts between them,
 * and export what is kept.
 *
 * The cutting is done here, in the browser that is already decoding the clip
 * to play it, so placing a cut costs nothing and is exact to the frame shown.
 * Only the export goes to ComfyUI, as a run of its own (see `/api/cut`): it
 * shows on the live bar like any other and lands in the gallery when done.
 *
 * The clip being cut is in the address (`?f=…&s=…&t=…` for a gallery file,
 * `?r=root/path` for one picked in the folder browser), so a clip opened
 * from the viewer's Cut button, or a reload, comes back to the same clip; the
 * cuts made on it are kept in this browser until it is exported or cleared.
 */
export function CutScreen() {
  const [params, setParams] = useSearchParams();
  const [browsing, setBrowsing] = useState(false);
  const clip = clipFromParams(params);

  return (
    <div className="readable safe-t space-y-3 px-4 pt-3 pb-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Cut</h1>
        {clip && (
          <Button variant="ghost" size="sm" onClick={() => setParams({})}>
            Another clip
          </Button>
        )}
      </div>
      {clip ? (
        <CutEditor key={clip.key} clip={clip} title={params.get('n') ?? undefined} />
      ) : (
        <>
          {/*
            Any clip in a folder ComfyUI's machine lets the browser read:
            output, input, temp, and the folders comfyllama is told about.
          */}
          <Button variant="secondary" onClick={() => setBrowsing(true)}>
            Browse folders…
          </Button>
          <FolderImagePicker
            open={browsing}
            kind="video"
            onClose={() => setBrowsing(false)}
            onPicked={(reference) => {
              setBrowsing(false);
              setParams({ r: reference });
            }}
          />
          <ClipPicker
            onPick={(ref, title) =>
              setParams({
                f: ref.filename,
                s: ref.subfolder ?? '',
                t: ref.type ?? 'output',
                ...(title ? { n: title } : {}),
              })
            }
          />
        </>
      )}
    </div>
  );
}

/** The clip being cut, wherever it lives. */
interface ClipToCut {
  /** Where its cuts are remembered: one entry per file. */
  key: string;
  /** What the player loads. */
  url: string;
  /** The file's name, for the export's name when none is given. */
  filename: string;
  /** How the server is told which clip it is. */
  request: Pick<CutRequest, 'source' | 'reference'>;
}

/**
 * The clip in the address: a gallery file (`f`, `s`, `t`) or one picked in
 * the folder browser (`r`, as `root/path`). A browsed file in ComfyUI's own
 * folders plays through `/view` like a gallery one; any other through
 * comfyllama's file route, which is the only way to reach it.
 */
function clipFromParams(params: URLSearchParams): ClipToCut | null {
  const reference = params.get('r');
  if (reference) {
    const parts = referenceParts(reference);
    if (!parts) return null;
    const image = referenceToImage(reference);
    return {
      key: image ? clipKey(image) : `browse:${reference}`,
      url: image
        ? imageUrl(image)
        : `/api/browse/file?${new URLSearchParams({ root: parts.root, path: parts.path })}`,
      filename: parts.path.split('/').pop() ?? parts.path,
      request: { reference },
    };
  }
  const filename = params.get('f');
  if (!filename) return null;
  const image: ComfyImageRef = {
    filename,
    subfolder: params.get('s') ?? '',
    type: (params.get('t') ?? 'output') as 'output',
  };
  return { key: clipKey(image), url: imageUrl(image), filename, request: { source: image } };
}

/** Where a gallery clip's cuts are remembered. */
function clipKey(clip: ComfyImageRef): string {
  return `${clip.type ?? 'output'}/${clip.subfolder ?? ''}/${clip.filename}`;
}

/* ------------------------------------------------------------------ */
/* Choosing a clip                                                     */
/* ------------------------------------------------------------------ */

/** The gallery's clips, newest first: only runs with a video in them. */
function ClipPicker({ onPick }: { onPick: (clip: ComfyImageRef, title?: string) => void }) {
  const gallery = useInfiniteQuery({
    queryKey: ['gallery', 'videos'],
    queryFn: ({ pageParam }) =>
      api.gallery({ cursor: pageParam as string | null, limit: 30, kind: 'video' }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });

  const clips = useMemo(
    () =>
      (gallery.data?.pages ?? []).flatMap((page) =>
        page.items.flatMap((record) =>
          record.images
            .filter((image) => playsInVideoElement(image.filename))
            .map((image) => ({ record, image })),
        ),
      ),
    [gallery.data],
  );

  if (gallery.isLoading) {
    return (
      <div className="grid place-items-center py-16">
        <Spinner className="size-6 text-muted" />
      </div>
    );
  }
  if (gallery.error) return <ErrorNote>{String(gallery.error)}</ErrorNote>;
  if (clips.length === 0) {
    return (
      <EmptyState
        icon="✂︎"
        title="No videos in the gallery yet"
        hint="Clips made by a video workflow show up here. Any other clip can be found with Browse folders."
      />
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">Or a clip from the gallery:</p>
      <div className="grid grid-cols-2 gap-2 tablet:grid-cols-3 wide:grid-cols-4">
        {clips.map(({ record, image }) => (
          <button
            key={`${record.id}/${image.filename}`}
            type="button"
            data-testid="cut-clip"
            aria-label={`Cut ${record.title || image.filename}`}
            onClick={() => onPick(image, record.title || undefined)}
            className="group overflow-hidden rounded-xl border border-line bg-surface text-left"
          >
            <ClipTile record={record} image={image} />
            <span className="block truncate px-2 py-1.5 text-xs text-muted group-hover:text-body">
              {record.title || image.filename}
            </span>
          </button>
        ))}
      </div>
      {gallery.hasNextPage && (
        <Button
          variant="secondary"
          size="sm"
          busy={gallery.isFetchingNextPage}
          onClick={() => void gallery.fetchNextPage()}
        >
          More clips
        </Button>
      )}
    </div>
  );
}

/** A clip's still: its poster when there is one, else its own first frames. */
function ClipTile({
  image,
}: {
  record: GenerationRecord;
  image: GenerationRecord['images'][number];
}) {
  return (
    <span className="block aspect-video bg-black">
      {image.hasThumbnail ? (
        <img src={thumbnailUrl(image)} alt="" loading="lazy" className="size-full object-cover" />
      ) : (
        <video
          src={`${imageUrl(image)}#t=0.5`}
          muted
          playsInline
          preload="metadata"
          className="pointer-events-none size-full object-cover"
        />
      )}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Cutting                                                             */
/* ------------------------------------------------------------------ */

/** One frame at 24 fps: the step the arrows take when a clip says nothing finer. */
const FRAME = 1 / 24;

function loadParts(key: string, duration: number): CutPart[] {
  try {
    const stored = JSON.parse(localStorage.getItem(`latent.cut.${key}`) ?? 'null') as {
      duration?: number;
      parts?: CutPart[];
    } | null;
    // Only cuts made on this very clip: a file replaced under the same name
    // would put them in the wrong places.
    if (
      stored?.parts?.length &&
      Math.abs((stored.duration ?? 0) - duration) < 0.05 &&
      stored.parts.every((part) => part.end <= duration + 0.05)
    ) {
      return stored.parts;
    }
  } catch {
    // No storage, or something unreadable in it: start uncut.
  }
  return wholeClip(duration);
}

function saveParts(key: string, duration: number, parts: CutPart[]): void {
  try {
    if (parts.length <= 1 && parts.every((part) => part.keep)) {
      localStorage.removeItem(`latent.cut.${key}`);
    } else {
      localStorage.setItem(`latent.cut.${key}`, JSON.stringify({ duration, parts }));
    }
  } catch {
    // Remembering is a convenience; the cuts on screen are still there.
  }
}

function CutEditor({ clip, title }: { clip: ClipToCut; title?: string }) {
  const navigate = useNavigate();
  const video = useRef<HTMLVideoElement>(null);
  const key = clip.key;

  const [duration, setDuration] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [parts, setPartsState] = useState<CutPart[]>([]);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  /** The cut between part `selected` and the next, when one is chosen. */
  const [selected, setSelected] = useState<number | null>(null);
  const [mode, setMode] = useState<CutMode>('join');
  const [name, setName] = useState(title ?? clip.filename.replace(/\.[^.]+$/, ''));
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The picture's size as it plays, from the player. */
  const [natural, setNatural] = useState<CutSize | null>(null);
  /** The short side to scale to; `null` keeps the clip's own size. */
  const [shortSide, setShortSide] = useState<number | null>(null);
  /** Where in ComfyUI's output folder the export goes; remembered for next time. */
  const [folder, setFolderState] = useState(rememberedFolder);
  const [choosingFolder, setChoosingFolder] = useState(false);
  const setFolder = (next: string) => {
    setFolderState(next);
    setSent(null);
    try {
      localStorage.setItem(FOLDER_KEY, next);
    } catch {
      // Private mode: the choice holds for this visit only.
    }
  };
  /** The clip's file size, read without downloading it; `undefined` while asking. */
  const [sourceBytes, setSourceBytes] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    void fileBytes(clip.url, controller.signal).then((bytes) => {
      if (!controller.signal.aborted) setSourceBytes(bytes);
    });
    return () => controller.abort();
  }, [clip.url]);

  const target = natural && shortSide !== null ? scaledSize(natural, shortSide) : null;

  /** Where playback stops by itself: the end of one part, or of the cut. */
  const stopAt = useRef<number | null>(null);
  /** Playing the cut: dropped parts are jumped over. */
  const previewing = useRef(false);

  const setParts = useCallback(
    (next: CutPart[]) => {
      setPartsState(next);
      setSent(null);
      if (duration !== null) saveParts(key, duration, next);
    },
    [duration, key],
  );

  const seek = useCallback((to: number) => {
    const element = video.current;
    if (!element || !Number.isFinite(element.duration)) return;
    const at = Math.min(Math.max(0, to), element.duration);
    element.currentTime = at;
    setTime(at);
  }, []);

  const pause = useCallback(() => {
    previewing.current = false;
    stopAt.current = null;
    video.current?.pause();
  }, []);

  /*
   * The playhead, followed by animation frame while playing. `timeupdate`
   * fires four times a second, which makes a timeline marker crawl and lets
   * a preview run well past the end of a part before it is noticed.
   */
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const element = video.current;
      if (!element) return;
      let at = element.currentTime;
      if (previewing.current) {
        const index = partAt(parts, at);
        const part = parts[index];
        if (part && !part.keep) {
          const next = parts.slice(index + 1).find((candidate) => candidate.keep);
          if (next) {
            element.currentTime = next.start;
            at = next.start;
          } else {
            pause();
          }
        }
      }
      if (stopAt.current !== null && at >= stopAt.current) {
        pause();
        at = stopAt.current;
      }
      setTime(at);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, parts, pause]);

  const playFrom = (start: number, end: number | null, preview = false) => {
    const element = video.current;
    if (!element) return;
    seek(start);
    stopAt.current = end;
    previewing.current = preview;
    void element.play();
  };

  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (element.paused) {
      stopAt.current = null;
      previewing.current = false;
      void element.play();
    } else {
      pause();
    }
  };

  const cutHere = () => {
    const next = splitAt(parts, time);
    if (next === parts) {
      setError('Too close to the start, the end or another cut.');
      return;
    }
    setError(null);
    setParts(next);
    // The new cut is the one before the part the playhead is now in.
    setSelected(partAt(next, time) - 1);
  };

  const cuts = cutTimes(parts);
  const kept = keptParts(parts);
  const current = partAt(parts, time);

  /*
   * Keys for a desk: space plays, C cuts, the arrows step a frame (a second
   * with Shift), Delete removes the chosen cut. Not while typing a name.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [role="slider"]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === ' ') {
        event.preventDefault();
        toggle();
      } else if (event.key === 'c' || event.key === 'C') {
        cutHere();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const step = event.shiftKey ? 1 : FRAME;
        seek(time + (event.key === 'ArrowLeft' ? -step : step));
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && selected !== null) {
        setParts(removeCut(parts, selected));
        setSelected(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const exportCut = async () => {
    setSending(true);
    setError(null);
    try {
      const result = await api.cut({
        ...clip.request,
        parts: kept.map(({ start, end }) => ({ start, end })),
        mode,
        name: name.trim() || undefined,
        folder,
        ...(target ? { size: target } : {}),
      });
      if (result.error) setError(result.error);
      else setSent(result.generationId ?? '');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not send the cut.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-xl bg-black">
        <video
          ref={video}
          src={clip.url}
          playsInline
          preload="auto"
          data-testid="cut-video"
          onClick={toggle}
          onLoadedMetadata={(event) => {
            const length = event.currentTarget.duration;
            if (!Number.isFinite(length) || length <= 0) {
              setFailed(true);
              return;
            }
            setDuration(length);
            setPartsState(loadParts(key, length));
            const { videoWidth, videoHeight } = event.currentTarget;
            if (videoWidth > 0 && videoHeight > 0) {
              setNatural({ width: videoWidth, height: videoHeight });
            }
          }}
          onError={() => setFailed(true)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onSeeked={(event) => setTime(event.currentTarget.currentTime)}
          className="mx-auto max-h-[45svh] w-full object-contain"
        />
      </div>

      {failed && (
        <ErrorNote>
          This browser could not open the clip, so it cannot be cut here. A clip saved as MP4
          (H.264) or WebM plays everywhere.
        </ErrorNote>
      )}

      {duration === null && !failed && (
        <div className="grid place-items-center py-6">
          <Spinner className="size-5 text-muted" />
        </div>
      )}

      {duration !== null && parts.length > 0 && (
        <>
          <div className="flex items-center gap-1.5">
            <IconButton label="Previous cut" onClick={() => seek(lastBefore(cuts, time))}>
              ⏮︎
            </IconButton>
            <IconButton label="Back one frame" onClick={() => seek(time - FRAME)}>
              ◂
            </IconButton>
            <IconButton label={playing ? 'Pause' : 'Play'} onClick={toggle} wide>
              {playing ? '❚❚' : '▶︎'}
            </IconButton>
            <IconButton label="Forward one frame" onClick={() => seek(time + FRAME)}>
              ▸
            </IconButton>
            <IconButton label="Next cut" onClick={() => seek(firstAfter(cuts, time, duration))}>
              ⏭︎
            </IconButton>
            <span
              className="ml-auto text-xs text-muted tabular-nums"
              data-testid="cut-time"
              aria-live="off"
            >
              {formatCutTime(time)} / {formatCutTime(duration)}
            </span>
          </div>

          <Timeline
            parts={parts}
            duration={duration}
            time={time}
            selected={selected}
            onSeek={(to) => {
              pause();
              seek(to);
            }}
            onSelect={setSelected}
            onMove={(index, to) => setParts(moveCut(parts, index, to))}
            onRemove={(index) => {
              setParts(removeCut(parts, index));
              setSelected(null);
            }}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={cutHere}>
              ✂︎ Cut here
            </Button>
            <Button
              variant="secondary"
              disabled={kept.length === 0}
              onClick={() =>
                playFrom(kept[0]?.start ?? 0, kept[kept.length - 1]?.end ?? null, true)
              }
            >
              Play the cut
            </Button>
            {cuts.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setParts(wholeClip(duration));
                  setSelected(null);
                }}
              >
                Clear cuts
              </Button>
            )}
          </div>

          {selected !== null && cuts[selected] !== undefined && (
            <div
              className="flex flex-wrap items-center gap-1.5 rounded-xl border border-accent/40 bg-surface-2 px-3 py-2"
              data-testid="cut-selected"
            >
              <span className="mr-auto text-sm">
                Cut {selected + 1} at{' '}
                <span className="tabular-nums">{formatCutTime(cuts[selected]!)}</span>
              </span>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Move the cut back a frame"
                onClick={() => setParts(moveCut(parts, selected, cuts[selected]! - FRAME))}
              >
                − frame
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Move the cut on a frame"
                onClick={() => setParts(moveCut(parts, selected, cuts[selected]! + FRAME))}
              >
                + frame
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setParts(moveCut(parts, selected, time))}
              >
                To playhead
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  setParts(removeCut(parts, selected));
                  setSelected(null);
                }}
              >
                Remove cut
              </Button>
            </div>
          )}

          <Card className="space-y-1.5">
            <h2 className="text-xs font-medium tracking-wide text-muted uppercase">Parts</h2>
            <ul className="divide-y divide-line">
              {parts.map((part, index) => (
                <li
                  key={`${part.start}-${part.end}`}
                  data-testid="cut-part"
                  data-keep={part.keep}
                  className={cn(
                    'flex items-center gap-2 py-1.5',
                    index === current && 'font-medium',
                  )}
                >
                  <span className="w-6 text-xs text-muted tabular-nums">{index + 1}</span>
                  <button
                    type="button"
                    onClick={() => playFrom(part.start, part.end)}
                    aria-label={`Play part ${index + 1}`}
                    className={cn(
                      'min-w-0 flex-1 truncate text-left text-sm tabular-nums',
                      !part.keep && 'text-muted line-through',
                    )}
                  >
                    {formatCutTime(part.start)} – {formatCutTime(part.end)}
                    <span className="ml-2 text-xs text-muted">
                      {(part.end - part.start).toFixed(1)} s
                    </span>
                  </button>
                  <Toggle
                    checked={part.keep}
                    onChange={() => setParts(setKeep(parts, index, !part.keep))}
                    label={`Keep part ${index + 1}`}
                  />
                </li>
              ))}
            </ul>
          </Card>

          <Card className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-xs font-medium tracking-wide text-muted uppercase">Export</h2>
              <span className="text-xs text-muted tabular-nums" data-testid="cut-summary">
                {kept.length} of {parts.length} part{parts.length === 1 ? '' : 's'} ·{' '}
                {formatCutTime(keptLength(parts))}
              </span>
            </div>
            <div className="flex gap-1" role="group" aria-label="Export as">
              {(
                [
                  ['join', 'One video'],
                  ['separate', 'Each part on its own'],
                ] as const
              ).map(([value, text]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => {
                    setMode(value);
                    setSent(null);
                  }}
                  className={cn(
                    'h-8 rounded-lg px-3 text-xs',
                    mode === value ? 'bg-accent text-white' : 'bg-surface-2 text-muted',
                  )}
                >
                  {text}
                </button>
              ))}
            </div>
            {natural && shortSidesFor(natural).length > 0 && (
              <div className="flex flex-wrap gap-1" role="group" aria-label="Size">
                {[null, ...shortSidesFor(natural)].map((side) => (
                  <button
                    key={side ?? 'original'}
                    type="button"
                    aria-pressed={shortSide === side}
                    onClick={() => {
                      setShortSide(side);
                      setSent(null);
                    }}
                    className={cn(
                      'h-8 rounded-lg px-3 text-xs',
                      shortSide === side ? 'bg-accent text-white' : 'bg-surface-2 text-muted',
                    )}
                  >
                    {side === null ? 'Original size' : `${side}p`}
                  </button>
                ))}
              </div>
            )}
            {natural && (
              <SizeComparison
                before={{ size: natural, seconds: duration, bytes: sourceBytes }}
                after={{
                  size: target ?? natural,
                  seconds: keptLength(parts),
                  estimate:
                    sourceBytes && natural
                      ? estimateCutBytes({
                          sourceBytes,
                          sourceSeconds: duration,
                          keptSeconds: keptLength(parts),
                          source: natural,
                          target,
                        })
                      : null,
                }}
                generationId={sent || null}
              />
            )}
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted">Save to</span>
              <span className="min-w-0 flex-1 truncate font-mono" data-testid="cut-folder">
                output{folder ? `/${folder}` : ''}
              </span>
              <Button variant="ghost" size="sm" onClick={() => setChoosingFolder(true)}>
                Change…
              </Button>
            </div>
            <OutputFolderPicker
              open={choosingFolder}
              start={folder}
              onClose={() => setChoosingFolder(false)}
              onChosen={(chosen) => {
                setFolder(chosen);
                setChoosingFolder(false);
              }}
            />
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-label="Name of the cut"
              placeholder="Name"
              className="w-full rounded-lg bg-surface-2 px-3 py-2 text-sm focus:outline-none"
            />
            <Button
              variant="primary"
              busy={sending}
              disabled={kept.length === 0}
              onClick={() => void exportCut()}
            >
              {mode === 'join'
                ? 'Export the cut'
                : `Export ${kept.length} part${kept.length === 1 ? '' : 's'}`}
            </Button>
            {sent !== null && (
              <div className="flex items-center justify-between gap-2" role="status">
                <p className="text-xs text-muted">
                  Sent to ComfyUI. It appears in the gallery when it is done.
                </p>
                <Button variant="ghost" size="sm" onClick={() => navigate('/gallery')}>
                  Gallery
                </Button>
              </div>
            )}
          </Card>
        </>
      )}

      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Where the cut is saved                                              */
/* ------------------------------------------------------------------ */

const FOLDER_KEY = 'latent.cut.folder';

function rememberedFolder(): string {
  try {
    const stored = localStorage.getItem(FOLDER_KEY);
    const clean = stored === null ? null : cleanCutFolder(stored);
    return clean ?? DEFAULT_CUT_FOLDER;
  } catch {
    return DEFAULT_CUT_FOLDER;
  }
}

/**
 * A folder inside ComfyUI's output folder: walked into, or made up new.
 *
 * Only the output folder, because ComfyUI's Save Video writes nowhere else —
 * and a cut saved there is in the gallery like any other result. A folder
 * that does not exist yet is fine: ComfyUI makes it when it saves. Without
 * comfyllama there is no listing, and the path is typed instead.
 */
function OutputFolderPicker({
  open,
  start,
  onClose,
  onChosen,
}: {
  open: boolean;
  start: string;
  onClose: () => void;
  onChosen: (folder: string) => void;
}) {
  const [path, setPath] = useState(start);
  const [newName, setNewName] = useState('');
  const [typed, setTyped] = useState(start);
  useEffect(() => {
    if (open) {
      setPath(start);
      setTyped(start);
      setNewName('');
    }
  }, [open, start]);

  const listing = useQuery({
    queryKey: ['cut-output-folders', path],
    queryFn: () =>
      api.browseFolder({ root: 'output', path, kind: 'video', sort: 'name', order: 'asc' }),
    enabled: open,
    retry: false,
  });
  const segments = path ? path.split('/') : [];
  const up = segments.slice(0, -1).join('/');
  const missing = listing.isError;
  const newPath = newName.trim() ? cleanCutFolder(path ? `${path}/${newName}` : newName) : null;
  const typedPath = cleanCutFolder(typed);

  return (
    <Sheet open={open} onClose={onClose} title="Save the cut in" closeLabel="Cancel">
      <div className="space-y-3" data-testid="cut-folder-picker">
        <nav className="flex flex-wrap items-center gap-1 font-mono text-xs" aria-label="Folder">
          <button type="button" className="text-accent" onClick={() => setPath('')}>
            output
          </button>
          {segments.map((segment, index) => (
            <span key={`${index}-${segment}`} className="flex items-center gap-1">
              <span className="text-muted">/</span>
              <button
                type="button"
                className="text-accent"
                onClick={() => setPath(segments.slice(0, index + 1).join('/'))}
              >
                {segment}
              </button>
            </span>
          ))}
        </nav>

        {listing.isPending && (
          <div className="grid place-items-center py-4">
            <Spinner className="size-5 text-muted" />
          </div>
        )}
        {missing && path !== '' && (
          <p className="text-xs text-muted">
            A new folder: ComfyUI makes it when the cut is saved.
          </p>
        )}
        {listing.data && (
          <ul className="divide-y divide-line rounded-lg bg-surface-2">
            {path !== '' && (
              <li>
                <button
                  type="button"
                  className="w-full px-3 py-2 text-left text-sm text-muted"
                  onClick={() => setPath(up)}
                >
                  ↑ Up
                </button>
              </li>
            )}
            {listing.data.folders.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  className="w-full truncate px-3 py-2 text-left text-sm"
                  onClick={() => setPath(entry.path)}
                >
                  📁 {entry.name}
                </button>
              </li>
            ))}
            {listing.data.folders.length === 0 && (
              <li className="px-3 py-2 text-xs text-muted">No folders in here.</li>
            )}
          </ul>
        )}

        {missing && path === '' ? (
          /*
           * No listing at all — comfyllama is missing or too old — so the
           * folder is typed. It is still checked the way the server checks it.
           */
          <div className="space-y-1.5">
            <input
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              aria-label="Folder inside the output folder"
              placeholder="Latent/cut"
              className="w-full rounded-lg bg-surface-2 px-3 py-2 font-mono text-sm focus:outline-none"
            />
            {typedPath === null && (
              <p className="text-xs text-danger">
                Inside the output folder only: no “..”, no drive letter, no : * ? &quot; &lt; &gt;
                |.
              </p>
            )}
            <Button
              variant="primary"
              disabled={typedPath === null}
              onClick={() => typedPath !== null && onChosen(typedPath)}
            >
              Save here
            </Button>
          </div>
        ) : (
          <>
            <div className="flex gap-2">
              <input
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                aria-label="New folder"
                placeholder="New folder"
                className="min-w-0 flex-1 rounded-lg bg-surface-2 px-3 py-2 text-sm focus:outline-none"
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={newPath === null}
                onClick={() => {
                  if (newPath === null) return;
                  setPath(newPath);
                  setNewName('');
                }}
              >
                Add
              </Button>
            </div>
            <Button variant="primary" onClick={() => onChosen(path)}>
              Save in output{path ? `/${path}` : ''}
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Before and after                                                    */
/* ------------------------------------------------------------------ */

interface MeasuredExport {
  size: CutSize | null;
  bytes: number | null;
  files: number;
}

/**
 * The clip and the export side by side: picture size, length, file size.
 *
 * Before the export the file size on the right is an estimate, and says so;
 * once the run is done it is read off the file (or files) ComfyUI wrote, and
 * the picture size too, as a player reads it.
 */
function SizeComparison({
  before,
  after,
  generationId,
}: {
  before: { size: CutSize; seconds: number; bytes: number | null | undefined };
  after: { size: CutSize; seconds: number; estimate: number | null };
  generationId: string | null;
}) {
  const record = useQuery({
    queryKey: ['cut-export', generationId],
    queryFn: () => api.generation(generationId!),
    enabled: generationId !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'completed' || status === 'failed' || status === 'cancelled' ? false : 1500;
    },
  });
  const finished = record.data?.status === 'completed' ? record.data : null;
  const failed = record.data?.status === 'failed' || record.data?.status === 'cancelled';

  const [measured, setMeasured] = useState<MeasuredExport | null>(null);
  useEffect(() => {
    setMeasured(null);
    if (!finished) return;
    const videos = finished.images.filter((image) => image.kind === 'video');
    if (videos.length === 0) return;
    let live = true;
    void Promise.all([
      Promise.all(videos.map((image) => fileBytes(imageUrl(image)))),
      videoSize(imageUrl(videos[0]!)),
    ]).then(([sizes, size]) => {
      if (!live) return;
      const known = sizes.filter((bytes): bytes is number => bytes !== null);
      setMeasured({
        size,
        bytes: known.length === sizes.length ? known.reduce((a, b) => a + b, 0) : null,
        files: videos.length,
      });
    });
    return () => {
      live = false;
    };
  }, [finished]);

  const dims = (size: CutSize | null) => (size ? `${size.width} × ${size.height}` : '–');
  const beforeBytes = before.bytes;
  const afterBytes = measured?.bytes ?? null;
  const estimating = generationId === null || !measured;
  const shownBytes = estimating ? after.estimate : afterBytes;

  return (
    <div className="rounded-lg bg-surface-2 px-3 py-2 text-xs" data-testid="cut-sizes">
      <div className="grid grid-cols-[auto_1fr_1fr] gap-x-3 gap-y-1 tabular-nums">
        <span />
        <span className="text-muted">Before</span>
        <span className="text-muted">
          After
          {generationId !== null && !measured && !failed && (
            <Spinner className="ml-1.5 inline size-3 align-[-2px] text-muted" />
          )}
        </span>

        <span className="text-muted">Picture</span>
        <span data-testid="cut-size-before">{dims(before.size)}</span>
        <span data-testid="cut-size-after">{dims(measured?.size ?? after.size)}</span>

        <span className="text-muted">Length</span>
        <span>{formatCutTime(before.seconds)}</span>
        <span>{formatCutTime(after.seconds)}</span>

        <span className="text-muted">File</span>
        <span data-testid="cut-bytes-before">
          {beforeBytes === undefined ? '…' : beforeBytes === null ? '–' : formatBytes(beforeBytes)}
        </span>
        <span data-testid="cut-bytes-after">
          {shownBytes === null || shownBytes === undefined ? (
            '–'
          ) : (
            <>
              {estimating ? '≈ ' : ''}
              {formatBytes(shownBytes)}
              {beforeBytes ? (
                <span className="ml-1.5 text-muted">{sizeChange(beforeBytes, shownBytes)}</span>
              ) : null}
            </>
          )}
        </span>
      </div>
      <p className="mt-1.5 text-[11px] text-muted">
        {failed
          ? 'The export did not finish, so there is nothing to measure.'
          : estimating
            ? 'The size after is an estimate until the export is done.'
            : measured && measured.files > 1
              ? `Measured: ${measured.files} files together.`
              : 'Measured on the exported file.'}
      </p>
    </div>
  );
}

/** The cut before a time (or the start), for stepping back through them. */
function lastBefore(cuts: number[], time: number): number {
  return [...cuts].reverse().find((cut) => cut < time - 0.05) ?? 0;
}

/** The cut after a time (or the end). */
function firstAfter(cuts: number[], time: number, duration: number): number {
  return cuts.find((cut) => cut > time + 0.05) ?? duration;
}

function IconButton({
  label,
  onClick,
  children,
  wide = false,
}: {
  label: string;
  onClick: () => void;
  children: string;
  wide?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'grid h-9 place-items-center rounded-lg bg-surface-2 text-sm',
        wide ? 'w-14' : 'w-9',
      )}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* The timeline                                                        */
/* ------------------------------------------------------------------ */

/**
 * The clip as a bar: kept parts solid, dropped ones hatched, each cut a handle
 * to drag, and the playhead. A tap or a drag on the bar itself moves the
 * playhead; a drag on a handle moves that cut.
 *
 * Each handle is a slider for a keyboard and a screen reader too: the arrows
 * move it a frame (a second with Shift), Delete removes it.
 */
function Timeline({
  parts,
  duration,
  time,
  selected,
  onSeek,
  onSelect,
  onMove,
  onRemove,
}: {
  parts: CutPart[];
  duration: number;
  time: number;
  selected: number | null;
  onSeek: (to: number) => void;
  onSelect: (index: number | null) => void;
  onMove: (index: number, to: number) => void;
  onRemove: (index: number) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const dragging = useRef<{ kind: 'seek' } | { kind: 'cut'; index: number } | null>(null);
  const percent = (at: number) => `${(Math.min(Math.max(at, 0), duration) / duration) * 100}%`;

  const timeAt = (clientX: number) => {
    const rect = bar.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return (Math.min(Math.max(clientX - rect.left, 0), rect.width) / rect.width) * duration;
  };

  const down = (event: PointerEvent, target: { kind: 'seek' } | { kind: 'cut'; index: number }) => {
    event.preventDefault();
    event.stopPropagation();
    dragging.current = target;
    bar.current?.setPointerCapture(event.pointerId);
    if (target.kind === 'seek') {
      onSelect(null);
      onSeek(timeAt(event.clientX));
    } else {
      onSelect(target.index);
    }
  };

  const move = (event: PointerEvent) => {
    const target = dragging.current;
    if (!target) return;
    if (target.kind === 'seek') onSeek(timeAt(event.clientX));
    else onMove(target.index, timeAt(event.clientX));
  };

  const up = (event: PointerEvent) => {
    dragging.current = null;
    if (bar.current?.hasPointerCapture(event.pointerId)) {
      bar.current.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div
      ref={bar}
      data-testid="cut-timeline"
      onPointerDown={(event) => down(event, { kind: 'seek' })}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      className="relative h-16 touch-none rounded-xl border border-line bg-surface select-none"
    >
      {parts.map((part, index) => (
        <div
          key={`${part.start}-${part.end}`}
          className={cn(
            'absolute inset-y-2 grid place-items-center overflow-hidden rounded-md text-[10px] tabular-nums',
            part.keep ? 'bg-accent/30 text-body' : 'text-muted',
          )}
          style={{
            left: percent(part.start),
            width: `calc(${percent(part.end - part.start)} - 2px)`,
            marginLeft: index === 0 ? 0 : 1,
            ...(part.keep
              ? {}
              : {
                  backgroundImage:
                    'repeating-linear-gradient(135deg, var(--color-surface-2) 0 6px, transparent 6px 12px)',
                }),
          }}
        >
          {index + 1}
        </div>
      ))}

      {parts.slice(1).map((part, index) => (
        <div
          key={`cut-${index}`}
          role="slider"
          tabIndex={0}
          aria-label={`Cut ${index + 1}`}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration * 10) / 10}
          aria-valuenow={Math.round(part.start * 10) / 10}
          aria-valuetext={formatCutTime(part.start)}
          data-testid="cut-marker"
          onPointerDown={(event) => down(event, { kind: 'cut', index })}
          onFocus={() => onSelect(index)}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 1 : FRAME;
            if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
              event.preventDefault();
              onMove(index, part.start - step);
            } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
              event.preventDefault();
              onMove(index, part.start + step);
            } else if (event.key === 'Delete' || event.key === 'Backspace') {
              event.preventDefault();
              onRemove(index);
            }
          }}
          className="absolute inset-y-0 z-10 -ml-3 flex w-6 cursor-ew-resize justify-center focus:outline-none"
          style={{ left: percent(part.start) }}
        >
          <span className={cn('h-full w-0.5', selected === index ? 'bg-accent' : 'bg-body/70')} />
          <span
            className={cn(
              'absolute -top-1.5 size-3.5 rounded-full border-2 border-surface',
              selected === index ? 'bg-accent' : 'bg-body',
            )}
          />
        </div>
      ))}

      <div
        className="pointer-events-none absolute inset-y-0 z-20 w-px bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
        style={{ left: percent(time) }}
        data-testid="cut-playhead"
      />
    </div>
  );
}
