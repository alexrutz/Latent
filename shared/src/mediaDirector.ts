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

/** How many segments a Director node is set to, kept within 1 to 4. */
function segmentsOf(schema: ParamSchema, values: ParamValues, nodeId: string): number {
  const id = `${nodeId}.segments`;
  const value = Number(values[id] ?? schema.fields.find((field) => field.id === id)?.defaultValue);
  return Number.isFinite(value) ? Math.min(4, Math.max(1, Math.round(value))) : 1;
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
      .filter((field) => field.classType === MEDIA_DIRECTOR_CLASS && field.inputName === 'use_llm')
      .filter((field) => !llmOn(schema, values, field.nodeId))
      .map((field) => field.nodeId),
  );
  const hide = (field: ParamField) =>
    field.classType === MEDIA_DIRECTOR_CLASS &&
    !field.hidden &&
    ((off.has(field.nodeId) && DIRECTOR_LLM_INPUTS.includes(field.inputName)) ||
      unusedSegment(field));
  if (!schema.fields.some(hide)) return schema;
  return {
    ...schema,
    fields: schema.fields.map((field) => (hide(field) ? { ...field, hidden: true } : field)),
  };
}
