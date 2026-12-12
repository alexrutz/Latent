import { describe, expect, it } from 'vitest';

import { objectInfoFixture } from './fixtures/objectInfo.js';
import {
  buildCutGraph,
  cleanCutFolder,
  cutPrefix,
  CUT_SHORT_SIDES,
  cutTimes,
  estimateCutBytes,
  evenPixels,
  formatBytes,
  SCALE_VIDEO,
  scaledSize,
  shortSidesFor,
  sizeChange,
  validSize,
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

  it('scales each part straight after its trim, before the join', () => {
    const built = buildCutGraph('c.mp4', parts, objectInfoFixture, {
      size: { width: 720, height: 1280 },
    });
    if (!('graph' in built)) throw new Error(built.error);
    const graph = built.graph;
    const scaled = Object.entries(graph).filter(([, n]) => n.class_type === SCALE_VIDEO);
    expect(scaled.map(([, n]) => n.inputs)).toEqual([
      { video: ['2', 0], width: 720, height: 1280, crf: 20 },
      { video: ['3', 0], width: 720, height: 1280, crf: 20 },
    ]);
    const join = Object.values(graph).find((n) => n.class_type === 'ConcatenateVideo')!;
    expect(join.inputs).toMatchObject({
      'videos.video0': [scaled[0]![0], 0],
      'videos.video1': [scaled[1]![0], 0],
    });
  });

  it('scales separate parts each before its own save', () => {
    const built = buildCutGraph('c.mp4', parts, objectInfoFixture, {
      mode: 'separate',
      size: { width: 640, height: 360 },
    });
    if (!('graph' in built)) throw new Error(built.error);
    const saves = Object.values(built.graph).filter((n) => n.class_type === 'SaveVideo');
    for (const save of saves) {
      const from = built.graph[String((save.inputs.video as [string, number])[0])]!;
      expect(from.class_type).toBe(SCALE_VIDEO);
    }
  });

  it('says so when comfyllama has no scaler, and only when scaling', () => {
    const { [SCALE_VIDEO]: _scale, ...without } = objectInfoFixture;
    const built = buildCutGraph('c.mp4', parts, without, { size: { width: 640, height: 360 } });
    expect('error' in built && built.error).toMatch(/comfyllama’s Scale Video/);
    expect('graph' in buildCutGraph('c.mp4', parts, without)).toBe(true);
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

describe('making a clip smaller', () => {
  it('rounds to even pixels the way comfyllama does, halves up', () => {
    expect(evenPixels(101)).toBe(102);
    expect(evenPixels(99.4)).toBe(100);
    expect(evenPixels(0.3)).toBe(2);
  });

  it('scales by the short side, keeping the shape', () => {
    expect(scaledSize({ width: 1920, height: 1080 }, 720)).toEqual({ width: 1280, height: 720 });
    expect(scaledSize({ width: 720, height: 1280 }, 360)).toEqual({ width: 360, height: 640 });
    // The same answer as comfyllama's `fit(768, 1376, 432, 0)`.
    expect(scaledSize({ width: 768, height: 1376 }, 432)).toEqual({ width: 432, height: 774 });
  });

  it('offers only sizes that make the clip smaller', () => {
    expect(shortSidesFor({ width: 768, height: 1376 })).toEqual([720, 540, 480, 360]);
    expect(shortSidesFor({ width: 3840, height: 2160 })).toEqual([...CUT_SHORT_SIDES]);
    expect(shortSidesFor({ width: 320, height: 240 })).toEqual([]);
  });

  it('accepts only even, sensible sizes from a request', () => {
    expect(validSize({ width: 720, height: 1280 })).toEqual({ width: 720, height: 1280 });
    expect(validSize({ width: 721, height: 1280 })).toBeNull();
    expect(validSize({ width: 8, height: 8 })).toBeNull();
    expect(validSize({ width: '720', height: 1280 })).toEqual({ width: 720, height: 1280 });
    expect(validSize(null)).toBeNull();
  });

  it('estimates the export from the kept share and the pixels', () => {
    const base = {
      sourceBytes: 40_000_000,
      sourceSeconds: 10,
      keptSeconds: 5,
      source: { width: 1920, height: 1080 },
    };
    expect(estimateCutBytes(base)).toBe(20_000_000);
    // A quarter of the pixels is not a quarter of the bytes: 0.25^0.75 ≈ 0.354.
    expect(estimateCutBytes({ ...base, target: { width: 960, height: 540 } })).toBe(7_071_068);
    expect(estimateCutBytes({ ...base, sourceBytes: 0 })).toBe(0);
  });

  it('writes sizes and changes as a person reads them', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(24_100_000)).toBe('23.0 MB');
    expect(formatBytes(150 * 1024 * 1024)).toBe('150 MB');
    expect(sizeChange(100, 38)).toBe('−62 %');
    expect(sizeChange(100, 120)).toBe('+20 %');
    expect(sizeChange(0, 10)).toBe('');
  });
});

describe('where a cut is saved', () => {
  it('takes any folder inside the output folder, written either way', () => {
    expect(cleanCutFolder('Latent/cut')).toBe('Latent/cut');
    expect(cleanCutFolder(' /holiday/edits/ ')).toBe('holiday/edits');
    expect(cleanCutFolder('holiday\\edits')).toBe('holiday/edits');
    expect(cleanCutFolder('a//b')).toBe('a/b');
    // Nothing is the output folder itself.
    expect(cleanCutFolder('')).toBe('');
    expect(cleanCutFolder('Ferien 2026/Mallorca – Tag 1')).toBe('Ferien 2026/Mallorca – Tag 1');
  });

  it('refuses anything that would leave it, or that Windows cannot name', () => {
    for (const bad of [
      '../secret',
      'a/../../b',
      './a',
      'C:/Windows',
      'c:relative',
      'what?',
      'a:b',
      'name.',
      'name /b',
      'tab\there',
      'a/b/c/d/e/f/g/h/i',
      'x'.repeat(81),
    ]) {
      expect(cleanCutFolder(bad), bad).toBeNull();
    }
    expect(cleanCutFolder(42)).toBeNull();
  });

  it('puts the file under the folder, or straight in the output folder', () => {
    expect(cutPrefix('holiday/edits', 'walk')).toBe('holiday/edits/walk');
    expect(cutPrefix('', 'walk')).toBe('walk');
  });
});
