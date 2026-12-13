import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

import {
  checkManifest,
  checkSources,
  MODULE_API_VERSION,
  MODULE_MANIFEST,
  type ModuleFolder,
  type ModuleInfo,
  type ModuleLogLine,
  type ModuleManifest,
  type ModuleProblem,
} from '@latent/shared';

import { readZip, stripCommonFolder, ZipError } from './zip.js';

/** Files looked at per module, at most: a module is a page, not a disk. */
const MAX_FILES = 2000;
/** Lines of log kept per module. */
const MAX_LOG = 500;
/** How often the folders are looked at again for new or changed modules. */
const POLL_MS = 3000;

interface Loaded {
  info: ModuleInfo;
  /** The folder its files are served from: the module folder, or the unpacked zip. */
  dir: string;
  manifest: ModuleManifest | null;
}

export interface RegistryOptions {
  /** Latent's own module folder, always looked at. */
  builtInFolder: string;
  /** Where zips are unpacked. Inside Latent's data, so it survives with it. */
  unpackDir: string;
  /** The folders added in Settings. */
  folders: () => string[];
  enabled: (id: string) => boolean;
  log?: (message: string) => void;
}

/**
 * The modules in the folders Latent is pointed at, kept up to date.
 *
 * A module is a subfolder with a `latent-module.json`, or a `.zip` of one
 * (unpacked into Latent's data folder, again whenever the zip changes). The
 * folders are looked at again every few seconds, so a module an AI has just
 * written appears without a restart, and its `version` changes when any of
 * its files do, which is what lets an open page reload itself while it is
 * being worked on. A module that cannot load is listed with its problems
 * rather than left out, because "why is it not there" is the first question.
 *
 * Pages are served from addresses signed with a secret made at startup, so
 * a module's files can be loaded by its sealed page — which carries no login
 * — and by nobody who was not handed the address by a signed-in Latent.
 */
export class ModuleRegistry {
  private readonly secret = randomBytes(32);
  private modules = new Map<string, Loaded>();
  private order: Loaded[] = [];
  private readonly logs = new Map<string, ModuleLogLine[]>();
  private timer: NodeJS.Timeout | null = null;
  private fingerprint = '';

  constructor(private readonly options: RegistryOptions) {}

