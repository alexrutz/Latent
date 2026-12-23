import { describe, expect, it } from 'vitest';
import { objectInfoFixture } from './fixtures/objectInfo.js';
import { referencePromptWriter } from './fixtures/workflows.js';
import { LLAMA_SERVER_NODE_CLASSES } from './modelServer.js';
import { browseKindOf, buildParamSchema } from './paramSchema.js';
import type { ApiWorkflow } from './comfyTypes.js';
import {
  fitReferenceSlots,
  hiddenReferenceSlots,
  referenceSlotOf,
  withFinishedText,
} from './referenceSlots.js';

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

describe('the finished text of a Prompt Writer', () => {
  it('has a field in a form from before it existed, shown once there is a text', () => {
    const graph = {
      '5': { class_type: 'ReferencePromptWriter', inputs: { prompt: 'a fox' } },
    };
    const before = buildParamSchema(graph, objectInfoFixture);
    expect(before.fields.map((field) => field.id)).not.toContain('5.finished_text');
    const schema = withFinishedText(before, graph);
    expect(withFinishedText(schema, graph)).toEqual(schema);
    expect(schema.fields.find((field) => field.id === '5.finished_text')).toMatchObject({
      control: 'textarea',
      group: 'main',
    });
    expect(hiddenReferenceSlots(schema, {})).toContain('5.finished_text');
    expect(hiddenReferenceSlots(schema, { '5.finished_text': 'A fox.' })).not.toContain(
      '5.finished_text',
    );
    const other = buildParamSchema({}, objectInfoFixture);
    expect(withFinishedText(other, {})).toBe(other);
  });
});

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

  it('grows the slots chosen in App Mode as well, switches and all', () => {
    const chosen = Array.from({ length: 9 }, (_, i) => [
      `picture_${i + 1}`,
      `use_picture_${i + 1}`,
    ]);
    const graph = picker({ picture_1: 'input/a.png' });
    graph['1']!._meta = { pinned: Object.fromEntries(chosen.flat().map((name, at) => [name, at])) };
    const main = fitReferenceSlots(buildParamSchema(graph, objectInfoFixture), {}).fields.filter(
      (field) => !field.hidden && field.group === 'main',
    );
    expect(main.map((field) => field.inputName)).toEqual([
      'picture_1',
      'use_picture_1',
      'picture_2',
      'use_picture_2',
    ]);
  });

  it('leaves every other node alone', () => {
    const schema = buildParamSchema(
      { '1': { class_type: 'LoadImageFromFolder', inputs: { image: '' } } } as ApiWorkflow,
      objectInfoFixture,
    );
    expect(fitReferenceSlots(schema, {})).toBe(schema);
  });
});

describe('the prompt writer, which has the same slots', () => {
  const schema = buildParamSchema(referencePromptWriter, objectInfoFixture);
  const byName = (name: string) => schema.fields.find((field) => field.id === `1.${name}`);

  it('is a known node whose idea is the prompt of the form', () => {
    expect(schema.missingNodeTypes).toEqual([]);
    expect(byName('prompt')?.role).toBe('prompt');
    expect(byName('prompt')?.defaultValue).toBe('a fox crosses the valley');
  });

  it('grows its slots, and browses each for its own kind of file', () => {
    expect(shownSlots(referencePromptWriter).sort()).toEqual(
      ['audio_1', 'picture_1', 'use_audio_1', 'use_picture_1', 'use_video_1', 'video_1'].sort(),
    );
    expect(browseKindOf(byName('video_1')!)).toBe('video');
    expect(browseKindOf(byName('audio_1')!)).toBe('audio');
  });

  it('has a dial for the duration, one for the segments, and the size', () => {
    expect(byName('duration')).toMatchObject({ control: 'float', min: 1, max: 240 });
    expect(byName('segments')).toMatchObject({ control: 'int', min: 1, max: 16 });
    expect(byName('aspect_ratio')?.control).toBe('combo');
    expect(byName('megapixels')?.control).toBe('float');
  });

  it('keeps the dials on the form, and what only the LLM is shown under Advanced', () => {
    for (const name of ['duration', 'segments', 'aspect_ratio', 'megapixels']) {
      expect(byName(name)?.group, name).toBe('main');
    }
    expect(byName('clip_frames')?.group).toBe('advanced');
  });

  it('is pointed at the model server Latent is set to', () => {
    expect(LLAMA_SERVER_NODE_CLASSES).toContain('ReferencePromptWriter');
  });

  it("keeps the LLM's own seed out of the image seeds", () => {
    expect(schema.fields.filter((field) => field.role === 'seed').map((f) => f.id)).toEqual([
      '3.seed',
    ]);
  });
});
