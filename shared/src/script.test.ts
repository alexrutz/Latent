import { describe, expect, it } from 'vitest';

import { objectInfoFixture } from './fixtures/objectInfo.js';
import type { ObjectInfo } from './comfyTypes.js';
import {
  buildJoinGraph,
  concatKeys,
  extractJson,
  formatRuntime,
  normalizeDraft,
  scriptRuntime,
  shotFrames,
  shotPrompt,
  shotTimes,
  type Script,
  type ScriptShot,
} from './script.js';

const shot = (overrides: Partial<ScriptShot> = {}): ScriptShot => ({
  id: 's1',
  action: 'Mara walks along the pier',
  size: 'wide',
  move: 'tracking',
  duration: 5,
  intensity: 2,
  dialogue: '',
  prompt: '',
  generationId: null,
  ...overrides,
});

const script = (overrides: Partial<Script> = {}): Script => ({
  id: 'x',
  title: 'Harbour',
  logline: '',
  idea: '',
  style: '35mm film, soft dawn light',
  negative: '',
  characters: [{ id: 'c1', name: 'Mara', look: 'a woman in a yellow raincoat' }],
  scenes: [
    { id: 'a', heading: 'EXT. HARBOUR – DAWN', summary: '', mood: 'calm', shots: [shot()] },
    {
      id: 'b',
      heading: 'INT. CABIN – NIGHT',
      summary: '',
      mood: 'tense',
      shots: [shot({ id: 's2', duration: 3 }), shot({ id: 's3', duration: 4.5 })],
    },
  ],
  workflowId: null,
  finalGenerationId: null,
  createdAt: 0,
  updatedAt: 0,
  ...overrides,
});

describe('a shot’s prompt', () => {
  it('is put together from the shot, its scene and the film', () => {
    const film = script();
    expect(shotPrompt(film, film.scenes[0]!, film.scenes[0]!.shots[0]!)).toBe(
      'Wide shot: Mara (a woman in a yellow raincoat) walks along the pier, tracking shot following the subject, harbour, exterior, dawn, calm mood, 35mm film, soft dawn light',
    );
  });

  it('reads an interior slugline as one', () => {
    const film = script();
    expect(shotPrompt(film, film.scenes[1]!, film.scenes[1]!.shots[0]!)).toContain(
      'cabin, interior, night',
    );
  });

  it('is the one written by hand when there is one, still describing who is in it', () => {
    const film = script();
    const own = shot({ prompt: 'Mara turns to the sea' });
    expect(shotPrompt(film, film.scenes[0]!, own)).toBe(
      'Mara (a woman in a yellow raincoat) turns to the sea',
    );
  });
});

describe('the clock', () => {
  it('adds up and places every shot', () => {
    const film = script();
    expect(scriptRuntime(film)).toBe(12.5);
    expect(shotTimes(film).map(({ start, end }) => [start, end])).toEqual([
      [0, 5],
      [5, 8],
      [8, 12.5],
    ]);
    expect(formatRuntime(65)).toBe('1:05');
  });
});

describe('frames for a shot', () => {
  it('keeps an 8n+1 model on its grid', () => {
    expect(shotFrames(4, 25, { defaultValue: 97, min: 9, max: 257 })).toBe(97);
    expect(shotFrames(2, 25, { defaultValue: 97, min: 9, max: 257 })).toBe(49);
  });

  it('keeps a 4n+1 model on its own', () => {
    expect(shotFrames(5, 16, { defaultValue: 81 })).toBe(81);
  });

  it('stays inside the field’s limits', () => {
    expect(shotFrames(20, 25, { defaultValue: 97, max: 257 })).toBe(257);
  });
});

