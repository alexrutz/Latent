import { describe, expect, it } from 'vitest';

import { objectInfoFixture } from './fixtures/objectInfo.js';
import { sd15Txt2Img, sd15Txt2ImgUi } from './fixtures/workflows.js';
import { isUiWorkflow, uiToApiWorkflow, UiWorkflowError } from './uiWorkflow.js';
import type { UiWorkflow } from './uiWorkflow.js';

const ui = sd15Txt2ImgUi as unknown as UiWorkflow;

/** The API graph without the `_meta` titles, which the editor names differently. */
function bare(graph: Record<string, { class_type: string; inputs: unknown }>) {
  return Object.fromEntries(
    Object.entries(graph).map(([id, node]) => [
      id,
      { class_type: node.class_type, inputs: node.inputs },
    ]),
  );
}

describe('uiToApiWorkflow', () => {
  it('converts the editor format into the graph ComfyUI runs', () => {
    const converted = uiToApiWorkflow(ui, objectInfoFixture);
    expect(bare(converted)).toEqual(bare(sd15Txt2Img));
  });

  it('reads the widget values positionally, skipping the seed control', () => {
    const sampler = uiToApiWorkflow(ui, objectInfoFixture)['3'];
    expect(sampler?.inputs.seed).toBe(156680208700286);
    expect(sampler?.inputs.steps).toBe(20);
    expect(sampler?.inputs.cfg).toBe(8);
    expect(sampler?.inputs.sampler_name).toBe('euler');
    expect(sampler?.inputs.scheduler).toBe('normal');
    expect(sampler?.inputs.denoise).toBe(1);
    // 'randomize' is the editor's own control, not a field the API has.
    expect(Object.values(sampler?.inputs ?? {})).not.toContain('randomize');
  });

  /*
   * ComfyUI's stock MiniMax H3 node takes its references through autogrow
   * sockets, named `ref_images.ref_image_0` on the canvas. ComfyUI unpacks
   * exactly that spelling from an API prompt, so the name has to come through
   * as it is, gaps and all — and nesting it loses the reference in silence.
   */
  it('keeps the names of references wired into autogrow sockets', () => {
    const autogrow = (type: string, prefix: string) => [
      'COMFY_AUTOGROW_V3',
      { template: { input: { required: { ref: [type, {}] } }, prefix, min: 0, max: 9 } },
    ];
    const info = {
      ...objectInfoFixture,
      MiniMaxH3ReferenceToVideo: {
        input: {
          required: { prompt: ['STRING', { multiline: true }] },
          optional: {
            ref_images: autogrow('IMAGE', 'ref_image_'),
            ref_audios: autogrow('AUDIO', 'ref_audio_'),
          },
        },
        output: ['IMAGE'],
      },
    } as unknown as typeof objectInfoFixture;
    const graph = {
      nodes: [
        { id: 1, type: 'LoadImage', inputs: [], widgets_values: ['a.png', 'image'] },
        {
          id: 2,
          type: 'MiniMaxH3ReferenceToVideo',
          inputs: [
            { name: 'ref_images.ref_image_0', type: 'IMAGE', link: 1 },
            { name: 'ref_images.ref_image_1', type: 'IMAGE', link: null },
            { name: 'ref_images.ref_image_2', type: 'IMAGE', link: 2 },
            { name: 'ref_audios.ref_audio_0', type: 'AUDIO', link: null },
          ],
          widgets_values: ['<Picture 1> meets <Picture 2>'],
        },
        {
          id: 3,
          type: 'SaveImage',
          inputs: [{ name: 'images', type: 'IMAGE', link: 3 }],
          widgets_values: ['h3'],
        },
      ],
      links: [
        [1, 1, 0, 2, 0, 'IMAGE'],
        [2, 1, 0, 2, 2, 'IMAGE'],
        [3, 2, 0, 3, 0, 'IMAGE'],
      ],
    } as unknown as UiWorkflow;
    expect(uiToApiWorkflow(graph, info)['2']?.inputs).toEqual({
      prompt: '<Picture 1> meets <Picture 2>',
      'ref_images.ref_image_0': ['1', 0],
      'ref_images.ref_image_2': ['1', 0],
    });
  });

  /*
   * The newer node API writes the seed control's starting mode, not `true`:
   * MiniMax H3's Apply RefMod has `scramble_seed` with
   * `control_after_generate: "fixed"`. Read as no control, every value after
   * the seed moved one input along, and ComfyUI rejected the node: the curve
   * shape got "fixed", the preset got the curve value.
   */
  it('skips the control after a seed that declares it by mode', () => {
    const info = {
      ...objectInfoFixture,
      RefModApply: {
        input: {
          required: {
            conditioning: ['CONDITIONING', {}],
            override: ['BOOLEAN', { default: false }],
            retention: ['FLOAT', { default: 1 }],
            curve_direction: ['COMBO', { options: ['constant', 'rising'] }],
            scramble_seed: ['INT', { default: -1, control_after_generate: 'fixed' }],
            curve_shape: ['COMBO', { options: ['linear', 'ease'] }],
            curve_value: ['FLOAT', { default: 1 }],
          },
          optional: {
            graph_preset: ['COMBO', { options: ['(none)'] }],
            scramble_mode: ['COMBO', { options: ['shuffle', 'subset'] }],
            scramble_keep: ['INT', { default: 1 }],
            save_preset_as: ['STRING', { default: '' }],
          },
        },
        output: ['CONDITIONING'],
        name: 'RefModApply',
        display_name: 'Apply RefMod',
        category: 'test',
        output_node: false,
      },
    };
    const graph: UiWorkflow = JSON.parse(JSON.stringify(ui));
    // Between the positive prompt and the sampler.
    graph.nodes.push({
      id: 99,
      type: 'RefModApply',
      inputs: [{ name: 'conditioning', type: 'CONDITIONING', link: 4 }],
      outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [99] }],
      widgets_values: [false, 0.5, 'rising', 7, 'fixed', 'ease', 0.25, '(none)', 'subset', 3, ''],
    } as UiWorkflow['nodes'][number]);
    graph.links = graph.links!.map((link) =>
      link[0] === 4 ? [4, 6, 0, 99, 0, 'CONDITIONING'] : link,
    );
    graph.links.push([99, 99, 0, 3, 1, 'CONDITIONING']);
    graph.nodes.find((node) => node.id === 3)!.inputs![1]!.link = 99;

    const node = uiToApiWorkflow(graph, info as typeof objectInfoFixture)['99'];
    expect(node?.inputs).toMatchObject({
      override: false,
      retention: 0.5,
      curve_direction: 'rising',
      scramble_seed: 7,
      curve_shape: 'ease',
      curve_value: 0.25,
      graph_preset: '(none)',
      scramble_mode: 'subset',
      scramble_keep: 3,
      save_preset_as: '',
    });
  });

  it('skips the control and the filter after a combo that has them', () => {
    const info = {
      ...objectInfoFixture,
      Picker: {
        input: {
          required: {
            positive: ['CONDITIONING', {}],
            style: [['a', 'b', 'c'], { control_after_generate: true }],
            strength: ['FLOAT', { default: 1 }],
          },
        },
        output: ['CONDITIONING'],
        name: 'Picker',
        display_name: 'Picker',
        category: 'test',
        output_node: false,
      },
    };
    const graph: UiWorkflow = JSON.parse(JSON.stringify(ui));
    graph.nodes.push({
      id: 98,
      type: 'Picker',
      inputs: [{ name: 'positive', type: 'CONDITIONING', link: 4 }],
      outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [98] }],
      widgets_values: ['b', 'increment-wrap', '', 0.75],
    } as UiWorkflow['nodes'][number]);
    graph.links = graph.links!.map((link) =>
      link[0] === 4 ? [4, 6, 0, 98, 0, 'CONDITIONING'] : link,
    );
    graph.links.push([98, 98, 0, 3, 1, 'CONDITIONING']);
    graph.nodes.find((node) => node.id === 3)!.inputs![1]!.link = 98;

    const node = uiToApiWorkflow(graph, info as typeof objectInfoFixture)['98'];
    expect(node?.inputs).toMatchObject({ style: 'b', strength: 0.75 });
  });

  it('keeps a widget that was dragged out into a socket as a connection', () => {
    const dragged: UiWorkflow = JSON.parse(JSON.stringify(ui));
    const sampler = dragged.nodes.find((node) => node.id === 3)!;
    // `steps` promoted to an input, and missing from the positional list — not
    // what the editor writes, but a file written that way still reads right.
    sampler.inputs!.push({ name: 'steps', type: 'INT', link: 20, widget: { name: 'steps' } });
    sampler.widgets_values = [156680208700286, 'randomize', 8, 'euler', 'normal', 1];
    dragged.links!.push([20, 5, 0, 3, 4, 'INT']);

    const converted = uiToApiWorkflow(dragged, objectInfoFixture)['3'];
    expect(converted?.inputs.steps).toEqual(['5', 0]);
    // Everything after it still lines up.
    expect(converted?.inputs.cfg).toBe(8);
    expect(converted?.inputs.sampler_name).toBe('euler');
  });

  /*
   * What the editor actually writes: a connected widget keeps its entry.
   *
   * Read as missing, every value after it moved one input up — `cfg` took the
   * steps, the sampler took the cfg — in any workflow with a widget wired to
   * another node.
   */
  it('reads past the entry a connected widget still has', () => {
    const wired: UiWorkflow = JSON.parse(JSON.stringify(ui));
    const sampler = wired.nodes.find((node) => node.id === 3)!;
    sampler.inputs!.push({ name: 'steps', type: 'INT', link: 20, widget: { name: 'steps' } });
    // Unchanged from before it was wired: the 20 is still there.
    sampler.widgets_values = [156680208700286, 'randomize', 20, 7.5, 'dpmpp_2m', 'karras', 0.6];
    wired.links!.push([20, 5, 0, 3, 4, 'INT']);

    const converted = uiToApiWorkflow(wired, objectInfoFixture)['3'];
    expect(converted?.inputs.steps).toEqual(['5', 0]);
    expect(converted?.inputs.cfg).toBe(7.5);
    expect(converted?.inputs.sampler_name).toBe('dpmpp_2m');
    expect(converted?.inputs.scheduler).toBe('karras');
    expect(converted?.inputs.denoise).toBe(0.6);
  });

  /*
   * A primitive node types its value into the widgets it feeds, and is left
   * out of the conversion. The link to it used to be kept, pointing at a node
   * that was no longer in the graph.
   */
  it('takes a primitive node’s value from the widget it feeds, not a link', () => {
    const shared: UiWorkflow = JSON.parse(JSON.stringify(ui));
    const sampler = shared.nodes.find((node) => node.id === 3)!;
    sampler.inputs!.push({ name: 'seed', type: 'INT', link: 30, widget: { name: 'seed' } });
    shared.nodes.push({
      id: 70,
      type: 'PrimitiveNode',
      outputs: [{ links: [30] }],
      widgets_values: [42, 'fixed'],
    } as never);
    shared.links!.push([30, 70, 0, 3, 5, 'INT']);
    sampler.widgets_values = [42, 'fixed', 20, 8, 'euler', 'normal', 1];

    const converted = uiToApiWorkflow(shared, objectInfoFixture);
    expect(converted['3']?.inputs.seed).toBe(42);
    expect(converted['3']?.inputs.steps).toBe(20);
    expect(converted['70']).toBeUndefined();
  });

  it('follows a reroute back to what actually produces the value', () => {
    const rerouted: UiWorkflow = JSON.parse(JSON.stringify(ui));
    rerouted.nodes.push({
      id: 50,
      type: 'Reroute',
      inputs: [{ name: '', type: '*', link: 1 }],
    } as never);
    // The sampler now takes its model from the reroute instead.
    rerouted.nodes.find((node) => node.id === 3)!.inputs![0]!.link = 51;
    rerouted.links!.push([51, 50, 0, 3, 0, 'MODEL']);

    const converted = uiToApiWorkflow(rerouted, objectInfoFixture);
    expect(converted['3']?.inputs.model).toEqual(['4', 0]);
    expect(converted['50']).toBeUndefined();
  });

  it('leaves out nodes that are muted, and notes', () => {
    const muted: UiWorkflow = JSON.parse(JSON.stringify(ui));
    // Saving switched off, previewing switched on — which is how a graph
    // usually looks while somebody is still deciding.
    muted.nodes.find((node) => node.id === 9)!.mode = 2;
    muted.nodes.push({
      id: 61,
      type: 'PreviewImage',
      inputs: [{ name: 'images', type: 'IMAGE', link: 9 }],
    } as never);
    muted.nodes.push({ id: 60, type: 'Note', widgets_values: ['a reminder'] } as never);

    const converted = uiToApiWorkflow(muted, objectInfoFixture);
    expect(converted['9']).toBeUndefined();
    expect(converted['60']).toBeUndefined();
    expect(converted['61']).toBeDefined();
    expect(converted['3']).toBeDefined();
  });

  /*
   * A bypassed node is kept, marked, so its switch can turn it back on from
   * the form. ComfyUI's own export drops it, which makes the bypass permanent.
   */
  it('keeps a bypassed node, marked as bypassed', () => {
    const bypassed: UiWorkflow = JSON.parse(JSON.stringify(ui));
    bypassed.nodes.find((node) => node.id === 3)!.mode = 4;
    const converted = uiToApiWorkflow(bypassed, objectInfoFixture);
    expect(converted['3']?._meta?.bypassed).toBe(true);
    expect(converted['4']?._meta?.bypassed).toBeUndefined();
    // Its links are all still there, for when it is switched back on.
    expect(converted['8']?.inputs.samples).toEqual(['3', 0]);
  });

  it('drops a link from a muted node rather than pointing at a node that is gone', () => {
    const muted: UiWorkflow = JSON.parse(JSON.stringify(ui));
    muted.nodes.find((node) => node.id === 5)!.mode = 2;
    const converted = uiToApiWorkflow(muted, objectInfoFixture);
    expect(converted['5']).toBeUndefined();
    expect(converted['3']?.inputs.latent_image).toBeUndefined();
  });

  it('says which node is missing rather than importing a broken graph', () => {
    const custom: UiWorkflow = JSON.parse(JSON.stringify(ui));
    custom.nodes.push({ id: 70, type: 'SomeCustomNode', widgets_values: [] } as never);

    expect(() => uiToApiWorkflow(custom, objectInfoFixture)).toThrow(UiWorkflowError);
    expect(() => uiToApiWorkflow(custom, objectInfoFixture)).toThrow(/SomeCustomNode/);
  });

  it('recognises which of the two formats a file is', () => {
    expect(isUiWorkflow(ui)).toBe(true);
    expect(isUiWorkflow(sd15Txt2Img)).toBe(false);
    expect(isUiWorkflow(null)).toBe(false);
  });
});

