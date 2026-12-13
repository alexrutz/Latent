/**
 * latent-sdk.d.ts — what `window.latent` offers a module page.
 *
 * Load the bridge with `<script src="/modules/sdk/latent-sdk.js"></script>`,
 * then `await latent.ready()` before anything else. Every call returns a
 * Promise and rejects with an Error whose message says what went wrong —
 * including, when a permission is missing, which one to add to
 * latent-module.json.
 */

/** A file in the gallery, or one picked from a media folder. */
interface LatentFile {
  /** The gallery's id for it (gallery files only). */
  id?: number;
  name: string;
  kind: 'image' | 'video' | 'audio';
  /** The folder it is in on the ComfyUI machine: "output", "input", or one you added. */
  root: string;
  /** Its path inside that folder, with "/". */
  path: string;
  /** 0–5 stars (gallery files only). */
  rating?: number;
  /** The file itself, for <img src>, <video src> or fetch(). Signed: works for six hours. */
  url: string;
  /** A small picture of it (needs comfyllama on the ComfyUI machine). */
  thumbUrl: string;
}

/** One run: what was asked for and what came out. Also what a job is. */
interface LatentRun {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  error: string | null;
  /** Usually the prompt. */
  title: string;
  workflow: string;
  createdAt: number;
  completedAt: number | null;
  /** The settings it ran with, as shown in the gallery. */
  settings: { label: string; value: string }[];
  files: LatentFile[];
}

interface LatentWorkflowInput {
  /** The name to use in jobs.submit's `inputs`: "prompt", "seed", "steps", or the label in snake_case. */
  name: string;
  /** The raw ComfyUI id, which also works as an input name. */
  id: string;
  label: string;
  role: string;
  type: string;
  /** The value used when the input is not given: the form's last one. */
  default: unknown;
  options?: string[];
  min?: number;
  max?: number;
}

interface LatentWorkflow {
  id: string;
  name: string;
  inputs: LatentWorkflowInput[];
}

interface LatentContext {
  moduleId: string;
  version: string;
  apiVersion: number;
  /** Set when the module was opened from a viewer action: that action's id. */
  action: string | null;
  /** The run the viewer was showing (viewer actions only). */
  run: string | null;
  /** The file the viewer was showing (viewer actions only). */
  file: LatentFile | null;
  /** Latent's colours as CSS variables, already applied to the page. */
  theme: Record<string, string>;
}

interface LatentSdk {
  /** Resolves once Latent has answered. Always `await latent.ready()` first. */
  ready(): Promise<LatentContext>;
  context(): LatentContext | null;

  /** Needs "gallery:read" (and "gallery:write" for rate). */
  gallery: {
    /** Newest first. Pass `cursor: nextCursor` for the next page. */
    list(options?: {
      limit?: number;
      cursor?: string;
      kind?: 'video';
    }): Promise<{ items: LatentRun[]; nextCursor: string | null }>;
    get(id: string): Promise<LatentRun>;
    /** 0–5 stars; `file` is the file's id or name (the first file when left out). */
    rate(id: string, rating: number, file?: number | string): Promise<LatentRun>;
  };

  /** Needs "generate". */
  workflows: {
    list(): Promise<LatentWorkflow[]>;
  };

  /** Needs "generate". A job is a gallery run: `jobs.get` returns the same shape. */
  jobs: {
    /**
     * Queue runs on a workflow (by name or id). `inputs` by friendly name
     * (`{ prompt: "a cat", steps: 8 }`) or raw id; anything not given keeps the
     * form's last value. `count` makes several runs (at most 16); `seed: "keep"`
     * keeps the seed instead of drawing a new one per run.
     */
    submit(options: {
      workflow: string;
      inputs?: Record<string, unknown>;
      count?: number;
      seed?: 'random' | 'keep';
    }): Promise<{ jobs: string[]; warning?: string }>;
    get(id: string): Promise<LatentRun>;
    /** Polls until the job is completed, failed or cancelled. */
    wait(
      id: string,
      options?: { interval?: number; timeout?: number; onUpdate?: (job: LatentRun) => void },
    ): Promise<LatentRun>;
  };

  /** Needs "media:read". */
  files: {
    /** Signed addresses for "root/path" references from a media folder. */
    sign(references: string[]): Promise<(LatentFile | { reference: string; error: string })[]>;
  };

  /** Needs "media:read". Latent's own folder browser. */
  media: {
    pick(options?: {
      kind?: 'image' | 'video' | 'audio';
    }): Promise<{ reference: string; url: string; thumbUrl: string } | null>;
  };

  /** Always allowed: the module's own values, kept in Latent (20 MB in all, 1 MB each). */
  storage: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<true>;
    remove(key: string): Promise<boolean>;
    keys(): Promise<string[]>;
  };

  /** Needs "llm": one question to the model server Latent is connected to. */
  llm: {
    ask(prompt: string, options?: { system?: string; maxTokens?: number }): Promise<string>;
  };

  /** Always allowed. Drawn by Latent, not by the module. */
  ui: {
    toast(message: string): Promise<true>;
    /** Resolves true for OK, false for Cancel. Ask before doing anything that cannot be undone. */
    confirm(message: string): Promise<boolean>;
    /** Go to one of Latent's screens, like "/gallery". */
    open(path: string): Promise<true>;
  };

  /** A line in the module's log (Settings → Modules → Log, and GET /api/v1/modules/<id>/log). */
  log(...values: unknown[]): Promise<true>;
}

declare const latent: LatentSdk;
interface Window {
  latent: LatentSdk;
}
