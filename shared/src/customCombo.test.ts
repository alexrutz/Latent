import { describe, expect, it } from 'vitest';
import type { ApiWorkflow } from './comfyTypes.js';
import { objectInfoFixture } from './fixtures/objectInfo.js';
import { applyParams, buildParamSchema } from './paramSchema.js';
import { uiToApiWorkflow, type UiWorkflow } from './uiWorkflow.js';

/** "Number of segments", as a long-video workflow saves it: 2, 3 or 4. */
const saved = {
  nodes: [
    {
      id: 139,
      type: 'CustomCombo',
      title: 'Segments | 2, 3 or 4',
      inputs: [{ name: 'choice', type: 'COMBO', widget: { name: 'choice' }, link: null }],
      widgets_values: ['2', -1, '2', '3', '4', ''],
    },
    { id: 1, type: 'LoadImage', inputs: [], widgets_values: ['a.png', 'image'] },
    {
      id: 3,
      type: 'SaveImage',
      inputs: [
        { name: 'images', type: 'IMAGE', link: 1 },
        { name: 'filename_prefix', type: 'STRING', widget: { name: 'filename_prefix' }, link: 2 },
      ],
      widgets_values: ['x'],
    },
  ],
  links: [
    [1, 1, 0, 3, 0, 'IMAGE'],
    [2, 139, 0, 3, 1, 'STRING'],
  ],
} as unknown as UiWorkflow;

describe("ComfyUI's Custom Combo", () => {
  const graph = uiToApiWorkflow(saved, objectInfoFixture);
  const schema = buildParamSchema(graph, objectInfoFixture);
  const send = (workflow: ApiWorkflow, choice?: string) =>
    applyParams(workflow, schema, choice === undefined ? {} : { '139.choice': choice }).workflow[
      '139'
    ]!.inputs;

  it('offers the choices its author typed, under the name they gave it', () => {
    const fields = schema.fields.filter((field) => field.nodeId === '139' && !field.hidden);
    expect(fields.map((field) => field.inputName)).toEqual(['choice']);
    expect(fields[0]).toMatchObject({
      control: 'combo',
      options: ['2', '3', '4'],
      label: 'Segments | 2, 3 or 4',
      group: 'main',
    });
  });

  it('sends the position of the choice, which is what the workflow reads', () => {
    expect(send(graph)).toMatchObject({ choice: '2', index: 0 });
    expect(send(graph, '3')).toMatchObject({ choice: '3', index: 1 });
    expect(send(graph, '4')).toMatchObject({ choice: '4', index: 2 });
    // The stored workflow is not touched.
    expect(graph['139']!.inputs.index).toBeUndefined();
  });

  it('counts a blank between two options, as ComfyUI does', () => {
    const gap = structuredClone(graph);
    Object.assign(gap['139']!.inputs, { option1: '', option2: '2', option3: '3', index: -1 });
    expect(send(gap, '3').index).toBe(2);
  });

  it('leaves the position alone when it cannot know it', () => {
    const wired = structuredClone(graph);
    Object.assign(wired['139']!.inputs, { choice: ['1', 0], index: 1 });
    expect(send(wired).index).toBe(1);
    const unknown = structuredClone(graph);
    Object.assign(unknown['139']!.inputs, { index: 1 });
    expect(send(unknown, 'seven').index).toBe(1);
  });
});