describe('what a workflow has to contain', () => {
  it('refuses a graph with nothing that produces an image', () => {
    const headless = {
      nodes: [{ id: 3, type: 'KSampler', widgets_values: [] }],
      links: [],
    } as unknown as UiWorkflow;

    expect(() => uiToApiWorkflow(headless, objectInfoFixture)).toThrow(/no output node/);
  });
});

/**
 * Nodes that keep a widget their own JavaScript manages.
 *
 * The LoRA managers and the Ollama nodes both do it: `/object_info` declares
 * the input, but the editor stores its value somewhere other than
 * `widgets_values`, so the positional list is shorter than the widget list.
 * Stopping at the end of it left those inputs out of the converted graph
 * entirely, and ComfyUI answers a prompt missing a required input with
 * "Required input is missing: text" and drops the output.
 */
describe('a positional list shorter than the widgets', () => {
  const objectInfo: ObjectInfo = {
    'Lora Loader (LoraManager)': {
      input: {
        required: {
          lora_name: [['a.safetensors', 'b.safetensors'], {}],
          strength: ['FLOAT', { default: 1 }],
          text: ['STRING', { multiline: true, default: '' }],
        },
      },
      output: ['MODEL', 'CLIP'],
      output_node: false,
    },
    SaveImage: {
      input: {
        required: { images: ['IMAGE', {}], filename_prefix: ['STRING', { default: 'out' }] },
      },
      output: [],
      output_node: true,
    },
  };

  it('fills the rest from what /object_info declares', () => {
    const ui = {
      nodes: [
        {
          id: 168,
          type: 'Lora Loader (LoraManager)',
          // Only the first widget was saved; `text` lives in the node's own
          // properties, which the editor does not put in this list.
          widgets_values: ['b.safetensors'],
        },
        { id: 106, type: 'SaveImage', widgets_values: ['run'] },
      ],
      links: [],
    };

    const api = uiToApiWorkflow(ui, objectInfo);

    expect(api['168']?.inputs.lora_name).toBe('b.safetensors');
    // Present, not missing — which is the whole point.
    expect(api['168']?.inputs.strength).toBe(1);
    expect(api['168']?.inputs).toHaveProperty('text');
    expect(api['168']?.inputs.text).toBe('');
  });

  it('takes a combo default from its first option when none is declared', () => {
    const ui = {
      nodes: [
        { id: 168, type: 'Lora Loader (LoraManager)', widgets_values: [] },
        { id: 106, type: 'SaveImage', widgets_values: ['run'] },
      ],
      links: [],
    };

    expect(uiToApiWorkflow(ui, objectInfo)['168']?.inputs.lora_name).toBe('a.safetensors');
  });
});
