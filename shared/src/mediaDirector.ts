import type { ParamField, ParamSchema, ParamValues } from './paramTypes.js';

/**
 * comfyllama's Media Director, as a form.
 *
 * The node writes the prompt with an LLM when `use_llm` is on, and carries that
 * LLM's whole set of settings — the system prompt, the model, how it samples.
 * With the LLM off none of them do anything, so the form leaves them out, as
 * comfyllama's editor does, and brings them back when it is switched on. The
 * values still go to ComfyUI either way.
 */
export const MEDIA_DIRECTOR_CLASS = 'MediaDirector';

/** The Director and its one-output-per-media version, which share its settings. */
const DIRECTOR_CLASSES = new Set([MEDIA_DIRECTOR_CLASS, 'MediaDirectorSplit']);

/** Kept in step with `LLM_INPUTS` in comfyllama's `nodes/director.py`. */
export const DIRECTOR_LLM_INPUTS = [
  'system',
  'base_url',
  'model',
  'thinking',
  'max_tokens',
  'temperature',
  'top_p',
  'llm_seed',
  'video_mode',
  'video_frames',
  'image_max_size',
  'timeout',
  'auth',
  'api_key',
  'username',
  'password',
];

function llmOn(schema: ParamSchema, values: ParamValues, nodeId: string): boolean {
  const id = `${nodeId}.use_llm`;
  const value = values[id] ?? schema.fields.find((field) => field.id === id)?.defaultValue;
  return value !== false && value !== 'false';
}

const MAX_SEGMENTS = 4;

/** Frames snapped up to H3's grid of 17 from 5. Kept in step with director.py. */
export function h3Frames(frames: number): number {
  const whole = Math.max(5, Math.round(frames));
  return whole + ((((5 - (whole % 17)) % 17) + 17) % 17);
}

/** How long a take of `count` segments of `window` frames comes out. */
export function takeFrames(count: number, window: number): number {
  if (count <= 1) return window;
  const w = Math.max(22, window);
  const extra = count - 1;
  const overlap = w === 56 && extra === 3 ? 22 : Math.min(39, w - 17);
  return w + extra * (w - overlap);
}

export interface TakePlan {
  count: number;
  /** Frames per segment. */
  window: number;
  /** Frames in the whole take. */
  total: number;
}

/**
 * The fewest segments, each no longer than the maximum, for a take this long,
 * then the segment length that comes closest. The node's own sums, so the
 * form shows as many segment boxes as the node will make.
 */
export function planTake(duration: number, maxSegmentSeconds: number): TakePlan {
  const target = Math.max(0, duration) * 24;
  const longest = h3Frames(Math.max(1, maxSegmentSeconds) * 24);
  let count = 1;
  while (count < MAX_SEGMENTS && takeFrames(count, longest) + 8 < target) count++;
  let best = { window: 5, off: Infinity };
  for (let window = 5; window <= longest; window += 17) {
    if (count > 1 && window < 22) continue;
    const off = Math.abs(takeFrames(count, window) - target);
    if (off < best.off) best = { window, off };
  }
  return { count, window: best.window, total: takeFrames(count, best.window) };
}

function valueOf(schema: ParamSchema, values: ParamValues, nodeId: string, input: string): number {
  const id = `${nodeId}.${input}`;
  return Number(values[id] ?? schema.fields.find((field) => field.id === id)?.defaultValue);
}

/** Whether the node's 'duration' is set, which makes it decide the count. */
function durationDecides(schema: ParamSchema, values: ParamValues, nodeId: string): boolean {
  const duration = valueOf(schema, values, nodeId, 'duration');
  return Number.isFinite(duration) && duration > 0;
}

/** How many segments a Director node makes, kept within 1 to 4. */
function segmentsOf(schema: ParamSchema, values: ParamValues, nodeId: string): number {
  if (durationDecides(schema, values, nodeId)) {
    const most = valueOf(schema, values, nodeId, 'max_segment_seconds') || 15;
    return planTake(valueOf(schema, values, nodeId, 'duration'), most).count;
  }
  const value = valueOf(schema, values, nodeId, 'segments');
  return Number.isFinite(value) ? Math.min(MAX_SEGMENTS, Math.max(1, Math.round(value))) : 1;
}

const SEGMENT_PROMPT = /^prompt_(\d+)$/;

/**
 * The schema with a switched-off LLM's settings hidden, and the segment
 * prompts past the number of segments; untouched otherwise.
 */
export function fitMediaDirector(schema: ParamSchema, values: ParamValues): ParamSchema {
  const unusedSegment = (field: ParamField) => {
    const match = SEGMENT_PROMPT.exec(field.inputName);
    return match !== null && Number(match[1]) > segmentsOf(schema, values, field.nodeId);
  };
  const off = new Set(
    schema.fields
      .filter((field) => DIRECTOR_CLASSES.has(field.classType) && field.inputName === 'use_llm')
      .filter((field) => !llmOn(schema, values, field.nodeId))
      .map((field) => field.nodeId),
  );
  // 'segments' is set by hand only while no duration decides it, and the
  // longest segment only matters while one does.
  const idle = (field: ParamField) =>
    (field.inputName === 'segments' && durationDecides(schema, values, field.nodeId)) ||
    (field.inputName === 'max_segment_seconds' && !durationDecides(schema, values, field.nodeId));
  const hide = (field: ParamField) =>
    DIRECTOR_CLASSES.has(field.classType) &&
    !field.hidden &&
    ((off.has(field.nodeId) && DIRECTOR_LLM_INPUTS.includes(field.inputName)) ||
      unusedSegment(field) ||
      idle(field));
  if (!schema.fields.some(hide)) return schema;
  return {
    ...schema,
    fields: schema.fields.map((field) => (hide(field) ? { ...field, hidden: true } : field)),
  };
}
