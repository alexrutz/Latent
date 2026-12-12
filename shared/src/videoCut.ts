import type { ApiWorkflow, ComfyImageRef, ObjectInfo } from './comfyTypes.js';
import { concatKeys } from './script.js';

/**
 * Cutting a video into parts, and putting the kept ones back together.
 *
 * The editing happens in the browser, which already decodes the clip to play
 * it: cuts are times, and between them are parts, each kept or dropped. The
 * export is a ComfyUI run, because ComfyUI is where the video and the tools to
 * encode it are: Load Video, then one Video Slice per kept part, then either
 * one Concatenate Video into one file, or a Save Video for each part.
 */

/** One stretch of the clip between two cuts (or a cut and an end). */
export interface CutPart {
  /** Seconds from the start of the clip. */
  start: number;
  end: number;
  /** Whether it goes into the export. */
  keep: boolean;
}

/** One file of the kept parts in order, or each kept part on its own. */
export type CutMode = 'join' | 'separate';

/**
 * What the cut screen sends: the clip, and the parts to keep.
 *
 * The clip is either a gallery file (`source`) or a file picked in the folder
 * browser (`reference`, as `root/relative/path.mp4`), which can be in any
 * folder comfyllama lets the browser read, not only ComfyUI's own three.
 */
export interface CutRequest {
  source?: ComfyImageRef;
  reference?: string;
  /** The kept parts, in the order they play. */
  parts: { start: number; end: number }[];
  mode: CutMode;
  /** What the export is called; the clip's own name when absent. */
  name?: string;
  /**
   * Where in ComfyUI's output folder the export is saved, as a relative path
   * (`Latent/cut`, `holiday/edits`). Absent is `DEFAULT_CUT_FOLDER`; empty is
   * the output folder itself. See `cleanCutFolder` for what is accepted.
   */
  folder?: string;
  /**
   * The size to scale to, as a player shows the picture; absent keeps the
   * clip's own. Worked out here (see `scaledSize`) rather than on ComfyUI's
   * side, so the size shown before the export is the size that comes out.
   */
  size?: CutSize;
}

/** A picture size in pixels. */
export interface CutSize {
  width: number;
  height: number;
}

export interface CutResult {
  /** The run that makes the export: it lands in the gallery like any other. */
  generationId?: string;
  error?: string;
}

/** Where a cut is saved when nobody chose: inside ComfyUI's output folder. */
export const DEFAULT_CUT_FOLDER = 'Latent/cut';

