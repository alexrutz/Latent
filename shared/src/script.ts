import type { ApiWorkflow, ObjectInfo } from './comfyTypes.js';

/**
 * A film, written down: the script writer's document.
 *
 * A script is scenes, and a scene is shots. The shot is the unit everything
 * else is built from, because it is the unit a video model renders: one prompt,
 * a few seconds, one camera. A scene is the story's unit — where and when, and
 * what it is about — and it carries the setting every shot in it shares. The
 * script carries what every shot in the whole film shares: the look, and the
 * people in it, described once so that the third shot of the second scene shows
 * the same woman in the same coat as the first.
 *
 * Kept as one document rather than three tables. It is written by a language
 * model as one piece and revised as one piece, and a shot is never asked for
 * anywhere except inside its script.
 */

export type ShotSize = 'extreme_wide' | 'wide' | 'medium' | 'close' | 'extreme_close';

export type CameraMove =
  | 'static'
  | 'pan'
  | 'tilt'
  | 'dolly_in'
  | 'dolly_out'
  | 'tracking'
  | 'orbit'
  | 'crane'
  | 'handheld';

export type SceneMood =
  'calm' | 'tense' | 'joyful' | 'melancholy' | 'mysterious' | 'epic' | 'romantic' | 'dark';

export const SHOT_SIZES: { value: ShotSize; label: string; words: string }[] = [
  { value: 'extreme_wide', label: 'Extreme wide', words: 'extreme wide establishing shot' },
  { value: 'wide', label: 'Wide', words: 'wide shot' },
  { value: 'medium', label: 'Medium', words: 'medium shot' },
  { value: 'close', label: 'Close-up', words: 'close-up' },
  { value: 'extreme_close', label: 'Extreme close-up', words: 'extreme close-up' },
];

export const CAMERA_MOVES: { value: CameraMove; label: string; words: string }[] = [
  { value: 'static', label: 'Static', words: 'static camera' },
  { value: 'pan', label: 'Pan', words: 'slow pan' },
  { value: 'tilt', label: 'Tilt', words: 'slow tilt' },
  { value: 'dolly_in', label: 'Push in', words: 'slow dolly in' },
  { value: 'dolly_out', label: 'Pull out', words: 'slow dolly out' },
  { value: 'tracking', label: 'Tracking', words: 'tracking shot following the subject' },
  { value: 'orbit', label: 'Orbit', words: 'camera orbiting the subject' },
  { value: 'crane', label: 'Crane', words: 'rising crane shot' },
  { value: 'handheld', label: 'Handheld', words: 'handheld camera' },
];

export const SCENE_MOODS: SceneMood[] = [
  'calm',
  'tense',
  'joyful',
  'melancholy',
  'mysterious',
  'epic',
  'romantic',
  'dark',
];

export interface ScriptCharacter {
  id: string;
  name: string;
  /** What they look like, in the words that go into every prompt they appear in. */
  look: string;
}

export interface ScriptShot {
  id: string;
  /** What happens, as a line of the script. */
  action: string;
  size: ShotSize;
  move: CameraMove;
  /** Seconds. */
  duration: number;
  /** How much is at stake, 1–5: the story's arc, drawn as a curve. */
  intensity: number;
  /** Spoken or shown text, kept apart so it reads as a script does. */
  dialogue: string;
  /**
   * What the video model is asked for. Empty means composed from the rest —
   * see `shotPrompt` — so editing the action changes the render too, until
   * somebody writes their own.
   */
  prompt: string;
  /** The run that rendered it, once one has been queued. */
  generationId: string | null;
}

export interface ScriptScene {
  id: string;
  /** The slugline: `EXT. HARBOUR – DAWN`. */
  heading: string;
  /** What the scene is for, in a sentence or two. */
  summary: string;
  mood: SceneMood;
  shots: ScriptShot[];
}

