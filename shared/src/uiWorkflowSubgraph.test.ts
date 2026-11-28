import { describe, expect, it } from 'vitest';

import { bypassedNodes, bypassGroup, withBypassSwitches } from './bypass.js';
import type { ObjectInfo } from './comfyTypes.js';
import { objectInfoFixture } from './fixtures/objectInfo.js';
import { subgraphVideoUi } from './fixtures/workflows.js';
import { buildParamSchema } from './paramSchema.js';
import { uiToApiWorkflow } from './uiWorkflow.js';
import type { UiWorkflow } from './uiWorkflow.js';

/*
 * The shapes a current ComfyUI editor writes that an older one did not: a
 * subgraph (with a subgraph inside it), a value typed into a subgraph node's
 * own widget, rgthree's Relay switching nodes along with a starting picture,
 * and a Power LoRA stack keeping its rows as objects. Modelled on a MiniMax H3
 * video workflow built that way, cut down to what each rule needs.
 */

const objectInfo: ObjectInfo = objectInfoFixture;

const workflow = (): UiWorkflow => JSON.parse(JSON.stringify(subgraphVideoUi)) as UiWorkflow;

describe('a workflow built from subgraphs', () => {
  const api = uiToApiWorkflow(workflow(), objectInfo);

  it('opens each subgraph up, naming its nodes as ComfyUI does', () => {
    expect(Object.keys(api).sort()).toEqual(
      ['1', '2', '3', '4', '10:100:200', '10:101', '10:102', '10:103', '20', '21'].sort(),
    );
  });

  it('wires the inside straight to what the subgraph node was wired to', () => {
    const sampler = api['10:101']!.inputs;
    expect(sampler.model).toEqual(['1', 0]);
    expect(sampler.positive).toEqual(['10:100:200', 0]);
    expect(sampler.latent_image).toEqual(['10:102', 0]);
    // A widget the subgraph node had wired takes the wire.
    expect(sampler.denoise).toEqual(['2', 0]);
    // Its own widgets still read positionally past the seed control.
    expect(sampler.seed).toBe(7);
    expect(sampler.steps).toBe(20);
    expect(api['10:102']!.inputs.pixels).toEqual(['4', 0]);
    expect(api['10:103']!.inputs.vae).toEqual(['1', 2]);
    // And what the subgraph node fed is fed by what is inside.
    expect(api['20']!.inputs.images).toEqual(['10:103', 0]);
  });

  it('hands a value typed into the subgraph node down to the input it stands for', () => {
    // Two subgraphs deep, past a stale value of the inner node's own.
    expect(api['10:100:200']!.inputs.text).toBe('a lighthouse at dusk');
    expect(api['10:100:200']!.inputs.clip).toEqual(['1', 1]);
  });

  it('leaves out the editor-only nodes', () => {
    const types = Object.values(api).map((node) => node.class_type);
    expect(types).not.toContain('Mute / Bypass Relay (rgthree)');
    expect(types).not.toContain('Mute / Bypass Repeater (rgthree)');
    expect(types).not.toContain('MarkdownNote');
  });

  it('keeps every LoRA row of a Power LoRA stack', () => {
    const stack = api['21']!.inputs;
    expect(stack.adaln_port).toBe('merge');
    expect(stack.lora_1).toEqual({ on: true, lora: 'motion_booster.safetensors', strength: 1 });
    expect(stack.lora_2).toEqual({ on: false, lora: 'vibrant_slider.safetensors', strength: -1.5 });
  });

  it('bypasses a whole subgraph with its node', () => {
    const bypassed = workflow();
    bypassed.nodes.find((node) => node.id === 10)!.mode = 4;
    const graph = uiToApiWorkflow(bypassed, objectInfo);
    expect(graph['10:101']!._meta?.bypassed).toBe(true);
    expect(graph['10:100:200']!._meta?.bypassed).toBe(true);
  });

  it('refuses a subgraph that contains itself rather than recursing forever', () => {
    const looped = workflow();
    looped.definitions!.subgraphs![1]!.nodes!.push({ id: 201, type: 'sg-encode' });
    expect(() => uiToApiWorkflow(looped, objectInfo)).toThrow(/contains itself/);
  });
});