  start(): void {
    this.scan();
    this.timer = setInterval(() => this.rescanIfChanged(), POLL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  folders(): ModuleFolder[] {
    const builtIn = this.options.builtInFolder;
    return [
      { path: builtIn, builtIn: true, exists: isDirectory(builtIn) },
      ...this.options
        .folders()
        .filter((path) => resolve(path) !== resolve(builtIn))
        .map((path) => ({ path, builtIn: false, exists: isDirectory(path) })),
    ];
  }

  list(): ModuleInfo[] {
    return this.order.map((loaded) => this.present(loaded));
  }

  get(id: string): ModuleInfo | null {
    const loaded = this.modules.get(id);
    return loaded ? this.present(loaded) : null;
  }

  /** A loaded, switched-on module's manifest: what may run. */
  active(id: string): ModuleManifest | null {
    const loaded = this.modules.get(id);
    if (!loaded?.manifest || !this.options.enabled(id)) return null;
    return loaded.manifest;
  }

  /** The signed address of a module's page. */
  pageUrl(id: string): string | null {
    const loaded = this.modules.get(id);
    if (!loaded?.manifest) return null;
    return `/modules/${id}/${this.sign(`module:${id}`)}/${loaded.manifest.entry ?? 'index.html'}`;
  }

  verifyModule(id: string, signature: string): boolean {
    return this.verify(`module:${id}`, signature);
  }

  /** A file of an active module, or null: never anything outside its folder. */
  file(id: string, path: string): string | null {
    const loaded = this.modules.get(id);
    if (!loaded?.manifest || !this.options.enabled(id)) return null;
    const target = resolve(loaded.dir, path.replace(/\\/g, '/'));
    if (target !== loaded.dir && !target.startsWith(loaded.dir + sep)) return null;
    try {
      const real = realpathSync(target);
      if (real !== loaded.dir && !real.startsWith(loaded.dir + sep)) return null;
      return statSync(real).isFile() ? real : null;
    } catch {
      return null;
    }
  }

  sign(text: string): string {
    return createHmac('sha256', this.secret).update(text).digest('base64url').slice(0, 32);
  }

  verify(text: string, signature: string): boolean {
    const expected = Buffer.from(this.sign(text));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  log(id: string, lines: Omit<ModuleLogLine, 'at'>[]): void {
    const list = this.logs.get(id) ?? [];
    const at = Date.now();
    for (const line of lines) {
      list.push({ at, level: line.level, text: line.text.slice(0, 4000) });
    }
    if (list.length > MAX_LOG) list.splice(0, list.length - MAX_LOG);
    this.logs.set(id, list);
  }

  readLog(id: string, since = 0): ModuleLogLine[] {
    return (this.logs.get(id) ?? []).filter((line) => line.at > since);
  }

  /**
   * Check a folder or zip that may not be loaded yet, for a developer: the
   * same checks a scan makes, without changing what is loaded.
   */
  checkPath(path: string): { info: ModuleInfo } | { error: string } {
    const absolute = resolve(path);
    const inside = this.folders().some(
      (folder) =>
        absolute === resolve(folder.path) || absolute.startsWith(resolve(folder.path) + sep),
    );
    if (!inside) {
      return { error: 'Only modules inside the module folders set in Latent can be checked.' };
    }
    if (!existsSync(absolute)) return { error: `There is nothing at ${absolute}.` };
    const loaded = absolute.toLowerCase().endsWith('.zip')
      ? this.loadZip(absolute, new Set())
      : this.loadFolder(absolute, absolute, 'folder', new Set());
    return { info: this.present(loaded) };
  }

  /** Look at every folder again, now. */
  scan(): ModuleInfo[] {
    const loaded: Loaded[] = [];
    const ids = new Set<string>();
    for (const folder of this.folders()) {
      if (!folder.exists) continue;
      let names: string[];
      try {
        names = readdirSync(folder.path).sort((a, b) => a.localeCompare(b));
      } catch {
        continue;
      }
      for (const name of names) {
        if (name.startsWith('.')) continue;
        const path = join(folder.path, name);
        if (name.toLowerCase().endsWith('.zip') && isFile(path)) {
          loaded.push(this.loadZip(path, ids));
        } else if (isDirectory(path) && existsSync(join(path, MODULE_MANIFEST))) {
          loaded.push(this.loadFolder(path, path, 'folder', ids));
        }
      }
    }
    this.order = loaded;
    this.modules = new Map(
      loaded.filter((entry) => entry.manifest).map((entry) => [entry.info.id, entry]),
    );
    this.fingerprint = this.currentFingerprint();
    return this.list();
  }

  private rescanIfChanged(): void {
    const now = this.currentFingerprint();
    if (now !== this.fingerprint) {
      this.scan();
      this.options.log?.('Modules changed on disk: looked at them again.');
    }
  }

  /** Sizes and times of everything a scan reads: cheap to compare every few seconds. */
  private currentFingerprint(): string {
    const hash = createHash('sha1');
    for (const folder of this.folders()) {
      hash.update(`${folder.path}\n`);
      if (!folder.exists) continue;
      let names: string[] = [];
      try {
        names = readdirSync(folder.path);
      } catch {
        continue;
      }
      for (const name of names.sort()) {
        const path = join(folder.path, name);
        if (isFile(path) && name.toLowerCase().endsWith('.zip')) hash.update(stamp(path));
        else if (isDirectory(path)) hash.update(treeStamp(path));
      }
    }
    return hash.digest('hex');
  }

  private loadZip(path: string, ids: Set<string>): Loaded {
    const problems: ModuleProblem[] = [];
    let dir = '';
    try {
      const data = readFileSync(path);
      const digest = createHash('sha1').update(data).digest('hex').slice(0, 12);
      const base = basename(path)
        .replace(/\.zip$/i, '')
        .replace(/[^\w.-]+/g, '_');
      dir = join(this.options.unpackDir, `${base}-${digest}`);
      if (!existsSync(join(dir, '.unpacked'))) {
        // Older unpackings of the same zip go: only the current one is kept.
        if (existsSync(this.options.unpackDir)) {
          for (const old of readdirSync(this.options.unpackDir)) {
            if (old.startsWith(`${base}-`)) {
              rmSync(join(this.options.unpackDir, old), { recursive: true, force: true });
            }
          }
        }
        const entries = stripCommonFolder(readZip(data));
        for (const entry of entries) {
          const target = join(dir, ...entry.name.split('/'));
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, entry.data);
        }
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, '.unpacked'), path);
      }
    } catch (error) {
      problems.push({
        level: 'error',
        message:
          error instanceof ZipError
            ? error.message
            : `The zip could not be unpacked: ${error instanceof Error ? error.message : String(error)}`,
      });
      return {
        dir: '',
        manifest: null,
        info: blank(path, 'zip', problems),
      };
    }
    return this.loadFolder(dir, path, 'zip', ids);
  }

