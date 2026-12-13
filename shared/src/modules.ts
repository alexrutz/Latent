import type { ParamField } from './paramTypes.js';

/**
 * Modules: screens written outside Latent — by you, or by an AI working for
 * you — that Latent loads from folders and zips you point it at.
 *
 * A module is a folder with a `latent-module.json` and a web page. The page
 * runs in a sealed frame (no access to Latent's login or keys) and reaches
 * Latent through a small bridge, `latent-sdk.js`, whose every call is checked
 * against the permissions the manifest asked for. This file is the contract:
 * what a manifest may say, what the permissions mean, and the checker that
 * explains a broken module in sentences an AI can act on.
 */

/** The version of the module contract. A module says which one it was written for. */
export const MODULE_API_VERSION = 1;

/** The file that makes a folder a module. */
export const MODULE_MANIFEST = 'latent-module.json';

/** What a module may ask to do. */
export type ModulePermission = 'gallery:read' | 'gallery:write' | 'generate' | 'media:read' | 'llm';

/**
 * What an API key may do beyond a module's permissions: `modules` is the
 * developer's — list, check and reload modules, read their logs, read the kit.
 */
export type ApiScope = ModulePermission | 'modules';

export const MODULE_PERMISSIONS: { value: ModulePermission; label: string; detail: string }[] = [
  {
    value: 'gallery:read',
    label: 'Read the gallery',
    detail: 'See your runs, their settings and their pictures, videos and sounds.',
  },
  {
    value: 'gallery:write',
    label: 'Change the gallery',
    detail: 'Rate runs and mark them to keep.',
  },
  {
    value: 'generate',
    label: 'Generate',
    detail: 'See your workflows and queue runs on them.',
  },
  {
    value: 'media:read',
    label: 'Read media folders',
    detail: 'Open files in the folders ComfyUI’s machine lets the browser read.',
  },
  {
    value: 'llm',
    label: 'Use the LLM',
    detail: 'Ask the connected model server questions.',
  },
];

export const API_SCOPES: { value: ApiScope; label: string }[] = [
  ...MODULE_PERMISSIONS.map(({ value, label }) => ({ value, label })),
  { value: 'modules', label: 'Develop modules (list, check, reload, read logs)' },
];

const PERMISSION_SET = new Set<string>(MODULE_PERMISSIONS.map((entry) => entry.value));
const SCOPE_SET = new Set<string>(API_SCOPES.map((entry) => entry.value));

export function isModulePermission(value: unknown): value is ModulePermission {
  return typeof value === 'string' && PERMISSION_SET.has(value);
}

export function isApiScope(value: unknown): value is ApiScope {
  return typeof value === 'string' && SCOPE_SET.has(value);
}

export type ModuleMediaKind = 'image' | 'video' | 'audio';

/** A button in the viewer that opens the module with the file being looked at. */
export interface ModuleViewerAction {
  /** Unique within the module; handed to the module as `context().action`. */
  id: string;
  label: string;
  /** Which files it is offered for. All three when absent. */
  kinds?: ModuleMediaKind[];
}

export interface ModuleManifest {
  /** Lower-case letters, digits and dashes; unique among your modules. */
  id: string;
  name: string;
  version: string;
  description?: string;
  /** One character (a symbol or an emoji) for the More list. */
  icon?: string;
  /** The module contract it was written for: `MODULE_API_VERSION` or older. */
  apiVersion: number;
  /** The page to open, relative to the module folder. `index.html` when absent. */
  entry?: string;
  permissions?: ModulePermission[];
  contributes?: {
    /** An entry under More. On unless `false`. */
    more?: boolean;
    viewerActions?: ModuleViewerAction[];
  };
}

/** One thing wrong with a module, said so that whoever wrote it can fix it. */
export interface ModuleProblem {
  level: 'error' | 'warning';
  message: string;
}