describe("rgthree's Relay", () => {
  const api = uiToApiWorkflow(workflow(), objectInfo);
  const schema = withBypassSwitches(buildParamSchema(api, objectInfo), api);

  it('is carried as the nodes that follow the one it watches', () => {
    expect(api['4']!._meta?.followsBypass).toEqual(['3']);
    expect(api['3']!._meta?.followsBypass).toBeUndefined();
  });

  it('bypasses the followers while the watched node is bypassed', () => {
    expect(bypassedNodes(schema, {}, api).sort()).toEqual(['3', '4']);
  });

  it('switches them back on with it, whatever their own switch says', () => {
    const on = bypassedNodes(schema, { '3.__bypass': false, '4.__bypass': true }, api);
    expect(on).not.toContain('4');
    expect(on).not.toContain('3');
  });

  it('takes the followers along with the Bypass beside the picture', () => {
    expect(bypassGroup(api, '3')).toContain('4');
  });
});

describe('a titled constant', () => {
  it('is a control on the main form, named by its title', () => {
    const api = uiToApiWorkflow(workflow(), objectInfo);
    const schema = buildParamSchema(api, objectInfo);
    const field = schema.fields.find((candidate) => candidate.id === '2.value');
    expect(field).toMatchObject({ group: 'main', label: 'Denoise strength' });
  });

  it('stays in Advanced untitled, where it says nothing about itself', () => {
    const untitled = workflow();
    delete untitled.nodes.find((node) => node.id === 2)!.title;
    const api = uiToApiWorkflow(untitled, objectInfo);
    const field = buildParamSchema(api, objectInfo).fields.find((f) => f.id === '2.value');
    expect(field?.group).toBe('advanced');
  });
});

/*
 * NVIDIA's RTX nodes, as the H3 workflow wires them: a choice that brings its
 * own setting ("scale by multiplier", 1.3), and one whose setting is wired
 * from a constant. Skipped as not-a-widget, the dynamic combo shifted every
 * value after it along an input — quality "scale by multiplier", strength 1.3.
 */
describe('a node declared through ComfyUI’s V3 API', () => {
  const rtx: UiWorkflow = {
    nodes: [
      { id: 1, type: 'LoadImage', widgets_values: ['example.png', 'image'] },
      { id: 2, type: 'INTConstant', title: 'FrameGen multiplier', widgets_values: [3] },
      {
        id: 3,
        type: 'RTXVideoSuperResolution',
        inputs: [{ name: 'images', type: 'IMAGE', link: 1 }],
        widgets_values: ['scale by multiplier', 1.3, 'ULTRA', 1, '10-bit RGB (RGB10A2)'],
      },
      {
        id: 4,
        type: 'RTXVideoFrameGeneration',
        inputs: [
          { name: 'images', type: 'IMAGE', link: 2 },
          {
            name: 'generation_type.multiplier',
            type: 'INT',
            link: 3,
            widget: { name: 'generation_type.multiplier' },
          },
        ],
        widgets_values: ['frame rate multiplier', 2, 'HIGH', true, false, '10-bit RGB (RGB10A2)'],
      },
      {
        id: 5,
        type: 'SaveImage',
        inputs: [{ name: 'images', type: 'IMAGE', link: 4 }],
        widgets_values: ['rtx'],
      },
    ],
    links: [
      [1, 1, 0, 3, 0, 'IMAGE'],
      [2, 3, 0, 4, 0, 'IMAGE'],
      [3, 2, 0, 4, 1, 'INT'],
      [4, 4, 0, 5, 0, 'IMAGE'],
    ],
  };
  const api = uiToApiWorkflow(rtx, objectInfo);

  it('reads the choice, its own setting, and everything after it', () => {
    expect(api['3']!.inputs).toEqual({
      images: ['1', 0],
      resize_type: 'scale by multiplier',
      'resize_type.scale': 1.3,
      quality: 'ULTRA',
      strength: 1,
      image_encoding: '10-bit RGB (RGB10A2)',
    });
  });

  it('takes the wire for a setting of the choice that is wired', () => {
    expect(api['4']!.inputs).toEqual({
      images: ['3', 0],
      generation_type: 'frame rate multiplier',
      'generation_type.multiplier': ['2', 0],
      mode: 'HIGH',
      automatic_shot_change_detection: true,
      shot_change: false,
      image_encoding: '10-bit RGB (RGB10A2)',
    });
  });

  it('offers a V3 combo as a dropdown of its choices', () => {
    const field = buildParamSchema(api, objectInfo).fields.find((f) => f.id === '3.quality');
    expect(field).toMatchObject({ control: 'combo', options: ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'] });
  });
});
