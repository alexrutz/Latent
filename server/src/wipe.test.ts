import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { Archive } from './archive.js';
import { Store } from './db.js';
import { isThisMachine, wipeMedia, wipeSummary } from './wipe.js';

/*
 * Deleting everything generated: the records, the copies kept here, and
 * ComfyUI's own files where they are on this disk — but not favourites unless
 * asked, not an imported library, and not a run still rendering.
 */
describe('wiping all generated media', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const setUp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'latent-wipe-'));
    dirs.push(dir);
    const store = new Store(join(dir, 'test.db'));
    const output = join(dir, 'ComfyUI', 'output');
    mkdirSync(join(output, 'monday'), { recursive: true });
    const forgotten: number[] = [];
    const archive = { forget: async (id: number) => void forgotten.push(id) } as unknown as Archive;

    const run = (id: string, status: 'completed' | 'running' | 'failed', files: string[]) => {
      store.insertGeneration({
        id,
        promptId: `p-${id}`,
        workflowId: null,
        workflowName: 'H3',
        title: id,
        values: {},
        seeds: {},
      });
      store.setGenerationStatus(`p-${id}`, status);
      store.addImages(
        `p-${id}`,
        '9',
        files.map((file) => {
          const cut = file.lastIndexOf('/');
          return {
            filename: file.slice(cut + 1),
            subfolder: cut >= 0 ? file.slice(0, cut) : '',
            type: 'output',
          };
        }),
      );
      for (const file of files) writeFileSync(join(output, file), 'png');
    };
    return { store, output, archive, forgotten, run };
  };

  it('takes every finished run and ComfyUI’s files with it, and keeps a favourite', async () => {
    const { store, output, archive, run } = setUp();
    run('a', 'completed', ['a1.png', 'monday/a2.png']);
    run('b', 'completed', ['b1.png', 'b2.png']);
    run('broken', 'failed', []);
    run('rendering', 'running', []);
    const favourite = store.getGeneration('b')!.images[0]!;
    store.insertFavorite({
      id: 'fav',
      imageId: store.findImage(favourite, 'b')!.id,
      generationId: 'b',
      workflowId: null,
      title: 'keeper',
      note: null,
      values: {},
      image: favourite,
    });

    expect(wipeSummary(store, output)).toMatchObject({
      runs: 2,
      pictures: 4,
      empty: 1,
      favorites: 1,
    });
    const result = await wipeMedia(store, archive, output, {
      keepFavorites: true,
      comfyFiles: true,
    });

    // `b` keeps its favourite, so only `a` went whole; the failed run had nothing.
    expect(result).toEqual({
      runs: 1,
      pictures: 3,
      empty: 1,
      imported: 0,
      comfyFiles: 3,
      favorites: 0,
    });
    expect(store.getGeneration('a')).toBeNull();
    expect(store.getGeneration('broken')).toBeNull();
    // The favourite's run keeps the favourite, and only it.
    expect(store.getGeneration('b')!.images.map((image) => image.filename)).toEqual(['b1.png']);
    expect(existsSync(join(output, 'b1.png'))).toBe(true);
    expect(existsSync(join(output, 'monday', 'a2.png'))).toBe(false);
    expect(store.getFavorite('fav')?.image?.filename).toBe('b1.png');
    // Still rendering: left to finish.
    expect(store.getGeneration('rendering')).not.toBeNull();
  });

  it('takes the favourites too when asked, and leaves ComfyUI’s files when not', async () => {
    const { store, output, archive, run } = setUp();
    run('a', 'completed', ['a1.png']);
    store.insertFavorite({
      id: 'fav',
      imageId: store.findImage(store.getGeneration('a')!.images[0]!, 'a')!.id,
      generationId: 'a',
      workflowId: null,
      title: 'keeper',
      note: null,
      values: {},
      image: null,
    });
    const result = await wipeMedia(store, archive, output, {
      keepFavorites: false,
      comfyFiles: false,
    });
    expect(result).toMatchObject({ runs: 1, pictures: 1, comfyFiles: 0, favorites: 1 });
    expect(store.getFavorite('fav')).toBeNull();
    expect(existsSync(join(output, 'a1.png'))).toBe(true);
  });

  it('never deletes outside ComfyUI’s output folder', async () => {
    const { store, output, archive } = setUp();
    const outside = join(output, '..', 'precious.png');
    writeFileSync(outside, 'mine');
    store.insertGeneration({
      id: 'sneaky',
      promptId: 'p-sneaky',
      workflowId: null,
      workflowName: 'H3',
      title: 'sneaky',
      values: {},
      seeds: {},
    });
    store.setGenerationStatus('p-sneaky', 'completed');
    store.addImages('p-sneaky', '9', [
      { filename: 'precious.png', subfolder: '..', type: 'output' },
    ]);
    const result = await wipeMedia(store, archive, output, {
      keepFavorites: true,
      comfyFiles: true,
    });
    expect(result.comfyFiles).toBe(0);
    expect(existsSync(outside)).toBe(true);
  });

  it('leaves an imported folder alone', async () => {
    const { store, output, archive } = setUp();
    store.insertImportedImage({
      generationId: 'imported',
      promptId: 'import-1',
      title: 'holiday',
      filename: 'holiday.png',
      subfolder: '',
      modifiedAt: 1,
    });
    expect(wipeSummary(store, output)).toMatchObject({ runs: 0, pictures: 0, imported: 1 });
    await wipeMedia(store, archive, output, { keepFavorites: false, comfyFiles: true });
    expect(store.getGeneration('imported')).not.toBeNull();
  });

  it('takes the imported copies when asked, not the files they came from', async () => {
    const { store, output, archive, forgotten, run } = setUp();
    run('made', 'completed', ['made.png']);
    const imported = ['holiday', 'keeper'].map((name) => {
      // Imported from ComfyUI's own output folder, where the original still is.
      writeFileSync(join(output, `${name}.png`), 'original');
      return store.insertImportedImage({
        generationId: name,
        promptId: `import:${name}.png`,
        title: name,
        filename: `${name}.png`,
        subfolder: '',
        modifiedAt: 1,
      });
    });
    store.insertFavorite({
      id: 'fav',
      imageId: imported[1]!,
      generationId: 'keeper',
      workflowId: null,
      title: 'keeper',
      note: null,
      values: {},
      image: store.getGeneration('keeper')!.images[0]!,
    });

    const result = await wipeMedia(store, archive, output, {
      keepFavorites: true,
      comfyFiles: true,
      imported: true,
    });
    expect(result).toEqual({
      runs: 1,
      pictures: 1,
      empty: 0,
      imported: 1,
      comfyFiles: 1,
      favorites: 0,
    });
    expect(store.getGeneration('holiday')).toBeNull();
    expect(forgotten).toContain(imported[0]);
    expect(existsSync(join(output, 'holiday.png'))).toBe(true);
    // A favourite is kept, imported or not.
    expect(store.getGeneration('keeper')).not.toBeNull();
  });
});

describe('whether ComfyUI is on this machine', () => {
  it('is for a loopback address, and not for another host', () => {
    expect(isThisMachine('http://127.0.0.1:8188')).toBe(true);
    expect(isThisMachine('http://localhost:8188')).toBe(true);
    expect(isThisMachine('http://[::1]:8188')).toBe(true);
    expect(isThisMachine('https://ssh7.vast.ai:41234')).toBe(false);
    expect(isThisMachine('not a url')).toBe(false);
  });
});
