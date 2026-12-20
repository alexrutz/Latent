import type { ParamSchema, ParamValues } from './paramTypes.js';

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

/** The schema with a switched-off LLM's settings hidden; untouched otherwise. */
export function fitMediaDirector(schema: ParamSchema, values: ParamValues): ParamSchema {
  const off = new Set(
    schema.fields
      .filter((field) => field.classType === MEDIA_DIRECTOR_CLASS && field.inputName === 'use_llm')
      .filter((field) => !llmOn(schema, values, field.nodeId))
      .map((field) => field.nodeId),
  );
  if (off.size === 0) return schema;
  return {
    ...schema,
    fields: schema.fields.map((field) =>
      off.has(field.nodeId) &&
      field.classType === MEDIA_DIRECTOR_CLASS &&
      DIRECTOR_LLM_INPUTS.includes(field.inputName) &&
      !field.hidden
        ? { ...field, hidden: true }
        : field,
    ),
  };
}
