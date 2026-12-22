import { rm } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { resolve, sep } from 'node:path';

import type { WipeResult, WipeSummary } from '@latent/shared';

import type { Archive } from './archive.js';
import type { Store } from './db.js';

/**
 * Deleting everything Latent has generated, in one go.
 *
 * What the gallery's Delete does for one run, done for all of them: the
 * record, the copy kept on this machine and its thumbnail — and, where
 * ComfyUI runs on this machine and its folder is known, the file ComfyUI
 * wrote. Studies' shots and failed runs go too. Not touched: runs still queued
 * or rendering. Only when asked: imported folders, which are a library rather
 * than something made here, and of which only Latent's copies go, never the
 * folder's own files; and favourites — the pictures somebody chose to keep. A
 * run with a favourite in it keeps that picture and loses the rest.
 */

export interface WipeOptions {
  keepFavorites: boolean;
  /** Also delete the files in ComfyUI's output folder. Only where it is reachable. */
  comfyFiles: boolean;
  /** Also delete what was imported from folders: the copies, not the folders. */
  imported?: boolean;
}

/** What a wipe would take, for the question asked before it. */
export function wipeSummary(store: Store, comfyOutput: string | null): WipeSummary {
  const runs = store.listWipeable();
  const withMedia = runs.filter((run) => run.images.length > 0);
  return {
    runs: withMedia.length,
    pictures: withMedia.reduce((total, run) => total + run.images.length, 0),
    empty: runs.length - withMedia.length,
    imported: store.listWipeable(true).reduce((total, run) => total + run.images.length, 0),
    favorites: store.listFavorites().length,
    comfyOutput,
  };
}

export async function wipeMedia(
  store: Store,
  archive: Archive,
  comfyOutput: string | null,
  options: WipeOptions,
): Promise<WipeResult> {
  const kept = options.keepFavorites ? store.favoriteImageIds() : new Set<number>();
  const result: WipeResult = {
    runs: 0,
    pictures: 0,
    empty: 0,
    imported: 0,
    comfyFiles: 0,
    favorites: 0,
  };

  const generated = store.listWipeable().map((run) => ({ run, imported: false }));
  const library = options.imported
    ? store.listWipeable(true).map((run) => ({ run, imported: true }))
    : [];
  for (const { run, imported } of [...generated, ...library]) {
    let left = 0;
    for (const image of run.images) {
      const row = store.findImage(image, run.id);
      if (row && kept.has(row.id)) {
        left += 1;
        continue;
      }
      if (row) await archive.forget(row.id, row);
      if (options.comfyFiles && comfyOutput && image.type === 'output') {
        if (await removeInside(comfyOutput, image.subfolder ?? '', image.filename)) {
          result.comfyFiles += 1;
        }
      }
      if (row) store.deleteImage(row.id);
      if (imported) result.imported += 1;
      else result.pictures += 1;
    }
    if (left === 0) {
      store.deleteGeneration(run.id);
      if (imported) continue;
      if (run.images.length > 0) result.runs += 1;
      else result.empty += 1;
    }
  }

  if (!options.keepFavorites) result.favorites = store.deleteAllFavorites();
  return result;
}

/** Remove `root/subfolder/filename`, refusing anything that would leave `root`. */
async function removeInside(root: string, subfolder: string, filename: string): Promise<boolean> {
  const base = resolve(root);
  const target = resolve(base, subfolder, filename);
  if (!target.startsWith(base + sep)) return false;
  try {
    await rm(target);
    return true;
  } catch {
    // Already gone, or never on this disk: nothing to remove.
    return false;
  }
}

/**
 * Whether a ComfyUI address is this machine.
 *
 * Only then is a ComfyUI folder set in Settings the folder that ComfyUI writes
 * to. Connected to a rented GPU, the local folder is another install's, and a
 * file there with the same name — `ComfyUI_00001_.png` is everybody's first
 * picture — is not the one being deleted.
 */
export function isThisMachine(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return false;
  }
  if (host === 'localhost' || host === '::1' || host.startsWith('127.')) return true;
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.address.toLowerCase() === host) return true;
    }
  }
  return false;
}