export interface Script {
  id: string;
  title: string;
  /** The film in one sentence. */
  logline: string;
  /** What it was written from: the idea as it was given. */
  idea: string;
  /** The look every shot shares: medium, light, palette, lens. */
  style: string;
  /** Said to the video model as what to avoid, for every shot. */
  negative: string;
  characters: ScriptCharacter[];
  scenes: ScriptScene[];
  /** The video workflow every shot is rendered with. */
  workflowId: string | null;
  /** The joined film, once the shots have been put together. */
  finalGenerationId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ScriptSummary {
  id: string;
  title: string;
  logline: string;
  scenes: number;
  shots: number;
  /** Seconds. */
  runtime: number;
  updatedAt: number;
}

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */

export interface WriteScriptRequest {
  /**
   * `draft` writes the whole thing from the idea; `revise` rewrites what is
   * there according to `instruction`; `prompts` leaves the story alone and
   * writes a video prompt for every shot.
   */
  mode: 'draft' | 'revise' | 'prompts';
  /** The idea for a draft, the change wanted for a revision. */
  instruction?: string;
  /** Roughly how long the film should run, in seconds. */
  targetSeconds?: number;
}

export interface RenderScriptRequest {
  /** Only these shots. Absent renders every shot that has no finished clip. */
  shotIds?: string[];
  /** Render these even if they already have a clip. */
  again?: boolean;
}

export interface RenderScriptResult {
  script: Script;
  queued: number;
  error?: string;
}

export interface AssembleScriptResult {
  script: Script;
  error?: string;
}

/* ------------------------------------------------------------------ */
/* Reading a script                                                    */
/* ------------------------------------------------------------------ */

export const DEFAULT_SHOT_SECONDS = 5;
export const MIN_SHOT_SECONDS = 1;
export const MAX_SHOT_SECONDS = 20;

export function scriptShots(script: Pick<Script, 'scenes'>): ScriptShot[] {
  return script.scenes.flatMap((scene) => scene.shots);
}

export function scriptRuntime(script: Pick<Script, 'scenes'>): number {
  return scriptShots(script).reduce((sum, shot) => sum + shot.duration, 0);
}

export function summarizeScript(script: Script): ScriptSummary {
  return {
    id: script.id,
    title: script.title,
    logline: script.logline,
    scenes: script.scenes.length,
    shots: scriptShots(script).length,
    runtime: scriptRuntime(script),
    updatedAt: script.updatedAt,
  };
}

/** `1:05`, the way a running time is written. */
export function formatRuntime(seconds: number): string {
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * Where each shot starts and ends on the film's clock.
 *
 * What the timeline and the arc are both drawn from, so the two can never
 * disagree about where a shot is.
 */
export function shotTimes(
  script: Pick<Script, 'scenes'>,
): { shot: ScriptShot; scene: ScriptScene; sceneIndex: number; start: number; end: number }[] {
  const out: {
    shot: ScriptShot;
    scene: ScriptScene;
    sceneIndex: number;
    start: number;
    end: number;
  }[] = [];
  let clock = 0;
  script.scenes.forEach((scene, sceneIndex) => {
    for (const shot of scene.shots) {
      out.push({ shot, scene, sceneIndex, start: clock, end: clock + shot.duration });
      clock += shot.duration;
    }
  });
  return out;
}

/**
 * The prompt a shot is rendered with.
 *
 * Its own, when somebody wrote one. Otherwise put together from what the
 * script already says, in the order a video model reads best: what is in
 * frame and what it does, then the camera, then where, then the look. Every
 * character named in the action is described in full, every time, because a
 * video model has no memory of the shot before and "Mara" means nothing to it.
 */
export function shotPrompt(
  script: Pick<Script, 'style' | 'characters'>,
  scene: Pick<ScriptScene, 'heading' | 'mood'>,
  shot: ScriptShot,
): string {
  if (shot.prompt.trim()) return withLooks(shot.prompt.trim(), script.characters);
  const size = SHOT_SIZES.find((entry) => entry.value === shot.size)?.words ?? 'medium shot';
  const move = CAMERA_MOVES.find((entry) => entry.value === shot.move)?.words ?? '';
  const setting = sluglineWords(scene.heading);
  const parts = [
    `${capitalise(size)}: ${withLooks(shot.action.trim(), script.characters)}`,
    move,
    setting,
    `${scene.mood} mood`,
    script.style.trim(),
  ];
  return parts
    .filter((part) => part && part.trim())
    .join(', ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Each character named in the text, followed by what they look like — once. */
function withLooks(text: string, characters: ScriptCharacter[]): string {
  let result = text;
  for (const character of characters) {
    const name = character.name.trim();
    const look = character.look.trim();
    if (!name || !look) continue;
    const pattern = new RegExp(`\\b${escapeRegExp(name)}\\b(?!\\s*\\()`, 'i');
    // Already described in the text — a prompt written by hand, say.
    if (result.toLowerCase().includes(look.toLowerCase())) continue;
    result = result.replace(pattern, (match) => `${match} (${look})`);
  }
  return result;
}

/** `EXT. HARBOUR – DAWN` reads to a model as "harbour, exterior, dawn". */
function sluglineWords(heading: string): string {
  const match = /^\s*(INT|EXT|INT\.?\/EXT|I\/E)\.?\s*(.*)$/i.exec(heading);
  if (!match) return heading.trim().toLowerCase();
  const where = (match[2] ?? '').split(/\s+[-–—]\s+/);
  const place = where[0]?.trim().toLowerCase() ?? '';
  const time = where.slice(1).join(' ').trim().toLowerCase();
  const inside = /^int/i.test(match[1] ?? '') && !/ext/i.test(match[1] ?? '');
  return [place, inside ? 'interior' : 'exterior', time].filter(Boolean).join(', ');
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ------------------------------------------------------------------ */
/* Frames                                                              */
/* ------------------------------------------------------------------ */

/**
 * How many frames a shot of `seconds` is, for a length field like this one.
 *
 * Video models are fussy about frame counts: LTX wants 8n+1, Wan 4n+1. The
 * field's own default is the best evidence of which — a workflow saved with
 * 97 frames is an 8n+1 model, one saved with 81 a 4n+1 — so the count keeps
 * the default's remainder on the coarsest grid it fits, then stays within the
 * field's limits.
 */
export function shotFrames(
  seconds: number,
  fps: number,
  field: { defaultValue?: unknown; min?: number; max?: number; step?: number },
): number {
  const raw = Math.max(1, Math.round(seconds * (fps > 0 ? fps : 24)));
  const fallback = typeof field.defaultValue === 'number' ? field.defaultValue : null;
  let frames = raw;
  if (fallback !== null && fallback > 1) {
    for (const grid of [8, 4]) {
      if (fallback % grid === 1) {
        frames = Math.max(1, Math.round((raw - 1) / grid)) * grid + 1;
        break;
      }
    }
  } else if (field.step && field.step > 1) {
    frames = Math.max(1, Math.round(raw / field.step)) * field.step;
  }
  if (typeof field.min === 'number') frames = Math.max(field.min, frames);
  if (typeof field.max === 'number') frames = Math.min(field.max, frames);
  return frames;
}

/* ------------------------------------------------------------------ */
/* What the model writes                                               */
/* ------------------------------------------------------------------ */

/**
 * A model's draft, made into a script.
 *
 * Read generously and stored strictly. A language model asked for JSON gives
 * JSON-ish: a fence around it, a camera move called "push in", a duration of
 * "4s", a mood nobody listed. Each of those is something the writer clearly
 * meant, so each is mapped rather than refused — and the result always has the
 * exact shape the rest of the app relies on.
 *
 * `previous` keeps ids, renders and hand-written prompts: a revision that
 * leaves the third shot alone leaves its clip attached to it.
 */
export function normalizeDraft(
  raw: unknown,
  previous: Script,
  makeId: () => string,
  options: { keepPrompts?: boolean } = {},
): Script {
  const data = asRecord(raw);
  const oldScenes = previous.scenes;

  const characters: ScriptCharacter[] = asArray(data.characters)
    .map((entry, index) => {
      const record = asRecord(entry);
      const name = text(record.name);
      const old =
        previous.characters.find((c) => c.name.toLowerCase() === name.toLowerCase()) ??
        previous.characters[index];
      return { id: old?.id ?? makeId(), name, look: text(record.look ?? record.description) };
    })
    .filter((character) => character.name);

  const scenes: ScriptScene[] = asArray(data.scenes)
    .map((entry, sceneIndex) => {
      const record = asRecord(entry);
      const oldScene = oldScenes[sceneIndex];
      const shots = asArray(record.shots)
        .map((shotEntry, shotIndex) => {
          const shot = asRecord(shotEntry);
          const oldShot = oldScene?.shots[shotIndex];
          const action = text(shot.action ?? shot.description);
          const prompt = text(shot.prompt);
          const unchanged = oldShot && oldShot.action === action;
          return {
            id: oldShot?.id ?? makeId(),
            action,
            size: pickSize(shot.size ?? shot.camera ?? shot.framing),
            move: pickMove(shot.move ?? shot.movement ?? shot.camera_move),
            duration: clampSeconds(shot.duration ?? shot.seconds),
            intensity: clampIntensity(shot.intensity),
            dialogue: text(shot.dialogue),
            prompt: prompt || (options.keepPrompts && oldShot ? oldShot.prompt : ''),
            // A shot that still says the same thing keeps the clip made of it.
            generationId: unchanged ? oldShot.generationId : null,
          } satisfies ScriptShot;
        })
        .filter((shot) => shot.action || shot.prompt);
      return {
        id: oldScene?.id ?? makeId(),
        heading: text(record.heading ?? record.slugline ?? record.location),
        summary: text(record.summary),
        mood: pickMood(record.mood),
        shots,
      } satisfies ScriptScene;
    })
    .filter((scene) => scene.shots.length > 0 || scene.heading);

  return {
    ...previous,
    title: text(data.title) || previous.title,
    logline: text(data.logline) || previous.logline,
    style: text(data.style) || previous.style,
    negative: text(data.negative) || previous.negative,
    characters: characters.length > 0 ? characters : previous.characters,
    scenes: scenes.length > 0 ? scenes : previous.scenes,
    // A film whose shots changed is not the film that was joined.
    finalGenerationId: scenes.length > 0 ? null : previous.finalGenerationId,
  };
}

/**
 * The JSON out of a model's answer, whatever it was wrapped in.
 *
 * Fenced, prefaced with "Here is your script:", or followed by a note — the
 * outermost object is what was meant.
 */
export function extractJson(answer: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(answer);
  const body = fenced?.[1] ?? answer;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The model did not answer with a script.');
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    // The commonest damage: a trailing comma before a closing bracket.
    return JSON.parse(body.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1'));
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  return '';
}

function words(value: unknown): string {
  return text(value).toLowerCase().replace(/[_-]+/g, ' ');
}

function pickSize(value: unknown): ShotSize {
  const said = words(value);
  if (/extreme\s*(wide|long)|establishing/.test(said)) return 'extreme_wide';
  if (/extreme\s*close|macro|ecu/.test(said)) return 'extreme_close';
  if (/close|cu\b/.test(said)) return 'close';
  if (/wide|long|full/.test(said)) return 'wide';
  return 'medium';
}

function pickMove(value: unknown): CameraMove {
  const said = words(value);
  if (/push|dolly in|zoom in/.test(said)) return 'dolly_in';
  if (/pull|dolly out|zoom out/.test(said)) return 'dolly_out';
  if (/track|follow/.test(said)) return 'tracking';
  if (/orbit|arc|circl/.test(said)) return 'orbit';
  if (/crane|rise|rising|boom|aerial|drone/.test(said)) return 'crane';
  if (/hand ?held|shaky/.test(said)) return 'handheld';
  if (/tilt/.test(said)) return 'tilt';
  if (/pan/.test(said)) return 'pan';
  return 'static';
}

function pickMood(value: unknown): SceneMood {
  const said = words(value);
  const direct = SCENE_MOODS.find((mood) => said.includes(mood));
  if (direct) return direct;
  if (/peace|quiet|serene|gentle/.test(said)) return 'calm';
  if (/suspen|anxi|fear|urgent/.test(said)) return 'tense';
  if (/happy|bright|playful|warm/.test(said)) return 'joyful';
  if (/sad|lonely|wistful|grief/.test(said)) return 'melancholy';
  if (/eerie|strange|myster|dream/.test(said)) return 'mysterious';
  if (/grand|heroic|vast|triumph/.test(said)) return 'epic';
  if (/love|tender|intimate/.test(said)) return 'romantic';
  if (/grim|bleak|horror|menac/.test(said)) return 'dark';
  return 'calm';
}

function clampSeconds(value: unknown): number {
  const number = typeof value === 'number' ? value : Number.parseFloat(text(value));
  if (!Number.isFinite(number)) return DEFAULT_SHOT_SECONDS;
  return Math.min(MAX_SHOT_SECONDS, Math.max(MIN_SHOT_SECONDS, Math.round(number * 2) / 2));
}

function clampIntensity(value: unknown): number {
  const number = typeof value === 'number' ? value : Number.parseFloat(text(value));
  if (!Number.isFinite(number)) return 3;
  return Math.min(5, Math.max(1, Math.round(number)));
}

/* ------------------------------------------------------------------ */
/* Putting the clips together                                          */
/* ------------------------------------------------------------------ */

/**
 * A ComfyUI graph that joins clips into one film, from what is installed.
 *
 * ComfyUI's own `ConcatenateVideo` first: it joins encoded clips without
 * decoding them when it can, so nothing is lost and nothing is slow. Its inputs
 * grow as they are connected, and the names they grow under are read from the
 * node's own definition rather than assumed, because they are the kind of
 * detail that changes between releases.
 *
 * VideoHelperSuite second, for an installation too old for the core nodes:
 * every clip loaded as frames, batched end to end, and encoded once.
 *
 * `clips` are names in ComfyUI's input folder, in the order they play.
 */
export function buildJoinGraph(
  clips: string[],
  objectInfo: ObjectInfo,
  options: { prefix?: string; frameRate?: number } = {},
): { graph: ApiWorkflow } | { error: string } {
  if (clips.length === 0) return { error: 'There are no clips to join yet.' };
  const prefix = options.prefix ?? 'Latent/script';
  const has = (name: string) => name in objectInfo;

  if (has('LoadVideo') && has('ConcatenateVideo') && has('SaveVideo')) {
    const graph: ApiWorkflow = {};
    const keys = concatKeys(objectInfo, clips.length);
    const inputs: Record<string, unknown> = { codec: 'auto' };
    clips.forEach((clip, index) => {
      const id = String(index + 1);
      graph[id] = {
        class_type: 'LoadVideo',
        inputs: { file: clip },
        _meta: { title: `Shot ${index + 1}` },
      };
      inputs[keys[index]!] = [id, 0];
    });
    const join = String(clips.length + 1);
    graph[join] = {
      class_type: 'ConcatenateVideo',
      inputs: inputs as ApiWorkflow[string]['inputs'],
      _meta: { title: 'Join the shots' },
    };
    graph[String(clips.length + 2)] = {
      class_type: 'SaveVideo',
      inputs: {
        video: [join, 0],
        filename_prefix: prefix,
        format: 'auto',
        'format.codec': 'auto',
      },
      _meta: { title: 'The film' },
    };
    return { graph };
  }

  if (
    has('VHS_LoadVideo') &&
    has('VHS_VideoCombine') &&
    (clips.length === 1 || has('ImageBatch'))
  ) {
    const graph: ApiWorkflow = {};
    let last: [string, number] | null = null;
    let next = 1;
    for (const [index, clip] of clips.entries()) {
      const load = String(next++);
      graph[load] = {
        class_type: 'VHS_LoadVideo',
        inputs: {
          video: clip,
          force_rate: 0,
          custom_width: 0,
          custom_height: 0,
          frame_load_cap: 0,
          skip_first_frames: 0,
          select_every_nth: 1,
        },
        _meta: { title: `Shot ${index + 1}` },
      };
      if (last === null) {
        last = [load, 0];
      } else {
        const batch = String(next++);
        graph[batch] = { class_type: 'ImageBatch', inputs: { image1: last, image2: [load, 0] } };
        last = [batch, 0];
      }
    }
    graph[String(next)] = {
      class_type: 'VHS_VideoCombine',
      inputs: {
        images: last!,
        frame_rate: options.frameRate ?? 24,
        loop_count: 0,
        filename_prefix: prefix,
        format: 'video/h264-mp4',
        pingpong: false,
        save_output: true,
      },
      _meta: { title: 'The film' },
    };
    return { graph };
  }

  return {
    error:
      'Joining needs ComfyUI’s own video nodes (LoadVideo, ConcatenateVideo, SaveVideo — any recent ComfyUI) or VideoHelperSuite. Neither is installed on the ComfyUI this is connected to.',
  };
}

/**
 * The input names `ConcatenateVideo` takes its clips under.
 *
 * A growing input is declared as one entry — `videos` — with a template, and
 * the slots it grows are named from the template's prefix, counted from zero,
 * under the group's name: `videos.video0`, `videos.video1`. A definition that
 * lists its slots outright is read as it is.
 */
export function concatKeys(objectInfo: ObjectInfo, count: number): string[] {
  const node = objectInfo.ConcatenateVideo;
  const required = (node?.input?.required ?? {}) as Record<string, unknown>;
  const optional = (node?.input?.optional ?? {}) as Record<string, unknown>;
  const all = { ...required, ...optional };

  const listed = Object.keys(all).filter((key) => /^video_?\d+$/.test(key));
  if (listed.length > 0) {
    const sorted = listed.sort(
      (a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')),
    );
    const zeroBased = sorted[0]?.endsWith('0') && !sorted[0]?.endsWith('10');
    const separator = sorted[0]?.includes('_') ? '_' : '';
    return Array.from({ length: count }, (_, i) => `video${separator}${zeroBased ? i : i + 1}`);
  }

  const group = Object.keys(all).find((key) => key === 'videos') ?? 'videos';
  const spec = all[group];
  const options = Array.isArray(spec)
    ? (spec[1] as Record<string, unknown> | undefined)
    : undefined;
  const template = (options?.template ?? {}) as Record<string, unknown>;
  const prefix = typeof template.prefix === 'string' ? template.prefix : 'video';
  const names = Array.isArray(template.names) ? (template.names as string[]) : null;
  return Array.from({ length: count }, (_, i) => `${group}.${names?.[i] ?? `${prefix}${i}`}`);
}
