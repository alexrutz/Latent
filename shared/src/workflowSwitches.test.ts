import { describe, expect, it } from 'vitest';

import { bypassedNodes, withBypassSwitches } from './bypass.js';
import { objectInfoFixture } from './fixtures/objectInfo.js';
import { subgraphSwitchesUi } from './fixtures/workflows.js';
import { applyParams, buildParamSchema } from './paramSchema.js';
import { uiToApiWorkflow } from './uiWorkflow.js';
import type { UiWorkflow } from './uiWorkflow.js';
import { SWITCHES_CLASS, switchPanelOf } from './workflowSwitches.js';

/*
 * AusBoss's Workflow Switches on the subgraph workflow: one panel of toggles
 * and one choice, the way the MiniMax H3 Image workflow builds its "What to
 * run" and "Size". A toggle brings a node back and writes a subgraph node's
 * widget; the choice writes a constant.
 */
const withPanels = (): UiWorkflow => JSON.parse(JSON.stringify(subgraphSwitchesUi)) as UiWorkflow;

const api = uiToApiWorkflow(withPanels(), objectInfoFixture);
const schema = withBypassSwitches(buildParamSchema(api, objectInfoFixture), api);
const panels = Object.entries(api).filter(([, node]) => node.class_type === SWITCHES_CLASS);
const [toggles, choice] = panels.map(([id]) => id);

describe('a workflow switch panel, imported', () => {
  it('becomes a node of Latent’s own, and the callout goes', () => {
    expect(panels).toHaveLength(2);
    const types = Object.values(api).map((node) => node.class_type);
    expect(types).not.toContain('AUSBOSS_NODES_Callout');
    expect(types).not.toContain('AUSBOSS_NODES_WorkflowSwitches');
  });

  it('reads each switch as it was saved', () => {
    // The starting picture is bypassed, the stack's port is "merge", the
    // constant is 0.6: so Edit is off, Fast is off, and Strong is chosen.
    expect(api[toggles!]!.inputs).toEqual({ 'Edit a picture': false, Fast: false });
    expect(api[choice!]!.inputs).toEqual({ choice: 'Strong' });
  });

  it('resolves a subgraph node’s widget to the input inside it feeds', () => {
    const edit = switchPanelOf(api[toggles!])!.items[0]!;
    expect(edit.nodes).toEqual(['3']);
    expect(edit.on).toEqual([{ node: '10:100:200', input: 'text', value: 'make it snow' }]);
  });

  it('puts the switches first on the form', () => {
    const main = schema.fields
      .filter((field) => field.group === 'main' && !field.hidden)
      .sort((a, b) => a.order - b.order);
    expect(main.slice(0, 3).map((field) => [field.label, field.control])).toEqual([
      ['Edit a picture', 'boolean'],
      ['Fast', 'boolean'],
      ['Strength', 'combo'],
    ]);
    expect(main[2]!.options).toEqual(['Light', 'Strong']);
  });
});

describe('a workflow switch, on the way to ComfyUI', () => {
  it('leaves the workflow as saved when untouched, and never sends a panel', () => {
    const { workflow } = applyParams(api, schema, {});
    expect(Object.values(workflow).map((node) => node.class_type)).not.toContain(SWITCHES_CLASS);
    expect(workflow['10:100:200']!.inputs.text).toBe('a lighthouse at dusk');
    expect(workflow['2']!.inputs.value).toBe(0.6);
  });

  it('does what flipping it does: writes its values and brings its node back', () => {
    const values = { [`${toggles}.Edit a picture`]: true, [`${choice}.choice`]: 'Light' };
    const { workflow } = applyParams(api, schema, values);
    expect(workflow['10:100:200']!.inputs.text).toBe('make it snow');
    expect(workflow['2']!.inputs.value).toBe(0.3);
    // The picture comes back, and the crop that follows it with it.
    expect(bypassedNodes(schema, values, api)).not.toContain('3');
    expect(bypassedNodes(schema, values, api)).not.toContain('4');
    expect(bypassedNodes(schema, {}, api)).toContain('3');
  });

  it('wins over a field it sets', () => {
    const { workflow } = applyParams(api, schema, {
      [`${toggles}.Fast`]: true,
      '21.adaln_port': 'off',
    });
    expect(workflow['21']!.inputs.adaln_port).toBe('strip');
  });
});

describe('a subgraph’s insides on the form', () => {
  it('keeps what the subgraph node puts out front, and the rest goes to Advanced', () => {
    const field = (id: string) => schema.fields.find((candidate) => candidate.id === id);
    // Typed on the subgraph node: the prompt.
    expect(field('10:100:200.text')?.group).toBe('main');
    // The sampler's own steps, inside: behind the scenes.
    expect(field('10:101.steps')?.group).toBe('advanced');
  });
});