/** A module as Latent sees it: loaded or not, and why not. */
export interface ModuleInfo {
  id: string;
  /** Where it came from: the folder, or the zip it was unpacked from. */
  source: string;
  sourceKind: 'folder' | 'zip';
  manifest: ModuleManifest | null;
  enabled: boolean;
  /** Loaded with no errors. A module with only warnings loads. */
  ok: boolean;
  problems: ModuleProblem[];
  /** Changes whenever any of its files do: a host reloads its page on a change. */
  version: string;
  /** The signed address of its page, when it loaded. */
  url?: string;
}

export interface ModuleFolder {
  path: string;
  /** Latent's own folder next to its data: always there, cannot be removed. */
  builtIn: boolean;
  exists: boolean;
}

export interface ModulesResponse {
  folders: ModuleFolder[];
  modules: ModuleInfo[];
  apiVersion: number;
}

/** A line a module wrote with `latent.log`, or an error it threw. */
export interface ModuleLogLine {
  at: number;
  level: 'info' | 'warn' | 'error';
  text: string;
}

export interface ApiKeyInfo {
  id: string;
  name: string;
  scopes: ApiScope[];
  createdAt: number;
  lastUsedAt: number | null;
  /** The first characters, so two keys can be told apart. */
  prefix: string;
}

export interface CreatedApiKey extends ApiKeyInfo {
  /** The whole key. Shown once, never stored. */
  key: string;
}

/** The prefix every Latent API key starts with. */
export const API_KEY_PREFIX = 'lat_';

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SIMPLE_CHAR = /^.{1,2}$/u;

/**
 * Check a manifest, as parsed JSON, against the contract and the module's files.
 *
 * `files` are the module's files relative to its folder, with `/`. Every
 * problem is a sentence naming the field and what to do, because the most
 * likely reader is an AI that wrote the module and has to fix it.
 */
