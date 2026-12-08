import { describe, expect, it } from 'vitest';

import { objectInfoFixture } from './fixtures/objectInfo.js';
import { groupedCanvasUi, subgraphVideoUi } from './fixtures/workflows.js';
import { applyArrangement } from './fieldArrangement.js';
import { applyOverrides, buildParamSchema } from './paramSchema.js';
import { uiToApiWorkflow, type UiWorkflow } from './uiWorkflow.js';

/*
 * A form arranged in ComfyUI: groups drawn around nodes become sections, and
 * the dials chosen in App Mode lead the main form in the order they were
 * chosen.
 */

const canvas = (): UiWorkflow => JSON.parse(JSON.stringify(groupedCanvasUi)) as UiWorkflow;

describe('sections, from the groups on the canvas', () => {
  const api = uiToApiWorkflow(canvas(), objectInfoFixture);
  const schema = buildParamSchema(api, objectInfoFixture);
  const field = (id: string) => schema.fields.find((candidate) => candidate.id === id)!;

  it('puts each node in the group around it, numbered as the canvas reads', () => {
    expect(field('1.ckpt_name').section).toMatchObject({
      title: 'Models',
      order: 0,
      color: '#353',
    });
    expect(field('4.height').section).toMatchObject({ title: 'Size', order: 1 });
    expect(field('2.text').section).toMatchObject({ title: 'Prompts', order: 2 });
    expect(field('5.sampler_name').section).toBeUndefined();
  });

  it('gives a node in a group inside a group the smaller one', () => {
    expect(field('3.text').section?.title).toBe('Negative');
  });

  it('keeps where each node sits', () => {
    expect(api['4']!._meta?.position).toEqual([700, 30]);
  });

  it('orders Advanced section by section, as the canvas reads', () => {
    const advanced = schema.fields.filter((f) => f.group === 'advanced' && !f.hidden);
    const sections = advanced.map((f) => f.section?.order ?? 99);
    expect(sections).toEqual([...sections].sort((a, b) => a - b));
  });
});

describe("dials chosen in ComfyUI's App Mode", () => {
  const api = uiToApiWorkflow(canvas(), objectInfoFixture);
  const schema = buildParamSchema(api, objectInfoFixture);

  it('lead the main form, in the order they were chosen', () => {
    const main = schema.fields.filter((f) => f.group === 'main' && !f.hidden);
    expect(main.slice(0, 3).map((f) => f.id)).toEqual(['5.cfg', '4.width', '5.steps']);
    expect(main.slice(0, 3).map((f) => f.pinned)).toEqual([0, 1, 2]);
  });

  it('are the whole main form: everything else waits in Advanced, in its sections', () => {
    const main = schema.fields.filter((f) => f.group === 'main' && !f.hidden);
    expect(main.map((f) => f.id)).toEqual(['5.cfg', '4.width', '5.steps']);
    const prompt = schema.fields.find((f) => f.id === '2.text')!;
    expect(prompt).toMatchObject({ group: 'advanced', section: { title: 'Prompts' } });
  });

  it('follow a dial promoted the older way, through proxyWidgets', () => {
    const ui = JSON.parse(JSON.stringify(subgraphVideoUi)) as UiWorkflow;
    const node = ui.nodes.find((candidate) => candidate.id === 10)!;
    node.properties = { proxyWidgets: [['101', 'steps']] };
    ui.extra = { linearData: { inputs: [[10, 'steps']] } };
    const graph = uiToApiWorkflow(ui, objectInfoFixture);
    expect(graph['10:101']!._meta?.pinned).toEqual({ steps: 0 });
  });

  it('pin the constant a wired dial takes its value from', () => {
    const ui = JSON.parse(JSON.stringify(subgraphVideoUi)) as UiWorkflow;
    // The sampler's denoise inside the subgraph is wired from "Denoise strength".
    ui.extra = { linearData: { inputs: [[10, 'denoise']] } };
    const graph = uiToApiWorkflow(ui, objectInfoFixture);
    expect(graph['2']!._meta?.pinned).toEqual({ value: 0 });
  });

  it('come out of Advanced to do it', () => {
    const cfg = schema.fields.find((f) => f.id === '5.cfg')!;
    expect(cfg.group).toBe('main');
  });

  it('are not moved, reordered or hidden by the general arrangement', () => {
    const arranged = applyArrangement(schema, [
      { name: 'seed', group: 'main' },
      { name: 'steps', hidden: true, label: 'Sampling steps' },
      { name: 'width' },
    ]);
    const main = arranged.fields.filter((f) => f.group === 'main' && !f.hidden);
    expect(main.map((f) => f.id)).toEqual(['5.cfg', '4.width', '5.steps']);
    // How a dial is labelled still comes from the arrangement.
    expect(main[2]!.label).toBe('Sampling steps');
    // And the per-workflow form editor still has the last word.
    const final = applyOverrides(arranged, { '5.seed': { group: 'main' } });
    expect(final.fields.filter((f) => f.group === 'main').map((f) => f.id)).toContain('5.seed');
  });

  it('still give way to the form editor', () => {
    const arranged = applyOverrides(schema, { '5.cfg': { group: 'advanced' } });
    expect(arranged.fields.find((f) => f.id === '5.cfg')!.group).toBe('advanced');
  });

  it('reach through a subgraph node to the input its dial feeds', () => {
    const ui = JSON.parse(JSON.stringify(subgraphVideoUi)) as UiWorkflow;
    ui.extra = { linearData: { inputs: [[10, 'positive_text']] } };
    const graph = uiToApiWorkflow(ui, objectInfoFixture);
    expect(graph['10:100:200']!._meta?.pinned).toEqual({ text: 0 });
    const text = buildParamSchema(graph, objectInfoFixture).fields.find(
      (f) => f.id === '10:100:200.text',
    )!;
    expect(text).toMatchObject({ group: 'main', pinned: 0 });
  });

  it('read a node inside a subgraph definition, in every use of it', () => {
    const ui = JSON.parse(JSON.stringify(subgraphVideoUi)) as UiWorkflow;
    ui.extra = { linearData: { inputs: [['sg-encode:200:text', 'text']] } };
    const graph = uiToApiWorkflow(ui, objectInfoFixture);
    expect(graph['10:100:200']!._meta?.pinned).toEqual({ text: 0 });
  });

  it('still find their node when the workflow was saved under another id', () => {
    // Saved as a copy: the workflow has a new id, the App Mode list the old one.
    const ui = canvas();
    ui.id = 'a-new-id';
    ui.extra = {
      linearData: {
        inputs: [
          ['an-old-id:2:text', 'text'],
          ['an-old-id:4:width', 'width'],
        ],
      },
    };
    const fields = buildParamSchema(
      uiToApiWorkflow(ui, objectInfoFixture),
      objectInfoFixture,
    ).fields;
    const main = fields.filter((f) => f.group === 'main' && !f.hidden);
    expect(main.map((f) => f.id)).toEqual(['2.text', '4.width']);
  });

  it('leave a workflow without them as it was', () => {
    const ui = canvas();
    delete ui.extra;
    const plain = buildParamSchema(uiToApiWorkflow(ui, objectInfoFixture), objectInfoFixture);
    expect(plain.fields.some((f) => f.pinned !== undefined)).toBe(false);
  });
});