describe('a model’s draft', () => {
  let next = 0;
  const makeId = () => `new${(next += 1)}`;

  it('is read generously into the exact shape', () => {
    const raw = extractJson(
      'Here you go:\n```json\n' +
        JSON.stringify({
          title: 'The Lighthouse',
          characters: [{ name: 'Mara', description: 'grey hair' }],
          scenes: [
            {
              slugline: 'EXT. CLIFF – DUSK',
              mood: 'eerie and strange',
              shots: [
                {
                  description: 'Waves break',
                  camera: 'establishing',
                  movement: 'push in',
                  duration: '4s',
                  intensity: 9,
                },
              ],
            },
          ],
        }) +
        '\n```\nEnjoy!',
    );
    const draft = normalizeDraft(raw, script({ characters: [], scenes: [] }), makeId);
    expect(draft.title).toBe('The Lighthouse');
    expect(draft.characters[0]).toMatchObject({ name: 'Mara', look: 'grey hair' });
    expect(draft.scenes[0]).toMatchObject({ heading: 'EXT. CLIFF – DUSK', mood: 'mysterious' });
    expect(draft.scenes[0]!.shots[0]).toMatchObject({
      action: 'Waves break',
      size: 'extreme_wide',
      move: 'dolly_in',
      duration: 4,
      intensity: 5,
    });
  });

  it('keeps the ids and clips of shots a revision left alone', () => {
    const before = script();
    before.scenes[0]!.shots[0]!.generationId = 'run-1';
    before.finalGenerationId = 'film';
    const raw = {
      scenes: [
        { heading: 'EXT. HARBOUR – DAWN', shots: [{ action: 'Mara walks along the pier' }] },
        { heading: 'INT. CABIN – NIGHT', shots: [{ action: 'Something new happens' }] },
      ],
    };
    const after = normalizeDraft(raw, before, makeId);
    expect(after.scenes[0]!.shots[0]).toMatchObject({ id: 's1', generationId: 'run-1' });
    expect(after.scenes[1]!.shots[0]).toMatchObject({ id: 's2', generationId: null });
    expect(after.finalGenerationId).toBeNull();
  });

  it('survives a trailing comma', () => {
    expect(extractJson('{"title": "A", "scenes": [],}')).toEqual({ title: 'A', scenes: [] });
  });
});

describe('joining the clips', () => {
  it('uses ComfyUI’s own nodes, naming the growing input from its template', () => {
    const built = buildJoinGraph(['a.mp4', 'b.mp4', 'c.mp4'], objectInfoFixture);
    expect('graph' in built).toBe(true);
    const graph = (
      built as { graph: Record<string, { class_type: string; inputs: Record<string, unknown> }> }
    ).graph;
    const join = Object.values(graph).find((node) => node.class_type === 'ConcatenateVideo')!;
    expect(join.inputs).toMatchObject({
      'videos.video0': ['1', 0],
      'videos.video1': ['2', 0],
      'videos.video2': ['3', 0],
    });
    expect(graph['1']!.inputs.file).toBe('a.mp4');
    const save = Object.values(graph).find((node) => node.class_type === 'SaveVideo')!;
    expect(save.inputs.video).toEqual(['4', 0]);
  });

  it('reads slots a definition lists outright', () => {
    const info = {
      ConcatenateVideo: { input: { required: { video_1: ['VIDEO'], video_2: ['VIDEO'] } } },
    } as unknown as ObjectInfo;
    expect(concatKeys(info, 3)).toEqual(['video_1', 'video_2', 'video_3']);
  });

  it('falls back to VideoHelperSuite, batching the frames end to end', () => {
    const info = {
      VHS_LoadVideo: {},
      VHS_VideoCombine: {},
      ImageBatch: {},
    } as unknown as ObjectInfo;
    const built = buildJoinGraph(['a.mp4', 'b.mp4'], info) as {
      graph: Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    };
    const types = Object.values(built.graph).map((node) => node.class_type);
    expect(types).toEqual(['VHS_LoadVideo', 'VHS_LoadVideo', 'ImageBatch', 'VHS_VideoCombine']);
  });

  it('says what is missing when neither is installed', () => {
    expect(buildJoinGraph(['a.mp4'], {})).toMatchObject({
      error: expect.stringContaining('ConcatenateVideo'),
    });
  });
});