/** Characters no folder name may hold on Windows, where ComfyUI often runs. */
const FORBIDDEN_IN_NAME = /[<>:"|?*]/;

/**
 * A folder to save a cut in, made safe, or `null` when it cannot be one.
 *
 * Relative to ComfyUI's output folder — ComfyUI's Save Video refuses to write
 * anywhere else, and this refuses first, with a sentence rather than a failed
 * run. A backslash is read as `/` (a path typed on Windows), surrounding
 * slashes and spaces are dropped, and `''` is the output folder itself.
 * Refused: `..` and `.`, a drive or an absolute path, characters Windows does
 * not allow in a name, a name ending in a dot or space, control characters,
 * more than eight levels, or a name over 80 characters.
 */
export function cleanCutFolder(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if ([...value].some((char) => char.charCodeAt(0) < 0x20)) return null;
  const trimmed = value.trim().replace(/\\/g, '/');
  if (/^[a-zA-Z]:/.test(trimmed)) return null;
  const segments = trimmed.split('/').filter((segment) => segment.trim() !== '');
  if (segments.length > 8) return null;
  for (const segment of segments) {
    if (segment === '.' || segment === '..') return null;
    if (segment.length > 80 || FORBIDDEN_IN_NAME.test(segment)) return null;
    if (/[. ]$/.test(segment) || /^ /.test(segment)) return null;
  }
  return segments.join('/');
}

/** The Save Video prefix for a cut: the folder, then the file's own name. */
export function cutPrefix(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}

/**
 * The shortest part a cut can leave, in seconds.
 *
 * Two cuts closer than this are one cut made twice by a shaky thumb, and a
 * part shorter than a frame or two cannot be encoded into anything.
 */
export const MIN_PART = 0.1;

/** The most parts one export may join: ConcatenateVideo grows to 100 inputs. */
export const MAX_PARTS = 100;

/** The whole clip, uncut and kept. */
export function wholeClip(duration: number): CutPart[] {
  return [{ start: 0, end: Math.max(0, duration), keep: true }];
}

/** The times of the cuts: where one part ends and the next begins. */
export function cutTimes(parts: CutPart[]): number[] {
  return parts.slice(1).map((part) => part.start);
}

/**
 * A cut at `at`, splitting the part it falls in.
 *
 * Both halves keep what the part had: cutting a dropped part leaves two
 * dropped parts. A cut too close to an end or to another cut is not made,
 * and the parts come back unchanged.
 */
export function splitAt(parts: CutPart[], at: number): CutPart[] {
  const index = parts.findIndex((part) => at > part.start && at < part.end);
  if (index < 0) return parts;
  const part = parts[index]!;
  if (at - part.start < MIN_PART || part.end - at < MIN_PART) return parts;
  return [
    ...parts.slice(0, index),
    { ...part, end: at },
    { ...part, start: at },
    ...parts.slice(index + 1),
  ];
}

/**
 * The cut between part `index` and the one after it, taken away.
 *
 * The two parts become one, kept if either was: removing a cut should never
 * quietly drop footage somebody had chosen to keep.
 */
export function removeCut(parts: CutPart[], index: number): CutPart[] {
  const left = parts[index];
  const right = parts[index + 1];
  if (!left || !right) return parts;
  return [
    ...parts.slice(0, index),
    { start: left.start, end: right.end, keep: left.keep || right.keep },
    ...parts.slice(index + 2),
  ];
}

/**
 * The cut between part `index` and the next, moved to `to`.
 *
 * Held at least `MIN_PART` from the cuts on either side, so a cut dragged
 * past its neighbour stops at it instead of swapping places with it.
 */
export function moveCut(parts: CutPart[], index: number, to: number): CutPart[] {
  const left = parts[index];
  const right = parts[index + 1];
  if (!left || !right) return parts;
  const at = Math.min(Math.max(to, left.start + MIN_PART), right.end - MIN_PART);
  if (!Number.isFinite(at) || at <= left.start || at >= right.end) return parts;
  const next = parts.slice();
  next[index] = { ...left, end: at };
  next[index + 1] = { ...right, start: at };
  return next;
}

/** Part `index` kept or dropped. */
export function setKeep(parts: CutPart[], index: number, keep: boolean): CutPart[] {
  if (!parts[index]) return parts;
  const next = parts.slice();
  next[index] = { ...parts[index]!, keep };
  return next;
}

/** The part a time falls in, for the playhead. */
export function partAt(parts: CutPart[], at: number): number {
  const index = parts.findIndex((part) => at >= part.start && at < part.end);
  return index < 0 ? parts.length - 1 : index;
}

/** The parts that go into the export, in the order they play. */
export function keptParts(parts: CutPart[]): CutPart[] {
  return parts.filter((part) => part.keep && part.end - part.start > 0);
}

/** How long the export will run, in seconds. */
export function keptLength(parts: CutPart[]): number {
  return keptParts(parts).reduce((total, part) => total + (part.end - part.start), 0);
}

/**
 * Parts as the server takes them: in order, inside the clip, not overlapping,
 * none empty, no more than ComfyUI can join. Null when they are not.
 */
export function validParts(value: unknown): { start: number; end: number }[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PARTS) return null;
  const parts: { start: number; end: number }[] = [];
  let last = 0;
  for (const entry of value) {
    const start = Number((entry as { start?: unknown })?.start);
    const end = Number((entry as { end?: unknown })?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    if (start < last - 1e-6 || end - start < MIN_PART / 2) return null;
    parts.push({ start, end });
    last = end;
  }
  return parts;
}

/** The folders ComfyUI's own `/view` serves, by their folder-browser key. */
export const VIEWABLE_ROOTS: readonly string[] = ['output', 'input', 'temp'];

/** A folder-browser reference split into its root and the path under it. */
export function referenceParts(reference: string): { root: string; path: string } | null {
  const text = reference.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const cut = text.indexOf('/');
  if (cut <= 0 || cut === text.length - 1) return null;
  return { root: text.slice(0, cut), path: text.slice(cut + 1) };
}

/**
 * The same file as a `/view` reference, when it is in a folder ComfyUI serves:
 * then it plays and copies exactly like a gallery clip. Null for any other.
 */
export function referenceToImage(reference: string): ComfyImageRef | null {
  const parts = referenceParts(reference);
  if (!parts || !VIEWABLE_ROOTS.includes(parts.root)) return null;
  const cut = parts.path.lastIndexOf('/');
  return {
    filename: cut < 0 ? parts.path : parts.path.slice(cut + 1),
    subfolder: cut < 0 ? '' : parts.path.slice(0, cut),
    type: parts.root as ComfyImageRef['type'],
  };
}

/** The name ComfyUI knows its trim node by: an id with a space in it. */
export const VIDEO_SLICE = 'Video Slice';

/**
 * comfyllama's Scale Video: scales a trimmed part frame by frame.
 *
 * Not ComfyUI's own Get Video Components → Image Scale → Create Video, which
 * holds every frame of the part as a float32 picture — a minute of 1080p is
 * some 36 GB. This one reads only the trimmed stretch, writes a file, and
 * stays at a few frames' worth of memory however long the part is.
 */
export const SCALE_VIDEO = 'ComfyllamaScaleVideo';

/** H.264 quality for a scaled part: a little under the source, a lot smaller. */
export const SCALE_CRF = 20;

/**
 * The sizes on offer, by the short side of the picture — `720` is 1280×720
 * for a landscape clip and 720×1280 for a portrait one, as "720p" is meant.
 */
export const CUT_SHORT_SIDES: readonly number[] = [1080, 720, 540, 480, 360];

/** The nearest even number, never below 2. Halves round up, as on comfyllama's side. */
export function evenPixels(value: number): number {
  return Math.max(2, Math.floor(value / 2 + 0.5) * 2);
}

/** The size a clip comes out at with its short side at `shortSide`. */
export function scaledSize(source: CutSize, shortSide: number): CutSize {
  const short = Math.min(source.width, source.height);
  if (short <= 0) return { width: 0, height: 0 };
  const factor = shortSide / short;
  return {
    width: evenPixels(source.width * factor),
    height: evenPixels(source.height * factor),
  };
}

/** The short sides worth offering for a clip: only ones that make it smaller. */
export function shortSidesFor(source: CutSize): number[] {
  const short = Math.min(source.width, source.height);
  return CUT_SHORT_SIDES.filter((side) => side < short);
}

/** A size from a request, or null when it is not a sensible one. */
export function validSize(value: unknown): CutSize | null {
  const size = value as Partial<CutSize> | null | undefined;
  const width = Number(size?.width);
  const height = Number(size?.height);
  const ok = (n: number) => Number.isInteger(n) && n >= 16 && n <= 8192 && n % 2 === 0;
  return ok(width) && ok(height) ? { width, height } : null;
}

/**
 * Roughly how big the export will be, in bytes.
 *
 * The kept share of the clip's bytes, and when it is scaled, that times the
 * share of pixels to the power 0.75: an encoder spends less per pixel on a
 * bigger picture, so halving the pixels does not halve the file. A rule of
 * thumb, shown as one: the real size is read off the file once it exists.
 */
export function estimateCutBytes(input: {
  sourceBytes: number;
  sourceSeconds: number;
  keptSeconds: number;
  source: CutSize;
  target?: CutSize | null;
}): number {
  const { sourceBytes, sourceSeconds, keptSeconds, source, target } = input;
  if (sourceBytes <= 0 || sourceSeconds <= 0) return 0;
  const share = Math.min(1, Math.max(0, keptSeconds / sourceSeconds));
  const sourcePixels = source.width * source.height;
  const pixels = target && sourcePixels > 0 ? (target.width * target.height) / sourcePixels : 1;
  return Math.round(sourceBytes * share * Math.pow(pixels, 0.75));
}

/** `24.1 MB`: bytes as a person reads them. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '–';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** How much smaller (negative) or bigger the after is, as `−62 %`. */
export function sizeChange(before: number, after: number): string {
  if (before <= 0 || after < 0) return '';
  const percent = Math.round(((after - before) / before) * 100);
  return `${percent > 0 ? '+' : percent < 0 ? '−' : '±'}${Math.abs(percent)} %`;
}

/**
 * The ComfyUI graph that exports the kept parts.
 *
 * `clip` is the file's name in ComfyUI's input folder. Each part is a Video
 * Slice: a start and a duration in seconds, trimmed with the sound. Joined,
 * the slices go through Concatenate Video, which copies the encoded video
 * where it can instead of decoding it. Separate, each slice is saved on its
 * own, numbered in play order.
 */
export function buildCutGraph(
  clip: string,
  parts: { start: number; end: number }[],
  objectInfo: ObjectInfo,
  options: { mode?: CutMode; prefix?: string; size?: CutSize | null } = {},
): { graph: ApiWorkflow } | { error: string } {
  if (parts.length === 0) return { error: 'Keep at least one part to export.' };
  if (parts.length > MAX_PARTS) {
    return { error: `ComfyUI joins at most ${MAX_PARTS} parts at a time.` };
  }
  const mode = options.mode ?? 'join';
  const prefix = options.prefix ?? 'Latent/cut';
  const has = (name: string) => name in objectInfo;
  const missing = ['LoadVideo', VIDEO_SLICE, 'SaveVideo'].filter((name) => !has(name));
  if (mode === 'join' && parts.length > 1 && !has('ConcatenateVideo')) {
    missing.push('ConcatenateVideo');
  }
  if (missing.length > 0) {
    return {
      error: `Cutting needs ComfyUI’s own video nodes (${missing.join(', ')}). Update ComfyUI: any recent version has them.`,
    };
  }
  const size = options.size ?? null;
  if (size && !has(SCALE_VIDEO)) {
    return {
      error:
        'Scaling needs comfyllama’s Scale Video node. Update comfyllama on the ComfyUI machine and restart ComfyUI.',
    };
  }

  const graph: ApiWorkflow = {};
  graph['1'] = { class_type: 'LoadVideo', inputs: { file: clip }, _meta: { title: 'The clip' } };

  const slices = parts.map((part, index) => {
    const id = String(index + 2);
    graph[id] = {
      class_type: VIDEO_SLICE,
      inputs: {
        video: ['1', 0],
        start_time: round(part.start),
        duration: round(part.end - part.start),
        strict_duration: false,
      },
      _meta: { title: `Part ${index + 1}` },
    };
    return id;
  });

  let next = parts.length + 2;
  /*
   * Each part scaled on its own, straight after its trim: the scaler reads
   * only the trimmed stretch, and the parts come out as files Concatenate
   * Video can join without encoding them again.
   */
  const outputs = size
    ? slices.map((id, index) => {
        const scaled = String(next++);
        graph[scaled] = {
          class_type: SCALE_VIDEO,
          inputs: { video: [id, 0], width: size.width, height: size.height, crf: SCALE_CRF },
          _meta: { title: `Part ${index + 1}, scaled` },
        };
        return scaled;
      })
    : slices;
  const save = (video: [string, number], filenamePrefix: string, title: string) => {
    graph[String(next++)] = {
      class_type: 'SaveVideo',
      inputs: { video, filename_prefix: filenamePrefix, format: 'auto', 'format.codec': 'auto' },
      _meta: { title },
    };
  };

  if (mode === 'separate') {
    outputs.forEach((id, index) =>
      save([id, 0], `${prefix}-part${String(index + 1).padStart(2, '0')}`, `Part ${index + 1}`),
    );
  } else if (outputs.length === 1) {
    save([outputs[0]!, 0], prefix, 'The cut');
  } else {
    const keys = concatKeys(objectInfo, outputs.length);
    const inputs: Record<string, unknown> = { codec: 'auto' };
    outputs.forEach((id, index) => {
      inputs[keys[index]!] = [id, 0];
    });
    const join = String(next++);
    graph[join] = {
      class_type: 'ConcatenateVideo',
      inputs: inputs as ApiWorkflow[string]['inputs'],
      _meta: { title: 'Join the parts' },
    };
    save([join, 0], prefix, 'The cut');
  }
  return { graph };
}

/** Milliseconds are as fine as a cut is ever placed. */
function round(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

/** `1:05.2`: minutes, seconds and a tenth, the way a cut is read. */
export function formatCutTime(seconds: number): string {
  // Counted in tenths first, so 59.96 reads 1:00.0 and not 0:60.0.
  const tenths = Math.round(Math.max(0, seconds) * 10);
  const minutes = Math.floor(tenths / 600);
  const rest = (tenths % 600) / 10;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}
