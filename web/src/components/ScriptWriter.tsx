import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import {
  CAMERA_MOVES,
  DEFAULT_SHOT_SECONDS,
  formatRuntime,
  MAX_SHOT_SECONDS,
  MIN_SHOT_SECONDS,
  SCENE_MOODS,
  SHOT_SIZES,
  scriptRuntime,
  scriptShots,
  shotPrompt,
  shotTimes,
} from '@latent/shared';
import type {
  CameraMove,
  GenerationRecord,
  SceneMood,
  Script,
  ScriptScene,
  ScriptShot,
  ShotSize,
} from '@latent/shared';

import { api, imageUrl, thumbnailUrl } from '../api/client';
import { useGenerations, useWorkflows } from '../api/queries';
import { Button, cn, ErrorNote, Sheet, Spinner } from './ui';

/**
 * The script writer: a film as scenes and shots, rendered a shot at a time and
 * joined into one.
 *
 * Writing a film is mostly *seeing* it — how long it runs, where it turns,
 * which moments carry it — and a list of paragraphs shows none of that. So the
 * script is drawn as well as written: a strip of the whole film to scale, with
 * each shot as wide as it lasts and coloured by what has been rendered; under
 * it the story's arc, how much is at stake from one shot to the next; and a
 * storyboard of every shot with its framing drawn in. The text is underneath
 * all of it, and editing any of it changes the drawings at once.
 */

/* ------------------------------------------------------------------ */
/* Palette                                                             */
/* ------------------------------------------------------------------ */

/** A colour per mood, so a scene reads as what it feels like from across the strip. */
const MOOD_COLOURS: Record<SceneMood, string> = {
  calm: '#2dd4bf',
  tense: '#f97316',
  joyful: '#facc15',
  melancholy: '#60a5fa',
  mysterious: '#a78bfa',
  epic: '#f43f5e',
  romantic: '#f472b6',
  dark: '#94a3b8',
};

const MOVE_GLYPHS: Record<CameraMove, string> = {
  static: '■',
  pan: '↔',
  tilt: '↕',
  dolly_in: '⇥',
  dolly_out: '⇤',
  tracking: '⇉',
  orbit: '↻',
  crane: '⤒',
  handheld: '〰',
};

type ShotState = 'waiting' | 'queued' | 'running' | 'done' | 'failed';

const STATE_LABELS: Record<ShotState, string> = {
  waiting: 'Not rendered',
  queued: 'Queued',
  running: 'Rendering',
  done: 'Rendered',
  failed: 'Failed',
};

const STATE_CLASSES: Record<ShotState, string> = {
  waiting: 'bg-surface-3',
  queued: 'bg-warn/50',
  running: 'bg-accent animate-pulse',
  done: 'bg-success/70',
  failed: 'bg-danger/70',
};

function stateOf(shot: ScriptShot, records: Map<string, GenerationRecord>): ShotState {
  if (!shot.generationId) return 'waiting';
  const record = records.get(shot.generationId);
  if (!record) return 'queued';
  if (record.status === 'completed') return record.images.length > 0 ? 'done' : 'failed';
  if (record.status === 'running') return 'running';
  if (record.status === 'queued') return 'queued';
  return 'failed';
}

/* ------------------------------------------------------------------ */
/* The module                                                          */
/* ------------------------------------------------------------------ */