export function checkManifest(
  raw: unknown,
  files: ReadonlySet<string>,
  apiVersion: number = MODULE_API_VERSION,
): { manifest: ModuleManifest | null; problems: ModuleProblem[] } {
  const problems: ModuleProblem[] = [];
  const error = (message: string) => problems.push({ level: 'error', message });
  const warn = (message: string) => problems.push({ level: 'warning', message });

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    error(`${MODULE_MANIFEST} has to be a JSON object, like {"id": "my-module", …}.`);
    return { manifest: null, problems };
  }
  const value = raw as Record<string, unknown>;

  const id = value.id;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    error(
      '"id" has to be lower-case letters, digits and dashes, starting with a letter or digit, at most 40 characters — for example "photo-tagger".',
    );
  }
  if (typeof value.name !== 'string' || value.name.trim() === '') {
    error('"name" is missing: the name shown under More, like "Photo tagger".');
  } else if (value.name.length > 40) {
    warn('"name" is longer than 40 characters and will be cut short in the More list.');
  }
  if (typeof value.version !== 'string' || value.version.trim() === '') {
    error('"version" is missing: a text like "1.0.0".');
  }
  if (value.description !== undefined && typeof value.description !== 'string') {
    error('"description" has to be text.');
  }
  if (
    value.icon !== undefined &&
    (typeof value.icon !== 'string' || !SIMPLE_CHAR.test(value.icon))
  ) {
    warn('"icon" should be one character, a symbol or an emoji like "✎"; it is left out.');
  }

  const version = value.apiVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    error(
      `"apiVersion" is missing: write the number ${apiVersion}, the module contract this Latent speaks.`,
    );
  } else if (version > apiVersion) {
    error(
      `"apiVersion" is ${version}, but this Latent only knows module contract ${apiVersion}. Update Latent, or write the module for ${apiVersion}.`,
    );
  }

  const entry = value.entry === undefined ? 'index.html' : value.entry;
  if (typeof entry !== 'string' || entry.trim() === '') {
    error('"entry" has to be the page to open, relative to the module folder, like "index.html".');
  } else if (
    entry.startsWith('/') ||
    entry.split(/[\\/]/).includes('..') ||
    /^[a-z]+:/i.test(entry)
  ) {
    error(
      `"entry" ("${entry}") has to be a file inside the module folder, not a path out of it or an address.`,
    );
  } else if (!files.has(entry.replace(/\\/g, '/'))) {
    error(`"entry" names "${entry}", but there is no such file in the module folder.`);
  } else if (!/\.html?$/i.test(entry)) {
    error(`"entry" ("${entry}") has to be an HTML page.`);
  }

  const permissions: ModulePermission[] = [];
  if (value.permissions !== undefined) {
    if (!Array.isArray(value.permissions)) {
      error('"permissions" has to be a list, like ["gallery:read", "generate"].');
    } else {
      for (const permission of value.permissions) {
        if (isModulePermission(permission)) {
          if (!permissions.includes(permission)) permissions.push(permission);
        } else {
          error(
            `"permissions" lists ${JSON.stringify(permission)}, which is not one of: ${MODULE_PERMISSIONS.map((entry) => entry.value).join(', ')}.`,
          );
        }
      }
    }
  }

  const contributes: ModuleManifest['contributes'] = {};
  if (value.contributes !== undefined) {
    const raw = value.contributes as Record<string, unknown> | null;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      error('"contributes" has to be an object, like {"more": true}.');
    } else {
      if (raw.more !== undefined) {
        if (typeof raw.more !== 'boolean') error('"contributes.more" has to be true or false.');
        else contributes.more = raw.more;
      }
      if (raw.viewerActions !== undefined) {
        if (!Array.isArray(raw.viewerActions)) {
          error('"contributes.viewerActions" has to be a list of {"id", "label", "kinds"}.');
        } else {
          const seen = new Set<string>();
          contributes.viewerActions = [];
          raw.viewerActions.forEach((action: unknown, index: number) => {
            const item = action as Record<string, unknown> | null;
            const where = `"contributes.viewerActions[${index}]"`;
            if (typeof item?.id !== 'string' || !ID_PATTERN.test(item.id)) {
              error(`${where} needs an "id" of lower-case letters, digits and dashes.`);
              return;
            }
            if (seen.has(item.id)) {
              error(`${where} repeats the id "${item.id}"; each action needs its own.`);
              return;
            }
            seen.add(item.id);
            if (typeof item.label !== 'string' || item.label.trim() === '') {
              error(`${where} needs a "label", the text on the button.`);
              return;
            }
            let kinds: ModuleMediaKind[] | undefined;
            if (item.kinds !== undefined) {
              const allowed = ['image', 'video', 'audio'];
              if (
                !Array.isArray(item.kinds) ||
                item.kinds.some((kind) => typeof kind !== 'string' || !allowed.includes(kind))
              ) {
                error(`${where} "kinds" has to be a list of "image", "video" and "audio".`);
                return;
              }
              kinds = item.kinds as ModuleMediaKind[];
            }
            contributes.viewerActions!.push({
              id: item.id,
              label: item.label.trim(),
              ...(kinds ? { kinds } : {}),
            });
          });
        }
      }
      if (contributes.viewerActions?.length && !permissions.includes('gallery:read')) {
        warn(
          'The module adds viewer actions but does not ask for "gallery:read", so it cannot open the file it is handed. Add "gallery:read" to "permissions".',
        );
      }
    }
  }

  if (problems.some((problem) => problem.level === 'error')) {
    return { manifest: null, problems };
  }
  const manifest: ModuleManifest = {
    id: id as string,
    name: (value.name as string).trim(),
    version: (value.version as string).trim(),
    ...(typeof value.description === 'string' ? { description: value.description.trim() } : {}),
    ...(typeof value.icon === 'string' && SIMPLE_CHAR.test(value.icon) ? { icon: value.icon } : {}),
    apiVersion: version as number,
    entry: (entry as string).replace(/\\/g, '/'),
    permissions,
    contributes,
  };
  return { manifest, problems };
}

