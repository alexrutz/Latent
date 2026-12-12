import { describe, expect, it } from 'vitest';

import {
  chooseKeeper,
  comfyRefOf,
  fileKey,
  galleryFileKey,
  isLatentCopy,
  removalPlan,
  spareBytes,
  spareCopies,
  type DuplicateFile,
  type DuplicateGroup,
} from './duplicates.js';

const file = (root: string, path: string, extra: Partial<DuplicateFile> = {}): DuplicateFile => ({
  root,
  path,
  name: path.split('/').pop()!,
  size: 100,
  mtime: 1000,
  ...extra,
});

describe('which copy to keep', () => {
  it('keeps the one the gallery shows, whatever else', () => {
    const shown = file('output', 'Latent/cut/x.mp4', {
      mtime: 9000,
      gallery: [{ generationId: 'g', title: 't' }],
    });
    expect(chooseKeeper([file('clips', 'x.mp4'), shown])).toBe(shown);
  });

  it('keeps an original over ComfyUI scratch and over Latent’s own copies', () => {
    const original = file('clips', 'walk.mp4', { mtime: 5000 });
    expect(chooseKeeper([file('temp', 'walk.mp4', { mtime: 1 }), original])).toBe(original);
    expect(chooseKeeper([file('input', 'latent-cut-abc.mp4', { mtime: 1 }), original])).toBe(
      original,
    );
    expect(chooseKeeper([file('input', 'latent_123_photo.png', { mtime: 1 }), original])).toBe(
      original,
    );
  });

  it('then the oldest, then the shortest path', () => {
    const old = file('photos', 'deep/in/here/a.png', { mtime: 10 });
    expect(chooseKeeper([file('photos', 'a.png', { mtime: 20 }), old])).toBe(old);
    const short = file('photos', 'a.png');
    expect(chooseKeeper([file('photos', 'copies/a.png'), short])).toBe(short);
    expect(chooseKeeper([])).toBeNull();
  });

  it('knows Latent’s copies by name, in the input folder only', () => {
    expect(isLatentCopy({ root: 'input', name: 'latent-favorite-1a2b.png' })).toBe(true);
    expect(isLatentCopy({ root: 'input', name: 'latent_1a2b_photo.png' })).toBe(true);
    // A workflow's own prefix, on a result: not a copy.
    expect(isLatentCopy({ root: 'output', name: 'Latent_00001_.png' })).toBe(false);
    expect(isLatentCopy({ root: 'input', name: 'Latent_x.png' })).toBe(false);
    expect(isLatentCopy({ root: 'input', name: 'latently.png' })).toBe(false);
  });
});

describe('what a removal does', () => {
  const groups: DuplicateGroup[] = [
    {
      hash: 'a',
      size: 100,
      files: [file('photos', 'a.png'), file('clips', 'b.png'), file('clips', 'c.png')],
    },
    { hash: 'b', size: 50, files: [file('photos', 'x.mp4'), file('input', 'latent-cut-1.mp4')] },
  ];

  it('counts the spare copies and the room they take', () => {
    expect(spareCopies(groups)).toBe(3);
    expect(spareBytes(groups)).toBe(250);
  });

  it('removes all but the chosen copy, naming it as the one kept', () => {
    const plan = removalPlan(groups, { a: 'clips/c.png' });
    expect(plan).toEqual([
      { root: 'photos', path: 'a.png', keep: { root: 'clips', path: 'c.png' } },
      { root: 'clips', path: 'b.png', keep: { root: 'clips', path: 'c.png' } },
      { root: 'input', path: 'latent-cut-1.mp4', keep: { root: 'photos', path: 'x.mp4' } },
    ]);
  });

  it('leaves skipped groups whole, and keeps the default when the choice is stale', () => {
    expect(removalPlan(groups, {}, new Set(['a'])).map(fileKey)).toEqual([
      'input/latent-cut-1.mp4',
    ]);
    expect(removalPlan(groups, { b: 'gone/away.mp4' })[2]!.keep).toEqual({
      root: 'photos',
      path: 'x.mp4',
    });
  });
});

describe('gallery files and scan files', () => {
  it('name the same file the same way, either direction', () => {
    expect(galleryFileKey({ filename: 'a.png', subfolder: 'Latent\\cut', type: 'output' })).toBe(
      'output/Latent/cut/a.png',
    );
    expect(galleryFileKey({ filename: 'a.png' })).toBe('output/a.png');
    expect(comfyRefOf({ root: 'output', path: 'Latent/cut/a.png' })).toEqual({
      filename: 'a.png',
      subfolder: 'Latent/cut',
      type: 'output',
    });
    expect(comfyRefOf({ root: 'input', path: 'a.png' })).toEqual({
      filename: 'a.png',
      subfolder: '',
      type: 'input',
    });
    expect(comfyRefOf({ root: 'clips', path: 'a.png' })).toBeNull();
  });
});
