import { REFERENCE_PICKER_CLASSES } from './paramSchema.js';
import type { ParamField, ParamSchema, ParamValues } from './paramTypes.js';

/**
 * The reference picker's slots, grown as they are filled.
 *
 * `MiniMaxH3ReferencePicker` has nine pictures, three videos and three audio
 * clips, each with an on/off switch: thirty fields, nearly all of them empty on
 * any one run. The form shows the filled slots of each kind and one empty slot
 * after the last of them, as comfyllama's editor does — choose something for it
 * and the next one appears, clear the last and the spare ones go again.
 *
 * Only what is drawn changes. Every slot is still in the schema and its value
 * still goes to ComfyUI, so nothing about a run depends on what is on screen.
 */
const SLOT = /^(picture|video|audio)_(\d+)$/;

/** `video_2` → its kind and number; anything else → null. */
export function referenceSlotOf(inputName: string): { kind: string; number: number } | null {
  const match = SLOT.exec(inputName);
  return match ? { kind: match[1]!, number: Number(match[2]) } : null;
}

function isFilled(field: ParamField, values: ParamValues): boolean {
  const value = values[field.id] ?? field.defaultValue;
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * The ids of the picker fields to leave off the form right now.
 *
 * Per node and kind: every slot up to the last filled one stays, so an empty
 * slot between two filled ones does not vanish under a reference still in
 * use, and so does the first slot after it. Slots the form already hides —
 * App Mode left them out — are not counted, so the spare is always one the
 * form can show. A hidden slot takes its `use_…` switch with it, and the
 * first-frame switch only shows once there is a video for it to read.
 *
 * What was chosen in App Mode is never hidden, empty or not: choosing it there
 * says it belongs on the form, and that is a clearer answer than any rule here.
 */
export function hiddenReferenceSlots(schema: ParamSchema, values: ParamValues): Set<string> {
  const hidden = new Set<string>();
  const groups = new Map<string, { field: ParamField; number: number }[]>();
  const byId = new Map(schema.fields.map((field) => [field.id, field]));

  for (const field of schema.fields) {
    if (!REFERENCE_PICKER_CLASSES.has(field.classType) || field.hidden) continue;
    const slot = referenceSlotOf(field.inputName);
    if (!slot) continue;
    const key = `${field.nodeId}\u0000${slot.kind}`;
    groups.set(key, [...(groups.get(key) ?? []), { field, number: slot.number }]);
  }

  const videoFilled = new Set<string>();
  for (const slots of groups.values()) {
    slots.sort((a, b) => a.number - b.number);
    const lastFilled = slots.reduce(
      (last, slot, index) => (isFilled(slot.field, values) ? index : last),
      -1,
    );
    if (lastFilled >= 0 && referenceSlotOf(slots[0]!.field.inputName)?.kind === 'video') {
      videoFilled.add(slots[0]!.field.nodeId);
    }
    for (const slot of slots.slice(lastFilled + 2)) {
      if (slot.field.pinned !== undefined) continue;
      hidden.add(slot.field.id);
      const toggle = byId.get(`${slot.field.nodeId}.use_${slot.field.inputName}`);
      if (toggle && toggle.pinned === undefined) hidden.add(toggle.id);
    }
  }

  for (const field of schema.fields) {
    if (
      !REFERENCE_PICKER_CLASSES.has(field.classType) ||
      field.inputName !== 'first_frame_as_picture' ||
      field.pinned !== undefined
    )
      continue;
    // Only where the node's videos are fields at all: a video wired in from
    // another node is not one, and the switch then still has work to do.
    const hasVideoFields = [...groups.keys()].includes(`${field.nodeId}\u0000video`);
    if (hasVideoFields && !videoFilled.has(field.nodeId)) hidden.add(field.id);
  }
  return hidden;
}

/** The schema with those fields marked hidden; untouched when there are none. */
export function fitReferenceSlots(schema: ParamSchema, values: ParamValues): ParamSchema {
  const hidden = hiddenReferenceSlots(schema, values);
  if (hidden.size === 0) return schema;
  return {
    ...schema,
    fields: schema.fields.map((field) =>
      hidden.has(field.id) ? { ...field, hidden: true } : field,
    ),
  };
}