/**
 * Warnings about what a module's files do, from their text.
 *
 * A module's page may load only its own files: it runs without network
 * access to anywhere else, so a library pulled from a CDN simply does not
 * load. Saying so here saves a confused round of "the page is blank".
 */
export function checkSources(sources: { path: string; text: string }[]): ModuleProblem[] {
  const problems: ModuleProblem[] = [];
  for (const { path, text } of sources) {
    const remote =
      /(?:src|href)\s*=\s*["']https?:\/\/[^"']+["']|import\s[^;]*?["']https?:\/\/[^"']+["']|from\s+["']https?:\/\/[^"']+["']/i.exec(
        text,
      );
    if (remote) {
      problems.push({
        level: 'warning',
        message: `${path} loads something from the internet (${remote[0].slice(0, 80)}). Module pages cannot reach the internet: copy the library into the module folder and load it from there.`,
      });
    }
    if (/\bfetch\s*\(\s*["'`]\/api\//.test(text) || /XMLHttpRequest/.test(text)) {
      problems.push({
        level: 'warning',
        message: `${path} calls Latent's API directly. A module page is signed out: use the latent-sdk.js calls (latent.gallery.list(), latent.jobs.submit(), …) instead.`,
      });
    }
  }
  return problems;
}

/* ------------------------------------------------------------------ */
/* Workflows under friendly names                                      */
/* ------------------------------------------------------------------ */

/** Names a role already gives a field, so a script says `prompt`, not `6.text`. */
const ROLE_NAMES: Partial<Record<ParamField['role'], string>> = {
  prompt: 'prompt',
  negative_prompt: 'negative_prompt',
  seed: 'seed',
  steps: 'steps',
  cfg: 'cfg',
  width: 'width',
  height: 'height',
  sampler: 'sampler',
  scheduler: 'scheduler',
  batch_size: 'batch_size',
  length: 'length',
  frame_rate: 'frame_rate',
  seconds: 'seconds',
  image_input: 'image',
  folder_image: 'image',
  aspect_ratio: 'aspect_ratio',
  megapixels: 'megapixels',
  denoise: 'denoise',
};

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'field'
  );
}

/**
 * A short, stable name for every field: its role where it has one (`prompt`,
 * `seed`, `steps`…), else its label in snake case. The first field of a role
 * gets the plain name; a second `prompt` becomes `prompt_2`. Raw ids
 * (`6.text`) keep working beside these, for anything unnamed.
 */
export function friendlyFieldNames(fields: ParamField[]): Map<string, string> {
  const names = new Map<string, string>();
  const used = new Set<string>();
  const take = (field: ParamField, base: string) => {
    let name = base;
    let n = 2;
    while (used.has(name)) name = `${base}_${n++}`;
    used.add(name);
    names.set(field.id, name);
  };
  // Roles first, so `prompt` goes to the prompt and not to a field labelled "Prompt".
  for (const field of fields) {
    const role = ROLE_NAMES[field.role];
    if (role) take(field, role);
  }
  for (const field of fields) {
    if (!names.has(field.id)) take(field, slug(field.label));
  }
  return names;
}

/**
 * Inputs given by friendly name or raw id, as field values; or what is wrong.
 */
export function resolveInputs(
  fields: ParamField[],
  inputs: Record<string, unknown>,
): { values: Record<string, unknown> } | { error: string } {
  const names = friendlyFieldNames(fields);
  const byName = new Map([...names].map(([id, name]) => [name, id]));
  const ids = new Set(fields.map((field) => field.id));
  const values: Record<string, unknown> = {};
  const unknown: string[] = [];
  for (const [key, value] of Object.entries(inputs)) {
    const id = byName.get(key) ?? (ids.has(key) ? key : null);
    if (!id) unknown.push(key);
    else values[id] = value;
  }
  if (unknown.length > 0) {
    return {
      error: `This workflow has no input called ${unknown.map((name) => `"${name}"`).join(', ')}. It has: ${[...byName.keys()].join(', ')}.`,
    };
  }
  return { values };
}
