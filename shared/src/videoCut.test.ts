import { describe, expect, it } from 'vitest';

import { objectInfoFixture } from './fixtures/objectInfo.js';
import {
  buildCutGraph,
  cutTimes,
  formatCutTime,
  keptLength,
  keptParts,
  MAX_PARTS,
  moveCut,
  partAt,
  referenceParts,
  referenceToImage,
  removeCut,
  setKeep,
  splitAt,
  validParts,
  VIDEO_SLICE,
  wholeClip,
} from './videoCut.js';

describe('cutting a clip into parts', () => {
  const ten = wholeClip(10);

  it('splits the part a cut falls in, both halves keeping what it had', () => {
    const parts = splitAt(splitAt(ten, 4), 7);
    expect(parts).toEqual([
      { start: 0, end: 4, keep: true },
      { start: 4, end: 7, keep: true },
      { start: 7, end: 10, keep: true },
    ]);
    expect(cutTimes(parts)).toEqual([4, 7]);
    const dropped = splitAt(setKeep(parts, 1, false), 5);
    expect(dropped.map((part) => part.keep)).toEqual([true, false, false, true]);
  });

  it('makes no cut at an end or right beside another cut', () => {
    expect(splitAt(ten, 0)).toBe(ten);
    expect(splitAt(ten, 10)).toBe(ten);
    const once = splitAt(ten, 4);
    expect(splitAt(once, 4.05)).toBe(once);
    expect(splitAt(once, 4)).toBe(once);
  });

  it('joins two parts when the cut between them goes, keeping either one kept', () => {
    const parts = setKeep(splitAt(ten, 4), 0, false);
    expect(removeCut(parts, 0)).toEqual([{ start: 0, end: 10, keep: true }]);
    expect(removeCut(parts, 5)).toBe(parts);
  });

  it('moves a cut, but never past its neighbours', () => {
    const parts = splitAt(splitAt(ten, 4), 7);
    expect(cutTimes(moveCut(parts, 0, 5))).toEqual([5, 7]);
    expect(cutTimes(moveCut(parts, 0, 9))).toEqual([6.9, 7]);
    expect(cutTimes(moveCut(parts, 1, -3))).toEqual([4, 4.1]);
  });

  it('knows which part the playhead is in, and what is kept', () => {
    const parts = setKeep(splitAt(splitAt(ten, 4), 7), 1, false);
    expect(partAt(parts, 0)).toBe(0);
    expect(partAt(parts, 5)).toBe(1);
    expect(partAt(parts, 10)).toBe(2);
    expect(keptParts(parts).map((part) => part.start)).toEqual([0, 7]);
    expect(keptLength(parts)).toBe(7);
  });

  it('reads times the way an editor shows them', () => {
    expect(formatCutTime(65.24)).toBe('1:05.2');
    expect(formatCutTime(59.96)).toBe('1:00.0');
    expect(formatCutTime(0)).toBe('0:00.0');
  });
});

describe('what the server accepts', () => {
  it('takes parts in order, inside each other’s bounds', () => {
    expect(
      validParts([
        { start: 0, end: 2 },
        { start: 5, end: 6 },
      ]),
    ).toEqual([
      { start: 0, end: 2 },
      { start: 5, end: 6 },
    ]);
  });

  it('refuses empty, overlapping, backwards or too many parts', () => {
    expect(validParts([])).toBeNull();
    expect(validParts('no')).toBeNull();
    expect(
      validParts([
        { start: 0, end: 3 },
        { start: 2, end: 4 },
      ]),
    ).toBeNull();
    expect(validParts([{ start: 3, end: 1 }])).toBeNull();
    expect(validParts([{ start: 'a', end: 1 }])).toBeNull();
    const many = Array.from({ length: MAX_PARTS + 1 }, (_, i) => ({ start: i, end: i + 0.5 }));
    expect(validParts(many)).toBeNull();
  });
});

describe('the graph that exports the cut', () => {
  const parts = [
    { start: 0, end: 2.5 },
    { start: 4, end: 6.1234 },
  ];

  it('slices each kept part and joins them into one video', () => {
    const built = buildCutGraph('latent-cut-a.mp4', parts, objectInfoFixture, {
      prefix: 'Latent/cut/walk',
    });
    if (!('graph' in built)) throw new Error(built.error);
    const nodes = Object.values(built.graph);
    expect(nodes.filter((n) => n.class_type === VIDEO_SLICE).map((n) => n.inputs)).toEqual([
      { video: ['1', 0], start_time: 0, duration: 2.5, strict_duration: false },
      { video: ['1', 0], start_time: 4, duration: 2.123, strict_duration: false },
    ]);
    const join = nodes.find((n) => n.class_type === 'ConcatenateVideo')!;
    expect(join.inputs).toMatchObject({ 'videos.video0': ['2', 0], 'videos.video1': ['3', 0] });
    const saves = nodes.filter((n) => n.class_type === 'SaveVideo');
    expect(saves).toHaveLength(1);
    expect(saves[0]!.inputs.filename_prefix).toBe('Latent/cut/walk');
    expect(built.graph['1']!.inputs.file).toBe('latent-cut-a.mp4');
  });

  it('saves each part on its own when asked, numbered in play order', () => {
    const built = buildCutGraph('c.mp4', parts, objectInfoFixture, {
      mode: 'separate',
      prefix: 'Latent/cut/walk',
    });
    if (!('graph' in built)) throw new Error(built.error);
    const nodes = Object.values(built.graph);
    expect(nodes.some((n) => n.class_type === 'ConcatenateVideo')).toBe(false);
    expect(
      nodes.filter((n) => n.class_type === 'SaveVideo').map((n) => n.inputs.filename_prefix),
    ).toEqual(['Latent/cut/walk-part01', 'Latent/cut/walk-part02']);
  });

  it('needs no join for a single part', () => {
    const built = buildCutGraph('c.mp4', [parts[0]!], objectInfoFixture);
    if (!('graph' in built)) throw new Error(built.error);
    expect(Object.values(built.graph).map((n) => n.class_type)).toEqual([
      'LoadVideo',
      VIDEO_SLICE,
      'SaveVideo',
    ]);
  });

  it('says what is missing from an older ComfyUI', () => {
    const { [VIDEO_SLICE]: _slice, ...older } = objectInfoFixture;
    const built = buildCutGraph('c.mp4', parts, older);
    expect('error' in built && built.error).toContain('Video Slice');
    expect(buildCutGraph('c.mp4', [], objectInfoFixture)).toEqual({
      error: 'Keep at least one part to export.',
    });
  });
});

describe('clips picked in the folder browser', () => {
  it('splits a reference into its folder and the path under it', () => {
    expect(referenceParts('clips/2026/holiday.webm')).toEqual({
      root: 'clips',
      path: '2026/holiday.webm',
    });
    expect(referenceParts('clips')).toBeNull();
    expect(referenceParts('clips/')).toBeNull();
  });

  it('reads one in ComfyUI’s own folders as a gallery file, and no other', () => {
    expect(referenceToImage('output/monday/walk.mp4')).toEqual({
      filename: 'walk.mp4',
      subfolder: 'monday',
      type: 'output',
    });
    expect(referenceToImage('input/walk.mp4')).toEqual({
      filename: 'walk.mp4',
      subfolder: '',
      type: 'input',
    });
    expect(referenceToImage('clips/holiday.webm')).toBeNull();
  });
});