export function ScriptWriter({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [scriptId, setScriptId] = useState<string | null>(null);

  return (
    <Sheet open={open} onClose={onClose} title="Script writer" full wide>
      {scriptId ? (
        <ScriptEditor id={scriptId} onBack={() => setScriptId(null)} />
      ) : (
        <ScriptList onOpen={setScriptId} />
      )}
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* The list                                                            */
/* ------------------------------------------------------------------ */

function ScriptList({ onOpen }: { onOpen: (id: string) => void }) {
  const client = useQueryClient();
  const scripts = useQuery({ queryKey: ['scripts'], queryFn: api.scripts });
  const [idea, setIdea] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await api.createScript({ idea });
      void client.invalidateQueries({ queryKey: ['scripts'] });
      onOpen(created.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start a script');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5 pb-4">
      <div className="space-y-2 rounded-2xl border border-line bg-surface-2 p-4">
        <p className="text-sm font-medium">A new film</p>
        <p className="text-xs text-muted">
          Say what it is about — a sentence is enough. The model writes it as scenes and shots, each
          shot becomes one video, and the videos are joined into the film.
        </p>
        <textarea
          value={idea}
          onChange={(event) => setIdea(event.target.value)}
          placeholder="A lighthouse keeper finds a message in a bottle that was written by her, years from now…"
          rows={3}
          aria-label="What the film is about"
          className="w-full resize-none rounded-xl border border-line bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none"
        />
        <ErrorNote>{error}</ErrorNote>
        <Button variant="primary" onClick={() => void start()} busy={busy} fullWidth>
          Start a script
        </Button>
      </div>

      <div className="space-y-2">
        <h3 className="text-xs font-medium tracking-wide text-muted uppercase">Your scripts</h3>
        {scripts.isPending && <Spinner className="size-5 text-muted" />}
        {scripts.data?.length === 0 && (
          <p className="text-sm text-muted">None yet. The first one starts above.</p>
        )}
        <ul className="space-y-2">
          {scripts.data?.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                onClick={() => onOpen(entry.id)}
                className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-left active:bg-surface-2"
              >
                <span aria-hidden className="text-2xl">
                  🎬
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{entry.title}</span>
                  <span className="block truncate text-xs text-muted">
                    {entry.logline || 'Not written yet'}
                  </span>
                </span>
                <span className="shrink-0 text-right text-[11px] text-muted tabular-nums">
                  {formatRuntime(entry.runtime)}
                  <br />
                  {entry.shots} {entry.shots === 1 ? 'shot' : 'shots'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The editor                                                          */
/* ------------------------------------------------------------------ */

type Tab = 'story' | 'board' | 'render';

function ScriptEditor({ id, onBack }: { id: string; onBack: () => void }) {
  const client = useQueryClient();
  const stored = useQuery({ queryKey: ['script', id], queryFn: () => api.script(id) });
  const [doc, setDoc] = useState<Script | null>(null);
  const [tab, setTab] = useState<Tab>('story');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingShot, setEditingShot] = useState<string | null>(null);
  const [editingScene, setEditingScene] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  /*
   * Edits are kept here and saved a moment after the last keystroke.
   *
   * Not round-tripped through the query: replacing what is being typed in with
   * what the server said about it half a second ago loses the letters typed in
   * between. The server's copy replaces this one only after something the
   * server did — writing, rendering, joining.
   */
  const unsaved = useRef(false);
  useEffect(() => {
    if (stored.data && (!doc || doc.id !== stored.data.id)) setDoc(stored.data);
  }, [stored.data]);

  useEffect(() => {
    if (!doc || !unsaved.current) return;
    const timer = window.setTimeout(() => void flush(doc), 600);
    return () => window.clearTimeout(timer);
  }, [doc]);

  const flush = async (script: Script) => {
    if (!unsaved.current) return script;
    unsaved.current = false;
    try {
      const saved = await api.saveScript(script);
      client.setQueryData(['script', id], saved);
      void client.invalidateQueries({ queryKey: ['scripts'] });
      return saved;
    } catch (cause) {
      unsaved.current = true;
      setError(cause instanceof Error ? cause.message : 'Could not save');
      return script;
    }
  };

  const edit = (change: (draft: Script) => void) => {
    setDoc((current) => {
      if (!current) return current;
      const next = structuredClone(current);
      change(next);
      unsaved.current = true;
      return next;
    });
  };

  /** Save first, then ask the server to do something with what was saved. */
  const act = async (label: string, run: (script: Script) => Promise<Script | void>) => {
    if (!doc) return;
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      const saved = await flush(doc);
      const result = await run(saved);
      if (result) {
        setDoc(result);
        client.setQueryData(['script', id], result);
        void client.invalidateQueries({ queryKey: ['scripts'] });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That did not work');
    } finally {
      setBusy(null);
    }
  };

  const ids = useMemo(() => {
    if (!doc) return [];
    const list = scriptShots(doc)
      .map((shot) => shot.generationId)
      .filter((value): value is string => Boolean(value));
    if (doc.finalGenerationId) list.push(doc.finalGenerationId);
    return [...new Set(list)];
  }, [doc]);
  const queries = useGenerations(ids);
  const records = useMemo(() => {
    const map = new Map<string, GenerationRecord>();
    for (const query of queries) if (query.data) map.set(query.data.id, query.data);
    return map;
  }, [queries]);

  if (!doc) {
    return (
      <div className="grid place-items-center py-12">
        {stored.error ? (
          <ErrorNote>{String(stored.error)}</ErrorNote>
        ) : (
          <Spinner className="size-6" />
        )}
      </div>
    );
  }

  const runtime = scriptRuntime(doc);
  const shots = scriptShots(doc);
  const shotInEdit = editingShot ? findShot(doc, editingShot) : null;
  const sceneInEdit = editingScene ? doc.scenes.find((scene) => scene.id === editingScene) : null;

  const openShot = (shotId: string) => {
    setSelected(shotId);
    setEditingShot(shotId);
  };

  return (
    <div className="space-y-4 pb-6">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void flush(doc).then(onBack)}
          className="shrink-0 rounded-lg px-2 py-1 text-sm text-accent"
        >
          ‹ Scripts
        </button>
        <input
          value={doc.title}
          onChange={(event) => edit((draft) => void (draft.title = event.target.value))}
          aria-label="Title"
          className="min-w-0 flex-1 rounded-lg bg-transparent px-1 text-lg font-semibold focus:bg-surface-2 focus:outline-none"
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <span data-testid="script-runtime" className="tabular-nums">
          ⏱ {formatRuntime(runtime)}
        </span>
        <span>
          {doc.scenes.length} {doc.scenes.length === 1 ? 'scene' : 'scenes'}
        </span>
        <span>
          {shots.length} {shots.length === 1 ? 'shot' : 'shots'}
        </span>
        {doc.characters.length > 0 && (
          <span>
            {doc.characters.length} {doc.characters.length === 1 ? 'character' : 'characters'}
          </span>
        )}
      </div>

      {shots.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-line bg-surface p-3">
          <FilmStrip script={doc} records={records} selected={selected} onPick={openShot} />
          <IntensityArc script={doc} selected={selected} onPick={openShot} />
        </div>
      )}

      <div
        role="tablist"
        aria-label="Script"
        className="grid grid-cols-3 gap-1 rounded-xl bg-surface-2 p-1"
      >
        {(
          [
            ['story', 'Story'],
            ['board', 'Storyboard'],
            ['render', 'Render'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={cn(
              'rounded-lg py-1.5 text-sm',
              tab === value ? 'bg-surface text-body shadow-sm' : 'text-muted',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <ErrorNote>{error}</ErrorNote>
      {notice && <p className="text-xs text-success">{notice}</p>}

      {tab === 'story' && (
        <StoryTab
          script={doc}
          busy={busy}
          edit={edit}
          onWrite={(mode, instruction, targetSeconds) =>
            void act(mode, (script) =>
              api.writeScript(script.id, { mode, instruction, targetSeconds }).then((result) => {
                if (mode !== 'prompts') setTab('board');
                return result;
              }),
            )
          }
        />
      )}

      {tab === 'board' && (
        <Storyboard
          script={doc}
          records={records}
          selected={selected}
          onShot={openShot}
          onScene={setEditingScene}
          edit={edit}
        />
      )}

      {tab === 'render' && (
        <RenderTab
          script={doc}
          records={records}
          busy={busy}
          edit={edit}
          onShot={openShot}
          onRender={(shotIds, again) =>
            void act('render', async (script) => {
              const result = await api.renderScript(script.id, { shotIds, again });
              if (result.error) setError(result.error);
              else setNotice(`Queued ${result.queued} ${result.queued === 1 ? 'shot' : 'shots'}.`);
              return result.script;
            })
          }
          onAssemble={() =>
            void act('assemble', async (script) => {
              const result = await api.assembleScript(script.id);
              if (result.error) setError(result.error);
              else setNotice('Joining the shots into one film.');
              return result.script;
            })
          }
        />
      )}

      {shotInEdit && (
        <ShotEditor
          script={doc}
          scene={shotInEdit.scene}
          shot={shotInEdit.shot}
          index={shots.findIndex((shot) => shot.id === shotInEdit.shot.id)}
          state={stateOf(shotInEdit.shot, records)}
          record={
            shotInEdit.shot.generationId ? records.get(shotInEdit.shot.generationId) : undefined
          }
          busy={busy}
          edit={edit}
          onClose={() => setEditingShot(null)}
          onRender={() =>
            void act('render', async (script) => {
              const result = await api.renderScript(script.id, {
                shotIds: [shotInEdit.shot.id],
                again: true,
              });
              if (result.error) setError(result.error);
              return result.script;
            })
          }
        />
      )}

      {sceneInEdit && (
        <SceneEditor scene={sceneInEdit} edit={edit} onClose={() => setEditingScene(null)} />
      )}
    </div>
  );
}

function findShot(script: Script, id: string): { scene: ScriptScene; shot: ScriptShot } | null {
  for (const scene of script.scenes) {
    const shot = scene.shots.find((candidate) => candidate.id === id);
    if (shot) return { scene, shot };
  }
  return null;
}

function newShot(): ScriptShot {
  return {
    id: crypto.randomUUID(),
    action: '',
    size: 'medium',
    move: 'static',
    duration: DEFAULT_SHOT_SECONDS,
    intensity: 3,
    dialogue: '',
    prompt: '',
    generationId: null,
  };
}

/* ------------------------------------------------------------------ */
/* The film strip                                                      */
/* ------------------------------------------------------------------ */

/**
 * The whole film, to scale.
 *
 * Every scene a band in its mood's colour, every shot a cell as wide as it
 * lasts, filled in by how far its render has got. A finished shot shows its
 * own first frame, so a rendered film reads as a contact sheet of itself.
 */
function FilmStrip({
  script,
  records,
  selected,
  onPick,
}: {
  script: Script;
  records: Map<string, GenerationRecord>;
  selected: string | null;
  onPick: (shotId: string) => void;
}) {
  const runtime = Math.max(scriptRuntime(script), 0.001);
  const ticks = rulerTicks(runtime);
  let number = 0;

  return (
    <div data-testid="film-strip" className="space-y-1">
      <div className="flex w-full gap-0.5 overflow-hidden rounded-lg">
        {script.scenes.map((scene) => {
          const length = scene.shots.reduce((sum, shot) => sum + shot.duration, 0);
          if (length === 0) return null;
          return (
            <div
              key={scene.id}
              className="min-w-0"
              style={{ flexGrow: length, flexBasis: 0 }}
              title={scene.heading}
            >
              <div
                className="truncate px-1 text-[9px] leading-4 font-semibold text-black/80 uppercase"
                style={{ backgroundColor: MOOD_COLOURS[scene.mood] }}
              >
                {scene.heading || 'Scene'}
              </div>
              <div className="flex h-11 gap-px">
                {scene.shots.map((shot) => {
                  number += 1;
                  const state = stateOf(shot, records);
                  const record = shot.generationId ? records.get(shot.generationId) : undefined;
                  const still = record?.images.find((image) => image.hasThumbnail);
                  return (
                    <button
                      key={shot.id}
                      type="button"
                      onClick={() => onPick(shot.id)}
                      aria-label={`Shot ${number}: ${STATE_LABELS[state]}`}
                      className={cn(
                        'relative min-w-0 overflow-hidden bg-cover bg-center text-[10px] font-semibold text-white',
                        STATE_CLASSES[state],
                        selected === shot.id && 'ring-2 ring-white ring-inset',
                      )}
                      style={{
                        flexGrow: shot.duration,
                        flexBasis: 0,
                        backgroundImage: still ? `url(${thumbnailUrl(still)})` : undefined,
                      }}
                    >
                      <span className="absolute top-0.5 left-1 [text-shadow:0_1px_2px_rgb(0_0_0/0.8)]">
                        {number}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div className="relative h-3 text-[9px] text-muted tabular-nums">
        {ticks.map((tick) => (
          <span
            key={tick}
            className="absolute -translate-x-1/2 first:translate-x-0 last:-translate-x-full"
            style={{ left: `${(tick / runtime) * 100}%` }}
          >
            {formatRuntime(tick)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Five or so round numbers along the film, ending where it ends. */
function rulerTicks(runtime: number): number[] {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300];
  const step = steps.find((candidate) => runtime / candidate <= 6) ?? 600;
  const ticks: number[] = [];
  for (let at = 0; at < runtime - step / 3; at += step) ticks.push(at);
  ticks.push(runtime);
  return ticks;
}

/* ------------------------------------------------------------------ */
/* The arc                                                             */
/* ------------------------------------------------------------------ */

/**
 * How much is at stake, across the film.
 *
 * Each shot a point at its middle, its height its intensity, joined into a
 * curve with the area under it filled — the shape of the story, which is the
 * thing a list of shots most completely hides. Scenes are marked where they
 * change, so a flat stretch can be traced to the scene that is flat.
 */
function IntensityArc({
  script,
  selected,
  onPick,
}: {
  script: Script;
  selected: string | null;
  onPick: (shotId: string) => void;
}) {
  const times = shotTimes(script);
  const runtime = Math.max(scriptRuntime(script), 0.001);
  const height = 60;
  const points = times.map(({ shot, start, end }) => ({
    id: shot.id,
    x: (start + end) / 2,
    y: height - (shot.intensity / 5) * (height - 8),
    intensity: shot.intensity,
  }));
  if (points.length === 0) return null;

  const line = [
    `M 0 ${points[0]!.y}`,
    ...points.map((point) => `L ${point.x} ${point.y}`),
    `L ${runtime} ${points[points.length - 1]!.y}`,
  ].join(' ');
  const area = `${line} L ${runtime} ${height} L 0 ${height} Z`;
  const boundaries = times
    .filter((entry, index) => index > 0 && entry.sceneIndex !== times[index - 1]!.sceneIndex)
    .map((entry) => entry.start);

  return (
    <div data-testid="intensity-arc" className="space-y-0.5">
      <p className="text-[10px] tracking-wide text-muted uppercase">Arc</p>
      <div className="relative h-16">
        <svg
          viewBox={`0 0 ${runtime} ${height}`}
          preserveAspectRatio="none"
          className="absolute inset-0 size-full overflow-visible"
          aria-hidden
        >
          <defs>
            <linearGradient id="arc-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--color-accent)" stopOpacity="0.55" />
              <stop offset="100%" stopColor="var(--color-accent)" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {[1, 2, 3, 4, 5].map((level) => (
            <line
              key={level}
              x1={0}
              x2={runtime}
              y1={height - (level / 5) * (height - 8)}
              y2={height - (level / 5) * (height - 8)}
              stroke="var(--color-line)"
              strokeDasharray="2 3"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {boundaries.map((at) => (
            <line
              key={at}
              x1={at}
              x2={at}
              y1={0}
              y2={height}
              stroke="var(--color-muted)"
              strokeOpacity={0.5}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path d={area} fill="url(#arc-fill)" />
          <path
            d={line}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth={2}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {points.map((point, index) => (
          <button
            key={point.id}
            type="button"
            onClick={() => onPick(point.id)}
            aria-label={`Shot ${index + 1}, intensity ${point.intensity}`}
            className={cn(
              'absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ink',
              selected === point.id ? 'scale-150 bg-white' : 'bg-accent',
            )}
            style={{ left: `${(point.x / runtime) * 100}%`, top: `${(point.y / height) * 100}%` }}
          />
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Framing                                                             */
/* ------------------------------------------------------------------ */

/**
 * The shot's framing, drawn: a figure in a 16:9 frame, as big as the shot is
 * close. What a storyboard artist's thumbnail tells you at a glance, and what
 * "medium" in a dropdown never does.
 */
function Framing({ size, className }: { size: ShotSize; className?: string }) {
  const figure: Record<ShotSize, ReactNode> = {
    extreme_wide: (
      <>
        <line x1="0" y1="20" x2="48" y2="20" stroke="currentColor" strokeOpacity="0.35" />
        <circle cx="24" cy="16.2" r="0.9" fill="currentColor" />
        <rect x="23.4" y="17.1" width="1.2" height="2.9" rx="0.5" fill="currentColor" />
      </>
    ),
    wide: (
      <>
        <line x1="0" y1="23" x2="48" y2="23" stroke="currentColor" strokeOpacity="0.35" />
        <circle cx="24" cy="10" r="2.2" fill="currentColor" />
        <rect x="22.4" y="12.6" width="3.2" height="10.4" rx="1.2" fill="currentColor" />
      </>
    ),
    medium: (
      <>
        <circle cx="24" cy="9" r="4.2" fill="currentColor" />
        <path d="M14 27 Q14 14 24 14 Q34 14 34 27 Z" fill="currentColor" />
      </>
    ),
    close: (
      <>
        <circle cx="24" cy="12" r="8" fill="currentColor" />
        <path d="M8 27 Q10 20 24 20 Q38 20 40 27 Z" fill="currentColor" />
      </>
    ),
    extreme_close: (
      <>
        <ellipse
          cx="24"
          cy="13.5"
          rx="13"
          ry="6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        />
        <circle cx="24" cy="13.5" r="4" fill="currentColor" />
      </>
    ),
  };
  return (
    <svg viewBox="0 0 48 27" className={className} aria-hidden>
      {figure[size]}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Story                                                               */
/* ------------------------------------------------------------------ */

const LENGTHS = [
  { seconds: 30, label: '30 s' },
  { seconds: 60, label: '1 min' },
  { seconds: 120, label: '2 min' },
  { seconds: 180, label: '3 min' },
];

function StoryTab({
  script,
  busy,
  edit,
  onWrite,
}: {
  script: Script;
  busy: string | null;
  edit: (change: (draft: Script) => void) => void;
  onWrite: (mode: 'draft' | 'revise' | 'prompts', instruction?: string, seconds?: number) => void;
}) {
  const [length, setLength] = useState(60);
  const [instruction, setInstruction] = useState('');
  const written = script.scenes.length > 0;

  return (
    <div className="space-y-4">
      <Field label="The idea">
        <textarea
          value={script.idea}
          onChange={(event) => edit((draft) => void (draft.idea = event.target.value))}
          rows={4}
          aria-label="The idea"
          placeholder="What happens, to whom, and why it matters."
          className={TEXTAREA}
        />
      </Field>

      <div className="space-y-2">
        <p className="text-xs text-muted">How long</p>
        <div className="flex gap-1.5">
          {LENGTHS.map((option) => (
            <button
              key={option.seconds}
              type="button"
              aria-pressed={length === option.seconds}
              onClick={() => setLength(option.seconds)}
              className={cn(
                'flex-1 rounded-lg py-1.5 text-sm',
                length === option.seconds ? 'bg-accent text-white' : 'bg-surface-2 text-muted',
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
        <Button
          variant="primary"
          fullWidth
          busy={busy === 'draft'}
          disabled={busy !== null || !script.idea.trim()}
          onClick={() => onWrite('draft', script.idea, length)}
        >
          {written ? 'Write it again from the idea' : 'Write the script'}
        </Button>
        {busy === 'draft' && (
          <p className="text-center text-xs text-muted">
            Writing scenes and shots — a long film takes the model a minute or two.
          </p>
        )}
      </div>

      {written && (
        <div className="space-y-2 rounded-2xl border border-line bg-surface p-3">
          <p className="text-sm font-medium">Change it</p>
          <textarea
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            rows={2}
            aria-label="What to change"
            placeholder="Make the ending ambiguous. Add a scene on the boat. Fewer close-ups."
            className={TEXTAREA}
          />
          <div className="flex gap-2">
            <Button
              fullWidth
              busy={busy === 'revise'}
              disabled={busy !== null || !instruction.trim()}
              onClick={() => onWrite('revise', instruction)}
            >
              Revise
            </Button>
            <Button
              fullWidth
              busy={busy === 'prompts'}
              disabled={busy !== null}
              onClick={() => onWrite('prompts')}
            >
              Write every prompt
            </Button>
          </div>
        </div>
      )}

      <Field label="Logline">
        <input
          value={script.logline}
          onChange={(event) => edit((draft) => void (draft.logline = event.target.value))}
          aria-label="Logline"
          className={INPUT}
        />
      </Field>
      <Field label="Look" hint="Shared by every shot: medium, light, palette, lens.">
        <textarea
          value={script.style}
          onChange={(event) => edit((draft) => void (draft.style = event.target.value))}
          rows={2}
          aria-label="Look"
          className={TEXTAREA}
        />
      </Field>
      <Field label="Avoid" hint="Said to the video model for every shot.">
        <input
          value={script.negative}
          onChange={(event) => edit((draft) => void (draft.negative = event.target.value))}
          aria-label="Avoid"
          className={INPUT}
        />
      </Field>

      <Characters script={script} edit={edit} />
    </div>
  );
}

/**
 * The cast, described once.
 *
 * A video model has no memory between shots, so "Mara" in the fourth shot is
 * nobody. Every shot that names a character is sent with that character's
 * description, which is what keeps her the same woman in the same coat.
 */
function Characters({
  script,
  edit,
}: {
  script: Script;
  edit: (change: (draft: Script) => void) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium tracking-wide text-muted uppercase">Cast</h3>
        <button
          type="button"
          onClick={() =>
            edit((draft) => draft.characters.push({ id: crypto.randomUUID(), name: '', look: '' }))
          }
          className="text-xs text-accent"
        >
          ＋ Character
        </button>
      </div>
      {script.characters.length === 0 && (
        <p className="text-xs text-muted">
          Nobody yet. Characters described here are described in every shot they appear in.
        </p>
      )}
      <ul className="space-y-2">
        {script.characters.map((character, index) => (
          <li
            key={character.id}
            className="flex gap-3 rounded-xl border border-line bg-surface p-2.5"
          >
            <span
              aria-hidden
              className="grid size-10 shrink-0 place-items-center rounded-full text-sm font-semibold text-black"
              style={{ backgroundColor: castColour(index) }}
            >
              {initials(character.name)}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <input
                value={character.name}
                onChange={(event) =>
                  edit((draft) => void (draft.characters[index]!.name = event.target.value))
                }
                placeholder="Name"
                aria-label={`Character ${index + 1} name`}
                className="w-full bg-transparent text-sm font-medium focus:outline-none"
              />
              <textarea
                value={character.look}
                onChange={(event) =>
                  edit((draft) => void (draft.characters[index]!.look = event.target.value))
                }
                placeholder="What they look like"
                rows={2}
                aria-label={`Character ${index + 1} look`}
                className="w-full resize-none bg-transparent text-xs text-muted focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => edit((draft) => void draft.characters.splice(index, 1))}
              aria-label={`Remove ${character.name || 'character'}`}
              className="self-start text-muted"
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function castColour(index: number): string {
  const palette = ['#fda4af', '#93c5fd', '#fcd34d', '#86efac', '#c4b5fd', '#fdba74', '#67e8f9'];
  return palette[index % palette.length]!;
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]!.toUpperCase())
      .join('') || '?'
  );
}

/* ------------------------------------------------------------------ */
/* Storyboard                                                          */
/* ------------------------------------------------------------------ */

function Storyboard({
  script,
  records,
  selected,
  onShot,
  onScene,
  edit,
}: {
  script: Script;
  records: Map<string, GenerationRecord>;
  selected: string | null;
  onShot: (id: string) => void;
  onScene: (id: string) => void;
  edit: (change: (draft: Script) => void) => void;
}) {
  let number = 0;
  return (
    <div className="space-y-5">
      {script.scenes.length === 0 && (
        <p className="py-6 text-center text-sm text-muted">
          No scenes yet. Write the script from the idea, or add a scene by hand.
        </p>
      )}
      {script.scenes.map((scene, sceneIndex) => (
        <section
          key={scene.id}
          aria-label={`Scene ${sceneIndex + 1}`}
          className="space-y-2 border-l-4 pl-3"
          style={{ borderColor: MOOD_COLOURS[scene.mood] }}
        >
          <button
            type="button"
            onClick={() => onScene(scene.id)}
            className="block w-full text-left"
          >
            <span className="flex items-baseline gap-2">
              <span className="font-mono text-xs font-semibold tracking-wide uppercase">
                {sceneIndex + 1}. {scene.heading || 'Untitled scene'}
              </span>
              <span
                className="rounded-full px-1.5 text-[10px] text-black"
                style={{ backgroundColor: MOOD_COLOURS[scene.mood] }}
              >
                {scene.mood}
              </span>
            </span>
            {scene.summary && (
              <span className="mt-0.5 block text-xs text-muted">{scene.summary}</span>
            )}
          </button>

          <ul className="grid grid-cols-2 gap-2 tablet:grid-cols-3 wide:grid-cols-4">
            {scene.shots.map((shot) => {
              number += 1;
              const state = stateOf(shot, records);
              const record = shot.generationId ? records.get(shot.generationId) : undefined;
              const still = record?.images.find((image) => image.hasThumbnail);
              return (
                <li key={shot.id}>
                  <button
                    type="button"
                    onClick={() => onShot(shot.id)}
                    aria-label={`Shot ${number}`}
                    className={cn(
                      'block w-full overflow-hidden rounded-xl border bg-surface text-left active:bg-surface-2',
                      selected === shot.id ? 'border-accent' : 'border-line',
                    )}
                  >
                    <span className="relative block aspect-video bg-surface-2 text-muted">
                      {still ? (
                        <img
                          src={thumbnailUrl(still)}
                          alt=""
                          className="size-full object-cover"
                          loading="lazy"
                        />
                      ) : (
                        <Framing size={shot.size} className="size-full p-2" />
                      )}
                      <span className="absolute top-1 left-1 rounded bg-black/60 px-1 text-[10px] font-semibold text-white">
                        {number}
                      </span>
                      <span className="absolute top-1 right-1 rounded bg-black/60 px-1 text-[10px] text-white tabular-nums">
                        {shot.duration}s
                      </span>
                      <span
                        title={CAMERA_MOVES.find((move) => move.value === shot.move)?.label}
                        className="absolute bottom-1 left-1 rounded bg-black/60 px-1 text-[10px] text-white"
                      >
                        {MOVE_GLYPHS[shot.move]}
                      </span>
                      <span
                        title={STATE_LABELS[state]}
                        className={cn(
                          'absolute right-1 bottom-1 size-2.5 rounded-full ring-1 ring-black/50',
                          STATE_CLASSES[state],
                        )}
                      />
                    </span>
                    <span className="block space-y-1 p-2">
                      <span className="line-clamp-3 block text-xs">
                        {shot.action || <span className="text-muted">Nothing happens yet</span>}
                      </span>
                      {shot.dialogue && (
                        <span className="line-clamp-2 block text-[11px] text-muted italic">
                          “{shot.dialogue}”
                        </span>
                      )}
                      <IntensityDots value={shot.intensity} />
                    </span>
                  </button>
                </li>
              );
            })}
            <li>
              <button
                type="button"
                onClick={() => {
                  const shot = newShot();
                  edit((draft) => void draft.scenes[sceneIndex]!.shots.push(shot));
                  onShot(shot.id);
                }}
                className="grid aspect-video w-full place-items-center rounded-xl border border-dashed border-line text-sm text-muted active:bg-surface-2"
              >
                ＋ Shot
              </button>
            </li>
          </ul>
        </section>
      ))}
      <Button
        fullWidth
        onClick={() => {
          const id = crypto.randomUUID();
          edit((draft) =>
            draft.scenes.push({
              id,
              heading: 'EXT. SOMEWHERE – DAY',
              summary: '',
              mood: 'calm',
              shots: [newShot()],
            }),
          );
          onScene(id);
        }}
      >
        ＋ Scene
      </Button>
    </div>
  );
}

function IntensityDots({ value }: { value: number }) {
  return (
    <span className="flex gap-0.5" aria-label={`Intensity ${value} of 5`}>
      {[1, 2, 3, 4, 5].map((level) => (
        <span
          key={level}
          className={cn('h-1 flex-1 rounded-full', level <= value ? 'bg-accent' : 'bg-surface-3')}
        />
      ))}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* One shot                                                            */
/* ------------------------------------------------------------------ */

function ShotEditor({
  script,
  scene,
  shot,
  index,
  state,
  record,
  busy,
  edit,
  onClose,
  onRender,
}: {
  script: Script;
  scene: ScriptScene;
  shot: ScriptShot;
  index: number;
  state: ShotState;
  record: GenerationRecord | undefined;
  busy: string | null;
  edit: (change: (draft: Script) => void) => void;
  onClose: () => void;
  onRender: () => void;
}) {
  const change = (fn: (target: ScriptShot) => void) =>
    edit((draft) => {
      const found = findShot(draft, shot.id);
      if (found) fn(found.shot);
    });
  const composed = shotPrompt(script, scene, { ...shot, prompt: '' });
  const clip = record?.images[0];

  return (
    <Sheet open onClose={onClose} title={`Shot ${index + 1}`} full>
      <div className="space-y-4 pb-4">
        <div className="relative overflow-hidden rounded-xl bg-surface-2 text-muted">
          {state === 'done' && clip ? (
            <video
              data-testid="shot-clip"
              src={imageUrl(clip)}
              controls
              loop
              playsInline
              preload="metadata"
              className="aspect-video w-full bg-black object-contain"
            />
          ) : (
            <Framing size={shot.size} className="aspect-video w-full p-4" />
          )}
          <span
            className={cn(
              'absolute top-2 right-2 rounded-full px-2 py-0.5 text-[11px] text-white',
              STATE_CLASSES[state],
            )}
          >
            {STATE_LABELS[state]}
          </span>
        </div>

        <Field label="Action">
          <textarea
            value={shot.action}
            onChange={(event) => change((target) => void (target.action = event.target.value))}
            rows={3}
            aria-label="Action"
            className={TEXTAREA}
          />
        </Field>

        <div className="space-y-1.5">
          <p className="text-xs text-muted">Framing</p>
          <div className="grid grid-cols-5 gap-1">
            {SHOT_SIZES.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={shot.size === option.value}
                aria-label={option.label}
                onClick={() => change((target) => void (target.size = option.value))}
                className={cn(
                  'flex flex-col items-center gap-0.5 rounded-lg border p-1 text-[10px]',
                  shot.size === option.value
                    ? 'border-accent bg-accent/15 text-accent'
                    : 'border-line text-muted',
                )}
              >
                <Framing size={option.value} className="h-6 w-full" />
                <span className="truncate">{option.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <p className="text-xs text-muted">Camera</p>
          <div className="flex flex-wrap gap-1">
            {CAMERA_MOVES.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={shot.move === option.value}
                onClick={() => change((target) => void (target.move = option.value))}
                className={cn(
                  'rounded-full px-2.5 py-1 text-xs',
                  shot.move === option.value ? 'bg-accent text-white' : 'bg-surface-2 text-muted',
                )}
              >
                {MOVE_GLYPHS[option.value]} {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <label className="space-y-1">
            <span className="flex justify-between text-xs text-muted">
              Length <span className="text-body tabular-nums">{shot.duration} s</span>
            </span>
            <input
              type="range"
              min={MIN_SHOT_SECONDS}
              max={MAX_SHOT_SECONDS}
              step={0.5}
              value={shot.duration}
              aria-label="Length in seconds"
              onChange={(event) =>
                change((target) => void (target.duration = Number(event.target.value)))
              }
              className="w-full accent-[var(--color-accent)]"
            />
          </label>
          <div className="space-y-1">
            <span className="block text-xs text-muted">Intensity</span>
            <div className="flex gap-1" role="group" aria-label="Intensity">
              {[1, 2, 3, 4, 5].map((level) => (
                <button
                  key={level}
                  type="button"
                  aria-pressed={shot.intensity === level}
                  aria-label={`Intensity ${level}`}
                  onClick={() => change((target) => void (target.intensity = level))}
                  className={cn(
                    'h-6 flex-1 rounded-md',
                    level <= shot.intensity ? 'bg-accent' : 'bg-surface-3',
                  )}
                />
              ))}
            </div>
          </div>
        </div>

        <Field label="Dialogue or on-screen text">
          <input
            value={shot.dialogue}
            onChange={(event) => change((target) => void (target.dialogue = event.target.value))}
            aria-label="Dialogue"
            className={INPUT}
          />
        </Field>

        <Field
          label="Video prompt"
          hint={
            shot.prompt.trim()
              ? 'Written for this shot. Clear it to go back to the one put together from the script.'
              : 'Put together from the action, the camera, the scene and the look. Write your own to replace it.'
          }
        >
          <textarea
            value={shot.prompt}
            onChange={(event) => change((target) => void (target.prompt = event.target.value))}
            rows={4}
            aria-label="Video prompt"
            placeholder={composed}
            className={TEXTAREA}
          />
        </Field>

        <div className="flex gap-2">
          <Button
            variant="primary"
            fullWidth
            busy={busy === 'render'}
            disabled={busy !== null || !script.workflowId}
            onClick={onRender}
          >
            {shot.generationId ? 'Render again' : 'Render this shot'}
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              edit((draft) => {
                const found = findShot(draft, shot.id);
                if (found) found.scene.shots = found.scene.shots.filter((s) => s.id !== shot.id);
              });
              onClose();
            }}
          >
            Delete
          </Button>
        </div>
        <div className="flex gap-2">
          <Button
            fullWidth
            size="sm"
            onClick={() =>
              edit((draft) => {
                const found = findShot(draft, shot.id);
                if (!found) return;
                const shots = found.scene.shots;
                const at = shots.findIndex((s) => s.id === shot.id);
                if (at > 0) [shots[at - 1], shots[at]] = [shots[at]!, shots[at - 1]!];
              })
            }
          >
            ← Earlier
          </Button>
          <Button
            fullWidth
            size="sm"
            onClick={() =>
              edit((draft) => {
                const found = findShot(draft, shot.id);
                if (!found) return;
                const shots = found.scene.shots;
                const at = shots.findIndex((s) => s.id === shot.id);
                if (at >= 0 && at < shots.length - 1) {
                  [shots[at + 1], shots[at]] = [shots[at]!, shots[at + 1]!];
                }
              })
            }
          >
            Later →
          </Button>
        </div>
        {!script.workflowId && (
          <p className="text-xs text-warn">Choose a video workflow under Render first.</p>
        )}
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* One scene                                                           */
/* ------------------------------------------------------------------ */

function SceneEditor({
  scene,
  edit,
  onClose,
}: {
  scene: ScriptScene;
  edit: (change: (draft: Script) => void) => void;
  onClose: () => void;
}) {
  const change = (fn: (target: ScriptScene) => void) =>
    edit((draft) => {
      const found = draft.scenes.find((candidate) => candidate.id === scene.id);
      if (found) fn(found);
    });

  return (
    <Sheet open onClose={onClose} title="Scene">
      <div className="space-y-4 pb-4">
        <Field label="Heading" hint="Where and when: EXT. HARBOUR – DAWN">
          <input
            value={scene.heading}
            onChange={(event) => change((target) => void (target.heading = event.target.value))}
            aria-label="Heading"
            className={cn(INPUT, 'font-mono uppercase')}
          />
        </Field>
        <Field label="What it is for">
          <textarea
            value={scene.summary}
            onChange={(event) => change((target) => void (target.summary = event.target.value))}
            rows={3}
            aria-label="Summary"
            className={TEXTAREA}
          />
        </Field>
        <div className="space-y-1.5">
          <p className="text-xs text-muted">Mood</p>
          <div className="grid grid-cols-4 gap-1.5">
            {SCENE_MOODS.map((mood) => (
              <button
                key={mood}
                type="button"
                aria-pressed={scene.mood === mood}
                onClick={() => change((target) => void (target.mood = mood))}
                className={cn(
                  'rounded-lg border-2 py-1.5 text-xs capitalize',
                  scene.mood === mood ? 'text-body' : 'border-transparent text-muted',
                )}
                style={{
                  borderColor: scene.mood === mood ? MOOD_COLOURS[mood] : undefined,
                  backgroundColor: `${MOOD_COLOURS[mood]}22`,
                }}
              >
                {mood}
              </button>
            ))}
          </div>
        </div>
        <Button
          variant="danger"
          fullWidth
          onClick={() => {
            edit((draft) => void (draft.scenes = draft.scenes.filter((s) => s.id !== scene.id)));
            onClose();
          }}
        >
          Delete the scene and its shots
        </Button>
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Render                                                              */
/* ------------------------------------------------------------------ */

function RenderTab({
  script,
  records,
  busy,
  edit,
  onShot,
  onRender,
  onAssemble,
}: {
  script: Script;
  records: Map<string, GenerationRecord>;
  busy: string | null;
  edit: (change: (draft: Script) => void) => void;
  onShot: (id: string) => void;
  onRender: (shotIds?: string[], again?: boolean) => void;
  onAssemble: () => void;
}) {
  const workflows = useWorkflows();
  const shots = scriptShots(script);
  const states = shots.map((shot) => stateOf(shot, records));
  const count = (state: ShotState) => states.filter((value) => value === state).length;
  const done = count('done');
  const missing = shots.filter(
    (_, index) => states[index] === 'waiting' || states[index] === 'failed',
  );
  const final = script.finalGenerationId ? records.get(script.finalGenerationId) : undefined;
  const film = final?.status === 'completed' ? final.images[0] : undefined;

  const options = (workflows.data ?? []).filter((workflow) => workflow.visible);
  const video = options.filter((workflow) => workflow.producesVideo);

  return (
    <div className="space-y-4">
      <label className="block space-y-1">
        <span className="text-xs text-muted">Rendered with</span>
        <select
          value={script.workflowId ?? ''}
          onChange={(event) =>
            edit((draft) => void (draft.workflowId = event.target.value || null))
          }
          aria-label="Video workflow"
          className={INPUT}
        >
          <option value="">Choose a workflow…</option>
          {(video.length > 0 ? video : options).map((workflow) => (
            <option key={workflow.id} value={workflow.id}>
              {workflow.name}
              {workflow.producesVideo ? '' : ' (pictures)'}
            </option>
          ))}
        </select>
        <span className="block text-[11px] text-muted">
          Each shot is queued with this workflow’s last settings, its own prompt, and a frame count
          for its length.
        </span>
      </label>

      {/* How far along: one bar, segment per state. */}
      <div className="space-y-1.5" data-testid="render-progress">
        <div className="flex h-3 overflow-hidden rounded-full bg-surface-3">
          {(['done', 'running', 'queued', 'failed'] as const).map((state) =>
            count(state) > 0 ? (
              <span
                key={state}
                className={STATE_CLASSES[state]}
                style={{ width: `${(count(state) / Math.max(shots.length, 1)) * 100}%` }}
              />
            ) : null,
          )}
        </div>
        <p className="text-xs text-muted">
          {done} of {shots.length} rendered
          {count('running') + count('queued') > 0 &&
            ` · ${count('running') + count('queued')} on the way`}
          {count('failed') > 0 && ` · ${count('failed')} failed`}
        </p>
      </div>

      <Button
        variant="primary"
        fullWidth
        busy={busy === 'render'}
        disabled={busy !== null || !script.workflowId || missing.length === 0}
        onClick={() => onRender()}
      >
        {missing.length === 0
          ? 'Every shot is queued or rendered'
          : `Render ${missing.length} ${missing.length === 1 ? 'shot' : 'shots'}`}
      </Button>

      <ol className="space-y-1">
        {shots.map((shot, index) => (
          <li key={shot.id} className="flex items-center gap-2 rounded-lg bg-surface px-2 py-1.5">
            <span className={cn('size-2.5 shrink-0 rounded-full', STATE_CLASSES[states[index]!])} />
            <button
              type="button"
              onClick={() => onShot(shot.id)}
              className="min-w-0 flex-1 truncate text-left text-xs"
            >
              <span className="text-muted tabular-nums">{index + 1}.</span>{' '}
              {shot.action || 'Untitled shot'}
            </button>
            <span className="shrink-0 text-[11px] text-muted">{STATE_LABELS[states[index]!]}</span>
          </li>
        ))}
      </ol>

      <div className="space-y-2 rounded-2xl border border-line bg-surface p-3">
        <p className="text-sm font-medium">The film</p>
        <p className="text-xs text-muted">
          Every rendered shot, joined in script order by a ComfyUI workflow and saved to the
          gallery.
        </p>
        <Button
          fullWidth
          busy={busy === 'assemble'}
          disabled={busy !== null || shots.length === 0 || done < shots.length}
          onClick={onAssemble}
        >
          {done < shots.length
            ? `Join when all ${shots.length} shots are rendered`
            : script.finalGenerationId
              ? 'Join them again'
              : 'Join into one film'}
        </Button>
        {final && !film && (
          <p className="text-xs text-muted">
            {final.status === 'failed' || final.status === 'cancelled'
              ? `The join failed${final.error ? `: ${final.error}` : '.'}`
              : 'Joining…'}
          </p>
        )}
        {film && (
          <video
            data-testid="script-film"
            src={imageUrl(film)}
            controls
            playsInline
            preload="metadata"
            className="aspect-video w-full rounded-xl bg-black object-contain"
          />
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Bits                                                                */
/* ------------------------------------------------------------------ */

const INPUT =
  'w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none';
const TEXTAREA = cn(INPUT, 'resize-y');

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted">{label}</p>
      {children}
      {hint && <p className="text-[11px] text-muted">{hint}</p>}
    </div>
  );
}
