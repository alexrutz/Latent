/**
 * Identical files: what a scan found, and which copy of each to keep.
 *
 * The scan and the removal happen in comfyllama, on the machine the files
 * are on (see its `duplicates.py`). This is what Latent adds on top: which
 * copy is worth keeping when nobody has said, and what a removal will free.
 */

export type DuplicateKind = 'image' | 'video' | 'audio';

export const DUPLICATE_KINDS: { value: DuplicateKind; label: string }[] = [
  { value: 'image', label: 'Pictures' },
  { value: 'video', label: 'Videos' },
  { value: 'audio', label: 'Sounds' },
];

/** A run in the gallery that shows a file. */
export interface DuplicateUse {
  generationId: string;
  title: string;
}

export interface DuplicateFile {
  /** The browsable folder it is in, by key (`output`, `input`, or an extra one). */
  root: string;
  /** Relative to that folder, with `/`. */
  path: string;
  name: string;
  size: number;
  /** Seconds since the epoch. */
  mtime: number;
  /** Gallery runs that show this very file, filled in by Latent. */
  gallery?: DuplicateUse[];
}

export interface DuplicateGroup {
  /** The content's fingerprint: every file in the group has it. */
  hash: string;
  size: number;
  files: DuplicateFile[];
}

export interface DuplicateScanResult {
  roots: string[];
  kinds: string[];
  /** Files looked at. */
  scanned: number;
  /** More files than one scan looks at; the rest were not compared. */
  truncated: boolean;
  /** Cancelled part way: the groups are what was found until then. */
  stopped: boolean;
  groups: DuplicateGroup[];
  seconds: number;
}

export interface DuplicateScanStatus {
  state: 'idle' | 'running' | 'done' | 'cancelled' | 'failed';
  /** `walk` counts files found, `compare` counts bytes read. */
  stage?: 'walk' | 'compare';
  done?: number;
  total?: number;
  result?: DuplicateScanResult;
  error?: string;
}

export interface DuplicateScanRequest {
  /** Folder keys; all but `temp` when absent. */
  roots?: string[];
  kinds?: DuplicateKind[];
}

/** One spare copy to remove, and the identical copy that stays. */
export interface RemoveCopy {
  root: string;
  path: string;
  keep: { root: string; path: string };
}

export interface RemoveCopiesResult {
  removed: { root: string; path: string }[];
  /** Not removed, with why: changed since the scan, gone, or the last copy. */
  skipped: { root: string; path: string; reason: string }[];
  /** Gallery pictures now shown from the copy that was kept. */
  galleryMoved: number;
  error?: string;
}

/** A file's identity as one string. */
export function fileKey(file: { root: string; path: string }): string {
  return `${file.root}/${file.path}`;
}

/**
 * A copy Latent made to hand ComfyUI something: the cutter's, a picker upload.
 *
 * Those only ever go into ComfyUI's input folder, always named in lower case
 * (`latent_…`, `latent-cut-…`). An output named `Latent_00001_.png` by a
 * workflow's prefix is a result, not a copy.
 */
export function isLatentCopy(file: { root: string; name: string }): boolean {
  return file.root === 'input' && /^latent[-_]/.test(file.name);
}

/**
 * The copy to keep when nobody chose: the one most likely to be the original.
 *
 * In order: one the gallery shows (so no run loses its picture), one not in
 * ComfyUI's scratch folder, one not a copy Latent made itself, the oldest,
 * and then the shortest path, which is usually the one not tucked away in a
 * folder of copies. Ties keep the order the scan gave.
 */
export function chooseKeeper(files: DuplicateFile[]): DuplicateFile | null {
  if (files.length === 0) return null;
  const score = (file: DuplicateFile): number[] => [
    (file.gallery?.length ?? 0) > 0 ? 0 : 1,
    file.root === 'temp' ? 1 : 0,
    isLatentCopy(file) ? 1 : 0,
    file.mtime,
    file.path.length,
  ];
  return files
    .map((file, index) => ({ file, index, score: score(file) }))
    .sort((a, b) => {
      for (let i = 0; i < a.score.length; i++) {
        const difference = a.score[i]! - b.score[i]!;
        if (difference !== 0) return difference;
      }
      return a.index - b.index;
    })[0]!.file;
}

/** Bytes the spare copies take: every copy but one, in every group. */
export function spareBytes(groups: DuplicateGroup[]): number {
  return groups.reduce((total, group) => total + group.size * (group.files.length - 1), 0);
}

/** How many spare copies there are. */
export function spareCopies(groups: DuplicateGroup[]): number {
  return groups.reduce((total, group) => total + group.files.length - 1, 0);
}

/**
 * The removals that leave exactly the chosen copy of each group.
 *
 * `keepers` maps a group's hash to the key of the file to keep; a group with
 * no choice keeps `chooseKeeper`'s. Groups in `skip` are left whole.
 */
export function removalPlan(
  groups: DuplicateGroup[],
  keepers: Record<string, string> = {},
  skip: ReadonlySet<string> = new Set(),
): RemoveCopy[] {
  const plan: RemoveCopy[] = [];
  for (const group of groups) {
    if (skip.has(group.hash) || group.files.length < 2) continue;
    const chosen =
      group.files.find((file) => fileKey(file) === keepers[group.hash]) ??
      chooseKeeper(group.files)!;
    for (const file of group.files) {
      if (file === chosen) continue;
      plan.push({
        root: file.root,
        path: file.path,
        keep: { root: chosen.root, path: chosen.path },
      });
    }
  }
  return plan;
}

/** A gallery file's folder and path, as a scan names it: output, input and temp only. */
export function galleryFileKey(image: {
  filename: string;
  subfolder?: string;
  type?: string;
}): string {
  const root = image.type ?? 'output';
  const subfolder = (image.subfolder ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return `${root}/${subfolder ? `${subfolder}/` : ''}${image.filename}`;
}

/** Back from a scan's `root` and `path` to how ComfyUI names the file. */
export function comfyRefOf(file: {
  root: string;
  path: string;
}): { filename: string; subfolder: string; type: 'output' | 'input' | 'temp' } | null {
  if (file.root !== 'output' && file.root !== 'input' && file.root !== 'temp') return null;
  const cut = file.path.lastIndexOf('/');
  return {
    filename: cut < 0 ? file.path : file.path.slice(cut + 1),
    subfolder: cut < 0 ? '' : file.path.slice(0, cut),
    type: file.root,
  };
}