  private loadFolder(
    dir: string,
    source: string,
    kind: 'folder' | 'zip',
    ids: Set<string>,
  ): Loaded {
    const realDir = safeReal(dir);
    const files = listFiles(realDir);
    const problems: ModuleProblem[] = [];
    let raw: unknown = null;
    try {
      raw = JSON.parse(readFileSync(join(realDir, MODULE_MANIFEST), 'utf8'));
    } catch (error) {
      problems.push({
        level: 'error',
        message: existsSync(join(realDir, MODULE_MANIFEST))
          ? `${MODULE_MANIFEST} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
          : `There is no ${MODULE_MANIFEST} at the top of the module.`,
      });
    }
    const checked = raw === null ? { manifest: null, problems: [] } : checkManifest(raw, files);
    problems.push(...checked.problems);
    let manifest = checked.manifest;

    if (manifest && ids.has(manifest.id)) {
      problems.push({
        level: 'error',
        message: `Another module already has the id "${manifest.id}". Give this one a different "id".`,
      });
      manifest = null;
    }
    if (manifest) {
      ids.add(manifest.id);
      problems.push(...checkSources(readSources(realDir, files)));
    }
    if (files.size >= MAX_FILES) {
      problems.push({
        level: 'warning',
        message: `The module has more than ${MAX_FILES} files; only the first ${MAX_FILES} were looked at.`,
      });
    }

    const id =
      manifest?.id ??
      (typeof (raw as { id?: unknown } | null)?.id === 'string'
        ? String((raw as { id: string }).id)
        : basename(source));
    return {
      dir: realDir,
      manifest,
      info: {
        id,
        source,
        sourceKind: kind,
        manifest,
        enabled: true,
        ok: manifest !== null,
        problems,
        version: treeStamp(realDir),
      },
    };
  }

  private present(loaded: Loaded): ModuleInfo {
    const enabled = this.options.enabled(loaded.info.id);
    const url = loaded.manifest ? this.pageUrl(loaded.info.id) : null;
    return { ...loaded.info, enabled, ...(url ? { url } : {}) };
  }
}

function blank(source: string, kind: 'folder' | 'zip', problems: ModuleProblem[]): ModuleInfo {
  return {
    id: basename(source),
    source,
    sourceKind: kind,
    manifest: null,
    enabled: true,
    ok: false,
    problems,
    version: '',
  };
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function safeReal(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function stamp(path: string): string {
  try {
    const info = statSync(path);
    return `${path}:${info.size}:${info.mtimeMs}\n`;
  } catch {
    return `${path}:gone\n`;
  }
}

/** A module's files, relative and with `/`; hidden files and folders left out. */
function listFiles(root: string): Set<string> {
  const files = new Set<string>();
  const walk = (dir: string) => {
    if (files.size >= MAX_FILES) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.add(relative(root, path).split(sep).join('/'));
      if (files.size >= MAX_FILES) return;
    }
  };
  walk(root);
  return files;
}

/** Changes whenever a file in the module does. */
function treeStamp(root: string): string {
  const hash = createHash('sha1');
  for (const file of [...listFiles(root)].sort()) hash.update(stamp(join(root, file)));
  return hash.digest('hex').slice(0, 16);
}

function readSources(root: string, files: Set<string>): { path: string; text: string }[] {
  const sources: { path: string; text: string }[] = [];
  for (const file of files) {
    if (!/\.(html?|m?js)$/i.test(file)) continue;
    try {
      const text = readFileSync(join(root, file), 'utf8');
      sources.push({ path: file, text: text.slice(0, 200_000) });
    } catch {
      // Unreadable: the page will say so when it fails to load.
    }
    if (sources.length >= 200) break;
  }
  return sources;
}

export { MODULE_API_VERSION };
