import { describe, expect, it } from 'vitest';

import {
  clearPlacement,
  filterFields,
  hasOwnPlacement,
  isChanged,
  matchesSearch,
  outline,
  patchMany,
  resetMany,
  sectionTitles,
} from './formEditor.js';
import { objectInfoFixture } from './fixtures/objectInfo.js';
import { groupedCanvasUi } from './fixtures/workflows.js';
import { applyOverrides, buildParamSchema } from './paramSchema.js';
import { uiToApiWorkflow, type UiWorkflow } from './uiWorkflow.js';

const schema = buildParamSchema(
  uiToApiWorkflow(JSON.parse(JSON.stringify(groupedCanvasUi)) as UiWorkflow, objectInfoFixture),
  objectInfoFixture,
);
const ids = (fields: { id: string }[]) => fields.map((field) => field.id);

describe('finding dials in a big workflow', () => {
  const steps = schema.fields.find((field) => field.id === '5.steps')!;

  it('matches every word anywhere: label, input, node, id or section', () => {
    expect(matchesSearch(steps, 'ksampler steps')).toBe(true);
    expect(matchesSearch(steps, '#5')).toBe(true);
    expect(matchesSearch(steps, 'steps width')).toBe(false);
    expect(matchesSearch(steps, '  ')).toBe(true);
    const prompt = schema.fields.find((field) => field.id === '2.text')!;
    expect(matchesSearch(prompt, 'prompts')).toBe(true);
  });

  it('counts an edit as a change, but not a position', () => {
    expect(isChanged(undefined)).toBe(false);
    expect(isChanged({ order: 3 })).toBe(false);
    expect(isChanged({ order: 3, hidden: true })).toBe(true);
  });

  it('filters to what was changed, hidden or chosen in App Mode', () => {
    const overrides = { '5.seed': { label: 'Seed!' }, '5.denoise': { order: 1 } };
    expect(ids(filterFields(schema.fields, overrides, { filter: 'changed' }))).toEqual(['5.seed']);
    expect(ids(filterFields(schema.fields, {}, { filter: 'app' }))).toEqual([
      '5.cfg',
      '4.width',
      '5.steps',
    ]);
    const hidden = applyOverrides(schema, { '4.height': { hidden: true } }).fields;
    expect(ids(filterFields(hidden, {}, { filter: 'hidden' }))).toContain('4.height');
    expect(ids(filterFields(schema.fields, {}, { query: 'width' }))).toEqual(['4.width']);
  });
});

describe('the outline', () => {
  it('lists where a dial shows up: main, then Advanced', () => {
    const groups = outline(schema.fields, 'screen');
    expect(groups.map((group) => group.key)).toEqual(['main', 'advanced']);
    expect(ids(groups[0]!.fields)).toEqual(['5.cfg', '4.width', '5.steps']);
  });

  it('groups dials by ComfyUI group, in canvas order, with the colour', () => {
    const groups = outline(schema.fields, 'sections');
    expect(groups.map((group) => group.title)).toEqual([
      'Models',
      'Size',
      'Prompts',
      'Negative',
      'In no group',
    ]);
    expect(groups[0]!.color).toBe('#353');
  });

  it('groups dials by node, naming the class and id', () => {
    const sampler = outline(schema.fields, 'nodes').find((group) => group.key === '5')!;
    expect(sampler.hint).toBe('KSampler · #5');
    expect(ids(sampler.fields)).toContain('5.steps');
  });
});

describe('changing many dials at once', () => {
  it('writes one change to each, keeping what else they had', () => {
    const next = patchMany({ a: { label: 'A' } }, ['a', 'b'], { hidden: true });
    expect(next).toEqual({ a: { label: 'A', hidden: true }, b: { hidden: true } });
  });

  it('resets each, but keeps its position', () => {
    const next = resetMany(
      { a: { label: 'A', order: 2 }, b: { hidden: true }, c: { width: 'full' } },
      ['a', 'b'],
    );
    expect(next).toEqual({ a: { order: 2 }, c: { width: 'full' } });
  });
});

describe('moving dials to a section', () => {
  it('joins a group the canvas already has, colour and all', () => {
    const moved = applyOverrides(schema, { '5.steps': { section: 'Models' } });
    expect(moved.fields.find((field) => field.id === '5.steps')!.section).toMatchObject({
      title: 'Models',
      color: '#353',
      order: 0,
    });
  });

  it('makes up a new one after the canvas groups', () => {
    const moved = applyOverrides(schema, {
      '5.steps': { section: 'Sampling' },
      '5.cfg': { section: 'Sampling' },
    });
    const section = moved.fields.find((field) => field.id === '5.steps')!.section!;
    expect(section).toMatchObject({ title: 'Sampling', order: 4 });
    expect(moved.fields.find((field) => field.id === '5.cfg')!.section).toEqual(section);
    expect(sectionTitles(moved.fields)).toEqual([
      'Models',
      'Size',
      'Prompts',
      'Negative',
      'Sampling',
    ]);
  });

  it('takes a dial out of every section with an empty title', () => {
    const moved = applyOverrides(schema, { '2.text': { section: '' } });
    expect(moved.fields.find((field) => field.id === '2.text')!.section).toBeUndefined();
  });
});

describe('handing the placement back to App Mode', () => {
  it('sees a dial moved or a row ordered in the editor', () => {
    expect(hasOwnPlacement({ a: { label: 'A' } })).toBe(false);
    expect(hasOwnPlacement({ a: { order: 0 } })).toBe(true);
    expect(hasOwnPlacement({ a: { group: 'main' } })).toBe(true);
  });

  it('drops only where each dial goes, not how it looks', () => {
    expect(
      clearPlacement({
        a: { group: 'main', order: 3, label: 'A' },
        b: { order: 1 },
        c: { hidden: true, section: 'Size' },
      }),
    ).toEqual({ a: { label: 'A' }, c: { hidden: true, section: 'Size' } });
  });
});
