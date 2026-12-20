import { describe, expect, it } from 'vitest';
import { objectInfoFixture } from './fixtures/objectInfo.js';
import { buildParamSchema } from './paramSchema.js';
import type { ApiWorkflow } from './comfyTypes.js';
import { fitReferenceSlots, hiddenReferenceSlots, referenceSlotOf } from './referenceSlots.js';

/** A picker as ComfyUI exports it: every slot, nearly all of them empty. */
function picker(paths: Record<string, string> = {}): ApiWorkflow {
  const inputs: Record<string, unknown> = { video_fps: 24, video_seconds: 15 };
  const slots = [
    ...Array.from({ length: 9 }, (_, i) => `picture_${i + 1}`),
    ...Array.from({ length: 3 }, (_, i) => `video_${i + 1}`),
    ...Array.from({ length: 3 }, (_, i) => `audio_${i + 1}`),
  ];
  for (const slot of slots) inputs[slot] = paths[slot] ?? '';
  for (const slot of slots) inputs[`use_${slot}`] = true;
  inputs.first_frame_as_picture = true;
  return {
    '1': { class_type: 'MiniMaxH3ReferencePicker', inputs },
    '2': { class_type: 'SaveImage', inputs: { filename_prefix: 'refs', images: ['1', 0] } },
  } as ApiWorkflow;
}

const shownSlots = (workflow: ApiWorkflow, values = {}) => {
  const schema = fitReferenceSlots(buildParamSchema(workflow, objectInfoFixture), values);
  return schema.fields
    .filter((field) => !field.hidden && field.nodeId === '1')
    .map((field) => field.inputName)
    .filter(
      (name) => referenceSlotOf(name.replace(/^use_/, '')) || name === 'first_frame_as_picture',
    );
};

describe('reference picker slots that grow as they are filled', () => {
  it('shows one empty slot of each kind on a fresh picker', () => {
    expect(shownSlots(picker()).sort()).toEqual(
      ['audio_1', 'picture_1', 'use_audio_1', 'use_picture_1', 'use_video_1', 'video_1'].sort(),
    );
  });

  it('shows what is filled and the next one, keeping gaps', () => {
    const shown = shownSlots(picker({ picture_1: 'input/a.png', picture_3: 'input/c.png' }));
    expect(shown).toEqual(
      expect.arrayContaining(['picture_1', 'picture_2', 'picture_3', 'picture_4']),
    );
    expect(shown).not.toContain('picture_5');
    expect(shown).toContain('use_picture_4');
    expect(shown).not.toContain('use_picture_5');
  });

  it('follows the values being edited, not only the saved ones', () => {
    const workflow = picker();
    expect(shownSlots(workflow, { '1.video_1': 'input/clip.mp4' })).toEqual(
      expect.arrayContaining(['video_1', 'video_2', 'first_frame_as_picture']),
    );
    expect(shownSlots(picker({ video_1: 'input/clip.mp4' }), { '1.video_1': '' })).not.toContain(
      'video_2',
    );
  });

  it('never offers more slots than the node has', () => {
    const full = picker({ audio_1: 'a', audio_2: 'b', audio_3: 'c' });
    expect(shownSlots(full)).toEqual(expect.arrayContaining(['audio_1', 'audio_2', 'audio_3']));
  });

  it('picks the spare from what the form shows', () => {
    const schema = buildParamSchema(picker(), objectInfoFixture);
    const appMode = {
      ...schema,
      fields: schema.fields.map((field) =>
        field.inputName === 'picture_1' ? { ...field, hidden: true } : field,
      ),
    };
    const hidden = hiddenReferenceSlots(appMode, {});
    expect(hidden.has('1.picture_2')).toBe(false);
    expect(hidden.has('1.picture_3')).toBe(true);
  });

  it('leaves every other node alone', () => {
    const schema = buildParamSchema(
      { '1': { class_type: 'LoadImageFromFolder', inputs: { image: '' } } } as ApiWorkflow,
      objectInfoFixture,
    );
    expect(fitReferenceSlots(schema, {})).toBe(schema);
  });
});

describe('the compact reference picker', () => {
  it('has the same browsing slots, growing the same way', () => {
    const workflow = picker();
    workflow['1']!.class_type = 'MiniMaxH3ReferencePickerCompact';
    const schema = buildParamSchema(workflow, objectInfoFixture);
    expect(schema.fields.find((field) => field.id === '1.video_1')?.role).toBe('folder_image');
    const shown = fitReferenceSlots(schema, { '1.picture_1': 'input/a.png' })
      .fields.filter(
        (field) => !field.hidden && /^(picture|video|audio)_\d+$/.test(field.inputName),
      )
      .map((field) => field.inputName)
      .sort();
    expect(shown).toEqual(['audio_1', 'picture_1', 'picture_2', 'video_1']);
  });
});
