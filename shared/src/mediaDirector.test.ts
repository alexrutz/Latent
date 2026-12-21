import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { objectInfoFixture } from './fixtures/objectInfo.js';
import { mediaDirector } from './fixtures/workflows.js';
import { DIRECTOR_LLM_INPUTS, fitMediaDirector, planTake } from './mediaDirector.js';
// The editor's copy, which comfyllama's own tests hold to the node's sums.
import { planTake as editorPlanTake } from '../../comfyllama/web/js/mediaDirector.js';
import { isLlamaServerField } from './modelServer.js';
import { buildParamSchema } from './paramSchema.js';
import { fitReferenceSlots } from './referenceSlots.js';

const schema = buildParamSchema(mediaDirector, objectInfoFixture);
const field = (id: string) => schema.fields.find((candidate) => candidate.id === id);
const shown = (values = {}) =>
  fitMediaDirector(fitReferenceSlots(schema, values), values)
    .fields.filter((candidate) => candidate.nodeId === '1' && !candidate.hidden)
    .map((candidate) => candidate.inputName);

describe('the Media Director on the form', () => {
  it('knows the node', () => {
    expect(schema.missingNodeTypes).not.toContain('MediaDirector');
  });

  it('treats its idea as the prompt, since it feeds the text encoder', () => {
    expect(field('1.prompt')?.role).toBe('prompt');
  });

  it('gives its slots the folder browser for their kind', () => {
    expect(field('1.picture_1')?.role).toBe('folder_image');
    expect(field('1.video_1')?.control).toBe('folderImage');
  });

  it('leaves the image seed to the sampler', () => {
    expect(field('1.llm_seed')?.role).not.toBe('seed');
    expect(field('3.seed')?.role).toBe('seed');
  });

  it("fills in Latent's model server, like the all-in-one", () => {
    expect(isLlamaServerField(field('1.base_url')!)).toBe(true);
  });

  it('hides the LLM settings while the LLM is off, and only those', () => {
    const off = shown();
    expect(off).not.toContain('system');
    expect(off).not.toContain('temperature');
    expect(off).toContain('aspect_ratio');
    expect(off).toContain('use_llm');
    // One empty slot of each kind, as on the picker.
    expect(off.filter((name) => /^(picture|video|audio)_\d+$/.test(name)).sort()).toEqual([
      'audio_1',
      'picture_1',
      'video_1',
    ]);

    const on = shown({ '1.use_llm': true });
    expect(on).toContain('system');
    expect(on).toContain('temperature');
  });

  it('shows the segment prompts up to the number of segments', () => {
    const workflow = structuredClone(mediaDirector);
    Object.assign(workflow['1']!.inputs, { segments: 1, prompt_2: '', prompt_3: '', prompt_4: '' });
    const built = buildParamSchema(workflow, objectInfoFixture);
    const segmentsShown = (values: Record<string, unknown>) =>
      fitMediaDirector(built, values as never)
        .fields.filter((f) => f.nodeId === '1' && !f.hidden && /^prompt_\d$/.test(f.inputName))
        .map((f) => f.inputName);
    expect(segmentsShown({})).toEqual([]);
    expect(segmentsShown({ '1.segments': 3 })).toEqual(['prompt_2', 'prompt_3']);
    expect(segmentsShown({ '1.segments': 4 })).toEqual(['prompt_2', 'prompt_3', 'prompt_4']);
  });

  it('plans a take exactly as the editor and the node do', () => {
    for (const most of [5, 8, 10, 15, 20]) {
      for (let half = 1; half <= 240; half++) {
        expect(planTake(half / 2, most)).toEqual(editorPlanTake(half / 2, most));
      }
    }
    // The long workflow's note: two, three and four 15 s segments.
    expect(planTake(28.5, 15)).toEqual({ count: 2, window: 362, total: 685 });
  });

  it('lets a duration decide the number of segment boxes', () => {
    const workflow = structuredClone(mediaDirector);
    Object.assign(workflow['1']!.inputs, {
      segments: 1,
      prompt_2: '',
      prompt_3: '',
      prompt_4: '',
      duration: 0,
      max_segment_seconds: 15,
    });
    const built = buildParamSchema(workflow, objectInfoFixture);
    const visible = (values: Record<string, unknown>) =>
      fitMediaDirector(built, values as never)
        .fields.filter(
          (f) =>
            f.nodeId === '1' &&
            !f.hidden &&
            /^(prompt_\d|segments|max_segment_seconds)$/.test(f.inputName),
        )
        .map((f) => f.inputName)
        .sort();
    expect(visible({})).toEqual(['segments']);
    expect(visible({ '1.duration': 40 })).toEqual(['max_segment_seconds', 'prompt_2', 'prompt_3']);
  });

  it('treats the one-output-per-media Director the same way', () => {
    const workflow = {
      '1': {
        class_type: 'MediaDirectorSplit',
        inputs: { ...mediaDirector['1']!.inputs, duration: 5 },
      },
      '2': { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['1', 4] } },
    } as typeof mediaDirector;
    for (const name of [
      'segments',
      'prompt_2',
      'prompt_3',
      'prompt_4',
      'latent_format',
      'length',
    ]) {
      delete (workflow['1']!.inputs as Record<string, unknown>)[name];
    }
    const built = buildParamSchema(workflow, objectInfoFixture);
    const byId = (id: string) => built.fields.find((f) => f.id === id);
    expect(built.missingNodeTypes).not.toContain('MediaDirectorSplit');
    expect(byId('1.picture_1')?.role).toBe('folder_image');
    expect(isLlamaServerField(byId('1.base_url')!)).toBe(true);
    const shown = fitMediaDirector(fitReferenceSlots(built, {}), {})
      .fields.filter((f) => !f.hidden && f.nodeId === '1')
      .map((f) => f.inputName);
    expect(shown).not.toContain('temperature'); // the LLM is off in the fixture
    expect(shown).toContain('aspect_ratio');
    expect(shown.filter((n) => /^picture_\d$/.test(n))).toEqual(['picture_1']);
  });

  it("hides the same settings comfyllama's editor does", () => {
    const source = readFileSync(
      new URL('../../comfyllama/comfyllama/nodes/director.py', import.meta.url),
      'utf8',
    );
    const listed = /LLM_INPUTS = \[([\s\S]*?)\]/.exec(source)![1]!;
    expect([...listed.matchAll(/"([^"]+)"/g)].map((match) => match[1])).toEqual(
      DIRECTOR_LLM_INPUTS,
    );
  });
});
