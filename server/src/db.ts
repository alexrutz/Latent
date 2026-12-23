import { createHash, randomBytes, randomUUID } from 'node:crypto';

import Database from 'better-sqlite3';

import type {
  GallerySort,
  AppSettings,
  ArchiveStats,
  ChatConversation,
  ChatConversationDetail,
  ChatMessage,
  ChatRun,
  ChatToolResult,
  ComfyImageRef,
  ConnectionAuthMode,
  ConnectionInput,
  ConnectionKind,
  ConnectionSummary,
  EditOrigin,
  FieldOverrides,
  GenerationRecord,
  GenerationStatus,
  ParamSchema,
  Favorite,
  FavoriteIndexEntry,
  FavoritePage,
  FavoriteSort,
  FormLayout,
  GenerationImage,
  MediaKind,
  CivitaiInfo,
  ModelFolder,
  ModelNote,
  ParamSummaryItem,
  ParamValues,
  PromptBlock,
  PromptBlockInput,
  ServiceConfig,
  StudyDetail,
  StudyRating,
  StudySamplingName,
  StudyShot,
  StudyShotStatus,
  StudyStatus,
  StudySummary,
  SystemPrompt,
  SystemPromptInput,
  TextOutput,
  TileSpan,
  VariationPreset,
  WorkflowDetail,
  WorkflowPreset,
  WorkflowSummary,
} from '@latent/shared';
import type {
  ApiWorkflow,
  ChatKind,
  RandomPromptConfig,
  Script,
  ScriptSummary,
  VideoChat,
} from '@latent/shared';
import {
  emptyVideoChat,
  API_KEY_PREFIX,
  isApiScope,
  type ApiKeyInfo,
  type ApiScope,
  type CreatedApiKey,
  DEFAULT_RANDOM_PROMPT_CONFIG,
  DEFAULT_WANDER_DRAW,
  currentValues,
  defaultSampling,
  definitionFor,
  DEFAULT_FAVORITE_PREVIEW_EVERY,
  DEFAULT_GALLERY_PREVIEW_EVERY,
  IDLE_RUN,
  LIVE_PREVIEW_METHODS,
  mediaKindOf,
  normaliseRandomPromptConfig,
  summarizeScript,
  VIDEO_FILE_EXTENSIONS,
  withBypassSwitches,
  withFinishedText,
} from '@latent/shared';

import type { BlockState, UiState, WorkflowUiState } from './uiState.js';

/**
 * Ordered, append-only migrations.
 *
 * Each entry runs exactly once and then bumps `user_version`. Never edit a
 * migration that has shipped — add a new one. Migration 1 is written with
 * `IF NOT EXISTS` so a database created before this runner existed adopts it
 * without being rebuilt.
 */
const MIGRATIONS: string[] = [];

MIGRATIONS.push(`
CREATE TABLE IF NOT EXISTS workflows (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  graph_json       TEXT NOT NULL,
  schema_json      TEXT NOT NULL,
  overrides_json   TEXT NOT NULL DEFAULT '{}',
  last_values_json TEXT NOT NULL DEFAULT '{}',
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS generations (
  id            TEXT PRIMARY KEY,
  prompt_id     TEXT NOT NULL UNIQUE,
  workflow_id   TEXT,
  workflow_name TEXT NOT NULL,
  status        TEXT NOT NULL,
  error         TEXT,
  values_json   TEXT NOT NULL DEFAULT '{}',
  seeds_json    TEXT NOT NULL DEFAULT '{}',
  title         TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  completed_at  INTEGER
);

CREATE INDEX IF NOT EXISTS idx_generations_created
  ON generations (created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS images (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  generation_id TEXT NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
  node_id       TEXT NOT NULL,
  filename      TEXT NOT NULL,
  subfolder     TEXT NOT NULL DEFAULT '',
  type          TEXT NOT NULL DEFAULT 'output',
  UNIQUE (generation_id, filename, subfolder, type)
);

CREATE INDEX IF NOT EXISTS idx_images_generation ON images (generation_id);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

/**
 * v2: remote connection presets, per-workflow parameter presets, and image
 * ratings backed by a local archive.
 */
MIGRATIONS.push(`
CREATE TABLE connections (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  url               TEXT NOT NULL,
  auth_mode         TEXT NOT NULL DEFAULT 'none',
  username          TEXT,
  secret            TEXT,
  allow_self_signed INTEGER NOT NULL DEFAULT 0,
  is_active         INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL
);

CREATE TABLE presets (
  id          TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  values_json TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL,
  UNIQUE (workflow_id, name)
);

CREATE INDEX idx_presets_workflow ON presets (workflow_id);

ALTER TABLE images ADD COLUMN rating INTEGER NOT NULL DEFAULT 0;
ALTER TABLE images ADD COLUMN archived_path TEXT;
ALTER TABLE images ADD COLUMN archived_bytes INTEGER;

CREATE INDEX idx_images_rating ON images (rating);
`);

/**
 * v3: encrypted archive with thumbnails, image dimensions for the aspect-ratio
 * grid, favourites, prompt building blocks, and folder-imported images.
 */
MIGRATIONS.push(`
ALTER TABLE images ADD COLUMN thumb_path TEXT;
ALTER TABLE images ADD COLUMN thumb_bytes INTEGER;
ALTER TABLE images ADD COLUMN width INTEGER;
ALTER TABLE images ADD COLUMN height INTEGER;
ALTER TABLE images ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0;
-- Manual override of how many grid cells this image occupies, e.g. '2x2'.
ALTER TABLE images ADD COLUMN tile_span TEXT;

-- 'comfy' for something this app generated, 'import' for a scanned folder.
ALTER TABLE generations ADD COLUMN source TEXT NOT NULL DEFAULT 'comfy';

CREATE TABLE favorites (
  id            TEXT PRIMARY KEY,
  image_id      INTEGER REFERENCES images(id) ON DELETE SET NULL,
  generation_id TEXT REFERENCES generations(id) ON DELETE SET NULL,
  workflow_id   TEXT,
  title         TEXT NOT NULL DEFAULT '',
  note          TEXT,
  rating        INTEGER NOT NULL DEFAULT 0,
  -- Snapshot, not a reference: a favourite has to survive its workflow or
  -- gallery entry being deleted, otherwise it is not a favourite.
  values_json   TEXT NOT NULL DEFAULT '{}',
  image_json    TEXT NOT NULL DEFAULT '{}',
  created_at    INTEGER NOT NULL
);

CREATE INDEX idx_favorites_rating ON favorites (rating DESC, created_at DESC);

CREATE TABLE prompt_blocks (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  category   TEXT NOT NULL DEFAULT '',
  text       TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_prompt_blocks_order ON prompt_blocks (category, position, created_at);
`);

/**
 * v4: named form layouts per workflow.
 *
 * A workflow had exactly one set of field overrides, so tuning the form for one
 * way of working meant destroying the arrangement you had for another. Layouts
 * are named, switchable snapshots of that arrangement.
 */
MIGRATIONS.push(`
CREATE TABLE layouts (
  id             TEXT PRIMARY KEY,
  workflow_id    TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  overrides_json TEXT NOT NULL DEFAULT '{}',
  is_active      INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  UNIQUE (workflow_id, name)
);

CREATE INDEX idx_layouts_workflow ON layouts (workflow_id, created_at);
`);

/**
 * v5: a readable parameter summary per generation.
 *
 * The queue screen has to let you pick one job out of eight and cancel it, which
 * needs the values each was submitted with — and `values_json` alone cannot give
 * that, because its keys are `3.steps` and the labels live in the workflow's
 * schema, which may have been re-arranged or deleted since. Recording the
 * rendered summary at submit time keeps the listing honest about what ran.
 */
MIGRATIONS.push(`
ALTER TABLE generations ADD COLUMN params_json TEXT NOT NULL DEFAULT '[]';
`);

/**
 * v6: named snapshots of the whole variation setup.
 *
 * Random prompting and parameter variation are one thing in use — "this kind of
 * picture, made this way" — so they are saved and loaded together rather than as
 * two halves that can disagree.
 */
MIGRATIONS.push(`
CREATE TABLE variation_presets (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL
);

CREATE INDEX idx_variation_presets_created ON variation_presets (created_at);
`);

/**
 * v7: whatever the graph printed rather than drew.
 *
 * "Preview as text" nodes report what a workflow decided — an expanded wildcard,
 * a generated caption, a computed size. They were being dropped on the floor,
 * which made the one output whose entire purpose is diagnosis invisible.
 */
MIGRATIONS.push(`
ALTER TABLE generations ADD COLUMN texts_json TEXT NOT NULL DEFAULT '[]';
`);

/**
 * v8: "keep this" without having to rate it.
 *
 * Ratings are a judgement, and being made to pass one on every picture you want
 * to survive the cleanup is the wrong tax. Keeping is the same promise —
 * archived locally, never swept — with nothing said about whether it is any
 * good.
 */
MIGRATIONS.push(`
ALTER TABLE images ADD COLUMN kept INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_images_kept ON images (kept);
`);

/**
 * v9: workflows read from the ComfyUI folder, and which of them to offer.
 *
 * Reading a whole installation finds every workflow anybody ever saved. That is
 * the right thing to have imported and the wrong thing to scroll past before
 * every render, so each one carries whether it belongs in the picker, and where
 * it came from — the path is what stops a second scan importing it again.
 */
MIGRATIONS.push(`
ALTER TABLE workflows ADD COLUMN visible INTEGER NOT NULL DEFAULT 1;
ALTER TABLE workflows ADD COLUMN source_path TEXT;

CREATE UNIQUE INDEX idx_workflows_source ON workflows (source_path)
  WHERE source_path IS NOT NULL;
`);

/**
 * v10: conversations with the local language model.
 *
 * Kept in the database rather than in the browser because a conversation is the
 * working record of how a prompt came about — the tool that builds one reads
 * back over it — and because the phone that started it is rarely the only thing
 * that will want to see it.
 */
MIGRATIONS.push(`
CREATE TABLE chats (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_chats_updated ON chats (updated_at DESC);

CREATE TABLE chat_messages (
  id          TEXT PRIMARY KEY,
  chat_id     TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role        TEXT NOT NULL,
  content     TEXT NOT NULL DEFAULT '',
  -- The model's reasoning, apart from its answer: shown collapsed, and never
  -- sent back as context, which is what the models themselves ask for.
  thinking    TEXT,
  -- Images, as data URIs, so a conversation carries its own attachments.
  attachments_json TEXT NOT NULL DEFAULT '[]',
  tool_call_json   TEXT,
  tool_result_json TEXT,
  created_at  INTEGER NOT NULL
);

CREATE INDEX idx_chat_messages_chat ON chat_messages (chat_id, created_at);
`);

/**
 * v11: which run a message started.
 *
 * A prompt accepted in the chat is generated from the chat, and the picture it
 * produced belongs next to the conversation that produced it. Only the run's id
 * is stored: the gallery already owns the pictures, and copying them in here
 * would mean two places to delete from and a conversation that grows by a
 * megabyte every time you say yes.
 */
MIGRATIONS.push(`
ALTER TABLE chat_messages ADD COLUMN generation_id TEXT;
`);

/**
 * v12: the prompt a run in the chat was queued with.
 *
 * Kept on the message rather than read back from the generation, so the diff
 * against the conversation's previous prompt can be worked out from the
 * transcript alone — and so it survives the run being swept out of the gallery
 * while the conversation that produced it stays.
 */
MIGRATIONS.push(`
ALTER TABLE chat_messages ADD COLUMN prompt TEXT;
`);

/**
 * v13: parameter studies.
 *
 * A study is a plan plus a pile of ratings. The plan is drawn once, up front,
 * and stored shot by shot rather than re-derived — it has to survive the phone
 * locking, the browser closing and the box rebooting, and a study resumed on
 * Thursday must continue the run started on Tuesday rather than draw a fresh
 * one.
 *
 * The rating lives on the shot rather than on the image because it is a
 * different kind of judgement from the gallery's stars: three ordinal levels,
 * given blind and fast, meant to be counted rather than browsed.
 *
 * `generations.source` gains a third value, `study`, which is what keeps
 * hundreds of near-identical frames out of the gallery. No schema change is
 * needed for that — the column has been free text since v6.
 */
MIGRATIONS.push(`
CREATE TABLE studies (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  workflow_id   TEXT REFERENCES workflows(id) ON DELETE SET NULL,
  workflow_name TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'draft',
  factors_json  TEXT NOT NULL DEFAULT '[]',
  base_json     TEXT NOT NULL DEFAULT '{}',
  sampling      TEXT NOT NULL DEFAULT 'lhs',
  shot_count    INTEGER NOT NULL DEFAULT 40,
  seed          INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE INDEX idx_studies_updated ON studies (updated_at DESC);

CREATE TABLE study_shots (
  id            TEXT PRIMARY KEY,
  study_id      TEXT NOT NULL REFERENCES studies(id) ON DELETE CASCADE,
  -- Position in the plan, which is already in cost order: running the study is
  -- a walk from the lowest pending ordinal upwards.
  ordinal       INTEGER NOT NULL,
  values_json   TEXT NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'pending',
  generation_id TEXT REFERENCES generations(id) ON DELETE SET NULL,
  -- 1 poor, 2 middling, 3 good. NULL until it has been looked at.
  rating        INTEGER,
  rated_at      INTEGER,
  UNIQUE (study_id, ordinal)
);

CREATE INDEX idx_study_shots_run ON study_shots (study_id, status, ordinal);
CREATE INDEX idx_study_shots_rating ON study_shots (study_id, rating);
`);

/**
 * v14: one list of connections, and a collection of named system prompts.
 *
 * The model server used to be an address buried in the chat settings while
 * ComfyUI had a whole screen of presets, which made no sense: they are the same
 * problem — a box you rented an hour ago, a token, a certificate nobody signed —
 * asked twice, in two different ways. `kind` puts them in one list, and
 * `is_active` becomes "in use for its kind", so a ComfyUI and a model server are
 * both active at once.
 *
 * System prompts move the other way: out of the things that used them and into
 * a list of their own, matched back to a workflow's text input by name.
 */
MIGRATIONS.push(`
ALTER TABLE connections ADD COLUMN kind TEXT NOT NULL DEFAULT 'comfy';

CREATE TABLE system_prompts (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  text       TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_system_prompts_order ON system_prompts (position, created_at);
`);

/**
 * v11: outputs that move.
 *
 * A video workflow leaves an mp4 or a webm where a picture used to be, and the
 * row is otherwise the same row — same rating, same keeping, same archive. What
 * differs is everything about handling it, so it is recorded once here rather
 * than re-derived from the filename at every call site.
 *
 * Existing rows are pictures by definition: nothing before this could produce
 * anything else. The backfill is for imported and generated files whose
 * extension says otherwise, which cost nothing to catch now.
 */
MIGRATIONS.push(`
ALTER TABLE images ADD COLUMN kind TEXT NOT NULL DEFAULT 'image';
-- How long it runs, once the browser or the archive has managed to measure it.
ALTER TABLE images ADD COLUMN duration_ms INTEGER;

UPDATE images SET kind = 'video'
 WHERE lower(filename) LIKE '%.mp4'
    OR lower(filename) LIKE '%.webm'
    OR lower(filename) LIKE '%.mkv'
    OR lower(filename) LIKE '%.mov'
    OR lower(filename) LIKE '%.m4v'
    OR lower(filename) LIKE '%.ogv'
    OR lower(filename) LIKE '%.avi'
    OR lower(filename) LIKE '%.gif';
`);

/**
 * v12: notes about what the user likes.
 *
 * `name` and `text` hold ciphertext, not words. This is a description of a
 * person's taste sitting on a disk indefinitely, and it is read by a model
 * rather than displayed on a screen — so the one place it must be legible is
 * inside a running, signed-in server, which is exactly what the vault gives.
 * Everything the app needs to *manage* the notes without reading them —
 * ordering, switching one off, which category a note is under — stays in the
 * clear, so the list works the same whether or not anyone has signed in.
 *
 * Deleting a category keeps its notes and sets them loose, because a note is
 * something the user wrote and a category is only a heading over it.
 */
MIGRATIONS.push(`
CREATE TABLE taste_categories (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  active     INTEGER NOT NULL DEFAULT 1,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE taste_entries (
  id          TEXT PRIMARY KEY,
  category_id TEXT REFERENCES taste_categories (id) ON DELETE SET NULL,
  text        TEXT NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE INDEX idx_taste_categories_order ON taste_categories (position, created_at);
CREATE INDEX idx_taste_entries_order ON taste_entries (category_id, position, created_at);
`);

/**
 * v13: notes that apply whatever the influence setting says.
 *
 * The scale governs how much of the space you left gets filled from the notes,
 * which means a concrete request pushes all of them aside. Some of them should
 * not be pushed aside — a format you always want, a thing you never want in a
 * picture — and those matter most in exactly the case the scale silences them.
 * `always_on` marks one of those. Spelled with the suffix because `ALWAYS` is a
 * keyword in SQLite's `GENERATED ALWAYS AS`.
 */
MIGRATIONS.push(`
ALTER TABLE taste_entries ADD COLUMN always_on INTEGER NOT NULL DEFAULT 0;
`);

/**
 * v14: what a conversation is doing, on the server rather than in a tab.
 *
 * The chat's multi-step behaviours — a wandering run, an autonomous one,
 * waiting for a render before saying anything about it — used to be sequences
 * the browser drove. A loop whose control flow lives in a tab stops when the
 * tab is frozen, and the conversation was regularly left mid-step with no
 * record of where it had got to. This row is that record: one per conversation,
 * written at every transition, so the server can pick a stalled run back up and
 * any client can be told what is happening rather than having to remember.
 *
 * Deliberately one row per chat rather than a log. What is wanted is the
 * present tense — the history is the messages, and it is already stored.
 */
MIGRATIONS.push(`
CREATE TABLE chat_runs (
  chat_id       TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  phase         TEXT NOT NULL DEFAULT 'idle',
  mode          TEXT NOT NULL DEFAULT 'manual',
  round         INTEGER NOT NULL DEFAULT 0,
  awaiting      TEXT,
  generation_id TEXT,
  note          TEXT,
  error         TEXT,
  want          TEXT NOT NULL DEFAULT 'reply',
  auto_accept   INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL
);
`);

/**
 * v15: what an edit was made from.
 *
 * An edit workflow's result is only readable next to the picture it started
 * from, and that picture is a filename in ComfyUI's input directory that
 * nothing here was holding on to. Which of a graph's inputs *is* the origin
 * comes from a node's title — see `findEditOrigins` — so it is resolved once,
 * at submit time, and written down. Deriving it later would mean asking a
 * workflow that has since been re-titled, or deleted.
 *
 * Empty for everything that is not a labelled edit, which is nearly everything.
 */
MIGRATIONS.push(`
ALTER TABLE generations ADD COLUMN origins_json TEXT NOT NULL DEFAULT '[]';
`);

/*
 * What Latent knows about a model beyond what its file says.
 *
 * Keyed by folder and name rather than by hash, because the name is the only
 * identifier that survives the trip to a phone and back into a prompt — a
 * `<lora:…>` tag takes a name, `/object_info` offers names, and the hash is not
 * known at all until somebody asks for a lookup. The hash is stored alongside
 * once computed, so a model that is renamed loses its note and one that is
 * replaced in place can be told apart.
 */
MIGRATIONS.push(`
CREATE TABLE IF NOT EXISTS model_notes (
  folder         TEXT NOT NULL,
  name           TEXT NOT NULL,
  trigger_words  TEXT NOT NULL DEFAULT '[]',
  notes          TEXT NOT NULL DEFAULT '',
  strength       REAL,
  civitai_json   TEXT,
  sha256         TEXT,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (folder, name)
);
`);

/*
 * Notes filed under the folder that turned out not to be one.
 *
 * `unet` was offered as a category of its own until it became clear that
 * ComfyUI aliases the key to the same entry as `diffusion_models` — the same
 * directories, the same files, listed twice under two names. Dropping the
 * category was right; leaving the rows behind was not. A note written while the
 * UNET tab existed is keyed to a folder nothing asks for any more, so the
 * trigger words somebody typed are still in the database and unreachable from
 * every screen.
 *
 * `OR IGNORE`, because the same model may well have been noted under both names
 * — they were the same list — and in that case the row filed under the name
 * that survived is the one to keep rather than a coin toss. The strays are
 * deleted either way, so a second run has nothing left to do.
 */
MIGRATIONS.push(`
UPDATE OR IGNORE model_notes SET folder = 'diffusion_models' WHERE folder = 'unet';
`);
MIGRATIONS.push(`
DELETE FROM model_notes WHERE folder = 'unet';
`);

interface ModelNoteRow {
  folder: string;
  name: string;
  trigger_words: string;
  notes: string;
  strength: number | null;
  civitai_json: string | null;
  sha256: string | null;
  updated_at: number;
}

/**
 * A stored Civitai blob, with the fields added since it was written.
 *
 * The same promise the settings make, for the same reason: this is one JSON
 * column, and a row written by an older version simply has no key for anything
 * added later. Handing that straight to a client makes every reader defend
 * against `undefined` separately — and the one that forgets crashes, which is
 * exactly what happened here. A note fetched before `tags` and `examples`
 * existed blanked the Models screen the moment it was opened.
 *
 * So the shape is completed once, on the way out, and nothing downstream has to
 * know which version wrote the row.
 */
function toCivitai(raw: string | null): CivitaiInfo | null {
  const stored = raw ? parseJson<Partial<CivitaiInfo> | null>(raw, null) : null;
  if (!stored) return null;

  return {
    modelId: stored.modelId ?? null,
    versionId: stored.versionId ?? null,
    name: stored.name ?? null,
    versionName: stored.versionName ?? null,
    baseModel: stored.baseModel ?? null,
    trainedWords: stored.trainedWords ?? [],
    description: stored.description ?? null,
    modelDescription: stored.modelDescription ?? null,
    type: stored.type ?? null,
    creator: stored.creator ?? null,
    tags: stored.tags ?? [],
    examples: stored.examples ?? [],
    url: stored.url ?? null,
    fetchedAt: stored.fetchedAt ?? 0,
  };
}

function toModelNote(row: ModelNoteRow): ModelNote {
  return {
    folder: row.folder as ModelFolder,
    name: row.name,
    triggerWords: parseJson<string[]>(row.trigger_words, []),
    notes: row.notes,
    strength: row.strength,
    civitai: toCivitai(row.civitai_json),
    sha256: row.sha256,
    updatedAt: row.updated_at,
  };
}

interface ChatRunRow {
  chat_id: string;
  phase: string;
  mode: string;
  round: number;
  awaiting: string | null;
  generation_id: string | null;
  note: string | null;
  error: string | null;
  want: string;
  auto_accept: number;
  updated_at: number;
}

interface ChatRow {
  id: string;
  title: string;
  kind: string;
  video_json: string | null;
  created_at: number;
  updated_at: number;
}

interface ChatMessageRow {
  id: string;
  chat_id: string;
  role: string;
  content: string;
  thinking: string | null;
  attachments_json: string;
  tool_call_json: string | null;
  tool_result_json: string | null;
  generation_id: string | null;
  prompt: string | null;
  created_at: number;
}

/**
 * Stored settings over the defaults, one group deep.
 *
 * A group is stored as one JSON blob, and a blob written by an older version —
 * or by a client patching part of it — simply does not have the fields added
 * since. Filling those in from the defaults is what the top level always did;
 * doing it one level further down is the same promise for a group that has
 * groups of its own, which the chat's settings now do. Without it, adding a
 * field means every existing install reads it as `undefined` and every caller
 * has to defend against that separately.
 *
 * Deliberately not deeper, and never into arrays: a nested list is a value the
 * user set, and merging defaults into it would resurrect entries they removed.
 */
function mergeSetting(defaults: object, stored: object): object {
  const out: Record<string, unknown> = { ...defaults };

  for (const [key, value] of Object.entries(stored)) {
    const fallback = (defaults as Record<string, unknown>)[key];
    const nested =
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      fallback !== null &&
      typeof fallback === 'object' &&
      !Array.isArray(fallback);

    out[key] = nested ? { ...(fallback as object), ...(value as object) } : value;
  }

  return out;
}

/** Settings held as a group under one key rather than as a single value. */
function isObjectSetting(key: string): boolean {
  const value = (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[key];
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Settings held as a list under one key.
 *
 * Stored as JSON like the groups above, but never merged: a list is one value,
 * and `mergeSetting` on an array would key it by index and hand back an object
 * with `0` and `1` on it. Removing the last favourite has to mean an empty
 * list, not "no change".
 */
function isListSetting(key: string): boolean {
  return Array.isArray((DEFAULT_SETTINGS as unknown as Record<string, unknown>)[key]);
}

function toChat(row: ChatRow): ChatConversation {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind === 'video' ? 'video' : 'picture',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** What a video conversation holds, with anything a stored one lacks filled in. */
function toVideoChat(json: string | null): VideoChat {
  const stored = parseJson<Partial<VideoChat>>(json ?? '', {});
  const empty = emptyVideoChat();
  return { ...empty, ...stored, plan: { ...empty.plan, ...stored.plan } };
}

function toChatMessage(row: ChatMessageRow): ChatMessage {
  return {
    id: row.id,
    role: row.role as ChatMessage['role'],
    content: row.content,
    ...(row.thinking ? { thinking: row.thinking } : {}),
    attachments: parseJson<ChatMessage['attachments']>(row.attachments_json, []),
    ...(row.tool_call_json
      ? { toolCall: parseJson<ChatMessage['toolCall']>(row.tool_call_json, undefined) }
      : {}),
    ...(row.tool_result_json
      ? { toolResult: parseJson<ChatMessage['toolResult']>(row.tool_result_json, undefined) }
      : {}),
    ...(row.generation_id ? { generationId: row.generation_id } : {}),
    ...(row.prompt ? { prompt: row.prompt } : {}),
    createdAt: row.created_at,
  };
}

interface ServiceRow {
  id: string;
  kind: string;
  name: string;
  config_json: string;
  created_at: number;
}

/**
 * The stored blob, with the columns beside it winning where they overlap.
 *
 * `name` is both a column and a field of the blob — the column so the list can
 * be read and sorted without parsing every row, the field so the blob is a
 * complete record on its own. The column is the one that was written last, so
 * it is the one that is right.
 */
function toService(row: ServiceRow): ServiceConfig {
  const stored = parseJson<Partial<ServiceConfig>>(row.config_json, {});
  const definition = definitionFor(row.kind);
  // A flag the form has since renamed keeps its value under the new name.
  if (definition && stored.values) stored.values = currentValues(definition, stored.values);
  return {
    values: {},
    extraArgs: '',
    env: {},
    launcher: null,
    root: '',
    autoRestart: true,
    autoStart: false,
    ...stored,
    id: row.id,
    kind: row.kind,
    name: row.name,
    createdAt: row.created_at,
  };
}

interface WorkflowRow {
  id: string;
  name: string;
  graph_json: string;
  schema_json: string;
  overrides_json: string;
  last_values_json: string;
  created_at: number;
  updated_at: number;
  visible: number;
  source_path: string | null;
  source_json?: string | null;
}

type SummaryRow = Omit<
  WorkflowRow,
  'graph_json' | 'overrides_json' | 'last_values_json' | 'source_json'
>;

interface GenerationRow {
  id: string;
  prompt_id: string;
  workflow_id: string | null;
  workflow_name: string;
  status: string;
  error: string | null;
  values_json: string;
  seeds_json: string;
  params_json: string;
  texts_json: string;
  origins_json: string;
  title: string;
  created_at: number;
  completed_at: number | null;
  source: string;
}

export interface ImageRow {
  id: number;
  generation_id: string;
  node_id: string;
  filename: string;
  subfolder: string;
  type: string;
  rating: number;
  kept: number;
  archived_path: string | null;
  archived_bytes: number | null;
  thumb_path: string | null;
  thumb_bytes: number | null;
  width: number | null;
  height: number | null;
  encrypted: number;
  tile_span: string | null;
  kind: string;
  duration_ms: number | null;
}

interface FavoriteRow {
  id: string;
  image_id: number | null;
  generation_id: string | null;
  workflow_id: string | null;
  title: string;
  note: string | null;
  rating: number;
  values_json: string;
  image_json: string;
  created_at: number;
}

interface LayoutRow {
  id: string;
  workflow_id: string;
  name: string;
  overrides_json: string;
  is_active: number;
  created_at: number;
}

interface PromptBlockRow {
  id: string;
  name: string;
  category: string;
  text: string;
  position: number;
  created_at: number;
}

/**
 * A taste category as stored: `name` is ciphertext, not a heading.
 *
 * Exported because the layer that can read it lives elsewhere — see
 * `server/src/taste.ts`. Everything here deliberately stops at the encrypted
 * blob, so the database layer never needs the key.
 */
export interface TasteCategoryRow {
  id: string;
  name: string;
  active: number;
  position: number;
  created_at: number;
}

/** A taste note as stored; `text` is ciphertext. */
export interface TasteEntryRow {
  id: string;
  category_id: string | null;
  text: string;
  active: number;
  /** 1 when this one applies whatever the influence setting says. */
  always_on: number;
  position: number;
  created_at: number;
}

interface ConnectionRow {
  id: string;
  kind: string;
  name: string;
  url: string;
  auth_mode: string;
  username: string | null;
  secret: string | null;
  allow_self_signed: number;
  is_active: number;
  created_at: number;
}

interface PresetRow {
  id: string;
  workflow_id: string;
  name: string;
  values_json: string;
  created_at: number;
}

interface SystemPromptRow {
  id: string;
  name: string;
  text: string;
  position: number;
  created_at: number;
  updated_at: number;
}

function toSystemPrompt(row: SystemPromptRow): SystemPrompt {
  return {
    id: row.id,
    name: row.name,
    text: row.text,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Tolerate a corrupt/legacy JSON column rather than crashing the whole request. */
function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Trailing slashes break path concatenation in the ComfyUI client. */
function normaliseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function toConnectionSummary(row: ConnectionRow): ConnectionSummary {
  return {
    id: row.id,
    kind: row.kind === 'llama' ? 'llama' : 'comfy',
    name: row.name,
    url: row.url,
    authMode: row.auth_mode as ConnectionAuthMode,
    username: row.username,
    allowSelfSigned: row.allow_self_signed === 1,
    hasSecret: Boolean(row.secret),
    isActive: row.is_active === 1,
    createdAt: row.created_at,
  };
}

/** `'2x1'` -> `{ cols: 2, rows: 1 }`, ignoring anything malformed. */
function parseTileSpan(raw: string | null): TileSpan | null {
  if (!raw) return null;
  const match = /^(\d)x(\d)$/.exec(raw);
  if (!match) return null;
  const cols = Number(match[1]);
  const rows = Number(match[2]);
  if (cols < 1 || cols > 4 || rows < 1 || rows > 4) return null;
  return { cols, rows };
}

export function toGenerationImage(row: ImageRow): GenerationImage {
  return {
    id: row.id,
    nodeId: row.node_id,
    filename: row.filename,
    subfolder: row.subfolder,
    type: row.type,
    rating: row.rating ?? 0,
    kept: Boolean(row.kept),
    archived: Boolean(row.archived_path),
    hasThumbnail: Boolean(row.thumb_path),
    // Narrowed rather than cast: the column is text, and a row written by a
    // future version — or by hand — must not become a `kind` nothing handles.
    kind: row.kind === 'video' || row.kind === 'audio' ? row.kind : 'image',
    durationMs: row.duration_ms ?? null,
    width: row.width,
    height: row.height,
    tileSpan: parseTileSpan(row.tile_span),
  };
}

/**
 * `live` is the gallery row this favourite points at, when it still exists.
 *
 * The stored `image_json` is a snapshot, and it has to be: a favourite outlives
 * the run it came from, which is most of what makes it a favourite. But while
 * the run *is* still there, the snapshot is stale the moment anything about the
 * picture changes — a rating, a tile size, or the poster a browser captured for
 * a video, which is the difference between a favourite tile showing the clip
 * and showing a grey plate forever.
 */
/**
 * The favourite's own copy of the picture, made current.
 *
 * A snapshot written before videos existed says nothing about what it is, and
 * every reader would otherwise have to cope with a missing field forever. The
 * filename has the answer, and it always did.
 */
function snapshotImage(imageJson: string): GenerationImage | null {
  const image = parseJson<GenerationImage | null>(imageJson, null);
  if (!image?.filename) return image;
  return {
    ...image,
    kind: image.kind ?? mediaKindOf(image.filename),
    durationMs: image.durationMs ?? null,
  };
}

function toFavorite(
  row: FavoriteRow,
  workflowAvailable: boolean,
  archived: boolean,
  live?: ImageRow | null,
): Favorite {
  const image = live ? toGenerationImage(live) : snapshotImage(row.image_json);
  return {
    archived,
    id: row.id,
    title: row.title,
    note: row.note,
    rating: row.rating,
    workflowId: row.workflow_id,
    workflowAvailable,
    values: parseJson<ParamValues>(row.values_json, {}),
    image,
    generationId: row.generation_id,
    createdAt: row.created_at,
  };
}

function toLayout(row: LayoutRow): FormLayout {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    name: row.name,
    overrides: parseJson<FieldOverrides>(row.overrides_json, {}),
    isActive: row.is_active === 1,
    createdAt: row.created_at,
  };
}

function toPromptBlock(row: PromptBlockRow): PromptBlock {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    text: row.text,
    position: row.position,
    createdAt: row.created_at,
  };
}

function toPreset(row: PresetRow): WorkflowPreset {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    name: row.name,
    values: parseJson<ParamValues>(row.values_json, {}),
    createdAt: row.created_at,
  };
}

/** Settings key holding the random-prompt configuration as JSON. */
const RANDOM_PROMPT_KEY = 'random_prompt';

const DEFAULT_SETTINGS: AppSettings = {
  upscaleWorkflowId: null,
  img2imgWorkflowId: null,
  defaultWorkflowId: null,
  comfyRoot: null,
  queuePolicy: 'append',
  chat: {
    model: '',
    maxTokens: 0,
    thinking: true,
    // Latent's own wording until a saved system prompt is chosen instead.
    systemPromptId: null,
    /*
     * The defaults are what makes the module usable rather than annoying.
     *
     * `build_prompt` waits to be asked, because being handed a finished prompt
     * while you are still working out what you want ends the conversation the
     * module exists to have. `ask_user` is the opposite: a question costs one
     * tap and improves everything after it.
     */
    tools: {
      prompt_blocks: 'on-request',
      build_prompt: 'on-request',
      /*
       * Questions start high and the scale is shifted for this one tool.
       *
       * A question costs one tap and improves everything after it, and the
       * failure mode people actually hit is a model that lists three options in
       * prose — which then have to be typed back in by hand.
       */
      ask_user: 'always',
    },
    /*
     * The picture is shown back to the model, and it is picky about it.
     *
     * On by default because the alternative is worse in a way that is easy to
     * miss: the turn after a render used to be the model talking confidently
     * about a picture it had never seen. Most model servers worth running are
     * multimodal, and the ones that are not fall back to that same turn without
     * the picture rather than failing.
     *
     * `balanced`, because the useful proposal is the one that names something
     * genuinely absent. A stricter default would rewrite the prompt over a
     * shade of light and train you to ignore it.
     */
    review: { enabled: true, threshold: 'balanced', keepInView: 2, askWhen: 'unsure' },
    /*
     * Off, and deliberately so.
     *
     * Every round is a render nobody watched being started. That is fine when
     * you asked for it and wrong as a default — the first surprise would be a
     * queue full of pictures and a GPU that has been busy for an hour. Four
     * rounds is what it does once switched on: enough for a rewrite to actually
     * land, few enough that a model going in circles stops on its own.
     */
    autonomous: { enabled: false, maxRounds: 4 },
    /*
     * Wandering: off, one note from each heading, the chat's own sampling.
     *
     * `0` is not "no notes" — it is "no ceiling", so a round takes as many as
     * the rules allow, and the rules allow one per heading. The headings are
     * the thing you curated; a picture made of one of each is a picture made of
     * your list, where a flat shuffle of a fixed three is a picture made of
     * whichever corner of it won the toss.
     */
    wander: {
      workflowId: '',
      attributes: 0,
      // One per heading, everything else eligible. See the sheet under
      // Settings → Chat → Wandering to cap, pin or leave a heading out.
      draw: { ...DEFAULT_WANDER_DRAW },
      sampling: 'chat',
      /*
       * Warm, and only used once "its own" is chosen.
       *
       * Every other sampling default in this app is "the server's own flags",
       * and rightly — but this setting exists precisely because somebody has
       * said the conversation's settings are too careful for this. Handing them
       * an identical copy of what they just rejected would be a switch that
       * does nothing.
       */
      ownSampling: { ...defaultSampling(), temperature: { on: true, value: 1.15 } },
    },
    /*
     * Enough detail to make a picture, not so much that it makes only one.
     *
     * The failure at either end is real: a sparse prompt varies wildly between
     * seeds, and an elaborate one produces exactly what it says and nothing
     * you did not think of. The middle is where a conversation about a picture
     * usually wants to land.
     */
    promptDetail: 'balanced',
    /*
     * Your taste fills the space you leave, and no more.
     *
     * The default is the behaviour people describe when they ask for this at
     * all: "when I do not know what I want, start from what I like" — and,
     * emphatically, leave what I did ask for alone.
     */
    taste: 'hints',
    generation: { workflowId: '', values: {} },
    imageSize: 3,
    promptButton: 'generate',
    showDiff: { inDialog: true, underPicture: true },
    /*
     * Nothing switched on: the model server keeps the sampling it was launched
     * with, which was chosen for the model behind it. Every parameter is opt-in
     * from there.
     */
    sampling: defaultSampling(),
  },
  importRoot: null,
  inputRoot: null,
  autoDeleteHours: null,
  /*
   * The convention this ships with: mark the workflows meant for the phone
   * `API_…` in the editor and the scan takes those and nothing else. Set it
   * empty to go back to reading the whole installation.
   */
  workflowPrefix: 'API_',
  fieldArrangement: [],
  /*
   * The cover is on, because the moment it is for is the unplanned one.
   * See `PrivacySettings`.
   */
  privacy: { cover: true },
  /*
   * Twenty and five.
   *
   * A day of generating is hundreds of pictures — most of them the same idea
   * four seeds apart — so one in twenty is where the strip stops repeating
   * itself and starts reading as the shape of that evening. A day of
   * favouriting is a handful by definition, and one in twenty of a handful is
   * one picture, which says nothing; five leaves a folded day looking like
   * something you chose rather than something that was left.
   */
  dayPreview: { gallery: DEFAULT_GALLERY_PREVIEW_EVERY, favorites: DEFAULT_FAVORITE_PREVIEW_EVERY },
  /*
   * On, because watching the sampler is the reason to have the live sheet
   * open — and ComfyUI's own default is off, so leaving it to ComfyUI showed
   * the previous run where the preview should be.
   */
  livePreview: 'auto',
};

/*
 * The utility processes Latent starts and watches.
 *
 * A table rather than a settings blob, because these are records with a
 * lifetime: one is added, edited over months, and eventually removed, and two
 * of them are independent of each other in a way that the chat's settings and
 * the queue policy are not. `config_json` holds the arguments as the catalogue
 * describes them — see `shared/src/supervisor.ts` — because the set of flags a
 * service understands changes when the service does, and a column per flag
 * would be a migration every time llama.cpp gained one.
 *
 * Nothing about *running* is stored. Whether a process is up is a fact about
 * this moment and this machine, and a database that remembered it would come
 * back after a reboot claiming a PID that now belongs to something else.
 */
MIGRATIONS.push(`
CREATE TABLE IF NOT EXISTS services (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  name         TEXT NOT NULL,
  config_json  TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);
`);

/**
 * Each run's best star, stored, so the gallery can sort by it from an index.
 *
 * It used to be worked out per row on every page — a subquery for every run in
 * the library, then a sort of all of them, for thirty rows. That grew with the
 * library: about 33 ms a page at eight thousand runs, and a rating sort scrolled
 * twenty pages deep spent most of a second on it.
 *
 * Kept current by triggers rather than by the methods that rate a picture, so
 * every way a rating changes or a picture goes — including ones written later
 * — keeps it right without having to remember to.
 */
MIGRATIONS.push(`
ALTER TABLE generations ADD COLUMN best_rating INTEGER NOT NULL DEFAULT 0;

UPDATE generations
   SET best_rating = COALESCE(
     (SELECT MAX(rating) FROM images WHERE images.generation_id = generations.id), 0);

CREATE INDEX idx_generations_best ON generations (best_rating DESC, created_at DESC, id DESC);

CREATE TRIGGER images_best_rating_insert AFTER INSERT ON images BEGIN
  UPDATE generations
     SET best_rating = COALESCE(
       (SELECT MAX(rating) FROM images WHERE generation_id = NEW.generation_id), 0)
   WHERE id = NEW.generation_id;
END;

CREATE TRIGGER images_best_rating_update AFTER UPDATE OF rating, generation_id ON images BEGIN
  UPDATE generations
     SET best_rating = COALESCE(
       (SELECT MAX(rating) FROM images WHERE generation_id = generations.id), 0)
   WHERE id IN (NEW.generation_id, OLD.generation_id);
END;

CREATE TRIGGER images_best_rating_delete AFTER DELETE ON images BEGIN
  UPDATE generations
     SET best_rating = COALESCE(
       (SELECT MAX(rating) FROM images WHERE generation_id = OLD.generation_id), 0)
   WHERE id = OLD.generation_id;
END;
`);

/*
 * Scripts: films written out as scenes and shots.
 *
 * One document per script, stored whole. It is written by a model as one piece
 * and revised as one piece, and a shot is never asked for outside its script —
 * so tables for scenes and shots would be three writes and a join for every
 * edit, in exchange for queries nothing makes.
 */
MIGRATIONS.push(`
CREATE TABLE IF NOT EXISTS scripts (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL DEFAULT '',
  doc_json    TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scripts_updated ON scripts (updated_at DESC);
`);

/*
 * The file a workflow was uploaded as, kept as it came.
 *
 * Only the converted graph used to be stored, so a converter fix never
 * reached an uploaded workflow: there was nothing to convert again. A scanned
 * one has its file on disk (`source_path`); an uploaded one now keeps its
 * own copy here, and a refresh reads whichever it has.
 */
MIGRATIONS.push(`
ALTER TABLE workflows ADD COLUMN source_json TEXT;
`);

/**
 * Modules, and the keys outside programs use.
 *
 * A key is stored as a hash: it is shown once when made and never again.
 * Module folders are the ones added in Settings (Latent's own one is not a
 * row: it is always there). A module's on/off switch outlives the module
 * being taken away and put back; its storage is its own little key-value
 * shelf, kept when the module is switched off.
 */
MIGRATIONS.push(`
CREATE TABLE IF NOT EXISTS api_keys (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  hash         TEXT NOT NULL UNIQUE,
  prefix       TEXT NOT NULL,
  scopes       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS module_folders (
  path     TEXT PRIMARY KEY,
  added_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS module_state (
  id      TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS module_storage (
  module_id  TEXT NOT NULL,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (module_id, key)
);
`);

/*
 * A conversation can be about a video. Its media, the card of what has been
 * decided and the written text sit beside the transcript as one JSON value:
 * they are only ever read and written together, by that one conversation.
 */
MIGRATIONS.push(`
ALTER TABLE chats ADD COLUMN kind TEXT NOT NULL DEFAULT 'picture';
ALTER TABLE chats ADD COLUMN video_json TEXT;
`);

export class Store {
  private readonly db: Database.Database;

  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
  }

  /**
   * Bring the database up to the current schema.
   *
   * Each migration runs in its own transaction alongside the `user_version`
   * bump, so a failure part-way leaves the database on the last good version
   * rather than half-migrated.
   */
  private migrate(): void {
    const current = Number(this.db.pragma('user_version', { simple: true }) ?? 0);

    for (let version = current; version < MIGRATIONS.length; version += 1) {
      const sql = MIGRATIONS[version];
      if (!sql) continue;

      this.db.exec('BEGIN');
      try {
        this.db.exec(sql);
        this.db.pragma(`user_version = ${version + 1}`);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw new Error(
          `Database migration ${version + 1} failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  get schemaVersion(): number {
    return Number(this.db.pragma('user_version', { simple: true }) ?? 0);
  }

  /* ---------------------------------------------------------------- */
  /* Chat                                                              */
  /* ---------------------------------------------------------------- */

  listChats(limit = 50): ChatConversation[] {
    return this.db
      .prepare<[number], ChatRow>('SELECT * FROM chats ORDER BY updated_at DESC LIMIT ?')
      .all(limit)
      .map(toChat);
  }

  createChat(id: string, title = '', kind: ChatKind = 'picture'): ChatConversation {
    const now = Date.now();
    this.db
      .prepare('INSERT INTO chats (id, title, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, title, kind, now, now);
    return { id, title, kind, createdAt: now, updatedAt: now };
  }

  setChatKind(id: string, kind: ChatKind): void {
    this.db.prepare('UPDATE chats SET kind = ? WHERE id = ?').run(kind, id);
  }

  /** Without the transcript, which has every picture in it. */
  chatKind(id: string): ChatKind | null {
    const row = this.db
      .prepare<[string], { kind: string }>('SELECT kind FROM chats WHERE id = ?')
      .get(id);
    return row ? (row.kind === 'video' ? 'video' : 'picture') : null;
  }

  /** What a conversation about a video holds beside its transcript. */
  getVideoChat(id: string): VideoChat {
    const row = this.db
      .prepare<[string], { video_json: string | null }>('SELECT video_json FROM chats WHERE id = ?')
      .get(id);
    return toVideoChat(row?.video_json ?? null);
  }

  /**
   * Change it, and give back what it is now.
   *
   * Read and written in one go: the model and the person both write here, and a
   * line one of them changed must not come back with what the other had read.
   */
  updateVideoChat(id: string, change: (video: VideoChat) => VideoChat): VideoChat {
    const next = change(this.getVideoChat(id));
    this.db.prepare('UPDATE chats SET video_json = ? WHERE id = ?').run(JSON.stringify(next), id);
    return next;
  }

  /** The workflow the last video was made with, for the next conversation. */
  lastVideoWorkflow(): string {
    const row = this.db
      .prepare<[], { video_json: string }>(
        `SELECT video_json FROM chats
          WHERE kind = 'video' AND json_extract(video_json, '$.workflowId') <> ''
          ORDER BY updated_at DESC LIMIT 1`,
      )
      .get();
    return row ? toVideoChat(row.video_json).workflowId : '';
  }

  getChat(id: string): ChatConversationDetail | null {
    const row = this.db.prepare<[string], ChatRow>('SELECT * FROM chats WHERE id = ?').get(id);
    if (!row) return null;

    const messages = this.db
      .prepare<[string], ChatMessageRow>(
        'SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY created_at, rowid',
      )
      .all(id)
      .map(toChatMessage);

    const chat = toChat(row);
    return {
      ...chat,
      messages,
      ...(chat.kind === 'video' ? { video: toVideoChat(row.video_json) } : {}),
    };
  }

  /** Only ever set from the first thing the user said, so a list is scannable. */
  renameChat(id: string, title: string): void {
    this.db
      .prepare('UPDATE chats SET title = ?, updated_at = ? WHERE id = ?')
      .run(title.slice(0, 120), Date.now(), id);
  }

  deleteChat(id: string): void {
    this.db.prepare('DELETE FROM chat_messages WHERE chat_id = ?').run(id);
    this.db.prepare('DELETE FROM chats WHERE id = ?').run(id);
  }

  insertChatMessage(chatId: string, message: ChatMessage): void {
    this.db
      .prepare(
        `INSERT INTO chat_messages
           (id, chat_id, role, content, thinking, attachments_json, tool_call_json, tool_result_json, generation_id, prompt, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        chatId,
        message.role,
        message.content,
        message.thinking ?? null,
        JSON.stringify(message.attachments ?? []),
        message.toolCall ? JSON.stringify(message.toolCall) : null,
        message.toolResult ? JSON.stringify(message.toolResult) : null,
        message.generationId ?? null,
        message.prompt ?? null,
        message.createdAt,
      );
    this.db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(Date.now(), chatId);
  }

  /**
   * Drop everything after a message, keeping the message itself.
   *
   * Ordered by `(created_at, rowid)` exactly as `getChat` reads them, so "after"
   * here means the same thing it means on screen. Two messages inserted in the
   * same millisecond are ordered by rowid, and comparing on `created_at` alone
   * would take one of them with it.
   */
  truncateChat(chatId: string, afterMessageId: string): number {
    const anchor = this.db
      .prepare<[string], { created_at: number; rowid: number }>(
        'SELECT created_at, rowid FROM chat_messages WHERE id = ?',
      )
      .get(afterMessageId);
    if (!anchor) return 0;

    const result = this.db
      .prepare(
        `DELETE FROM chat_messages
          WHERE chat_id = ?
            AND (created_at > ? OR (created_at = ? AND rowid > ?))`,
      )
      .run(chatId, anchor.created_at, anchor.created_at, anchor.rowid);

    this.db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(Date.now(), chatId);
    return result.changes;
  }

  /** Record what the user decided about a tool call, on the message that asked. */
  setChatToolResult(messageId: string, result: ChatToolResult): void {
    this.db
      .prepare('UPDATE chat_messages SET tool_result_json = ? WHERE id = ?')
      .run(JSON.stringify(result), messageId);
  }

  /* ---------------------------------------------------------------- */
  /* What a conversation is doing                                      */
  /* ---------------------------------------------------------------- */

  /** Where this conversation has got to. A chat with no row is idle. */
  getChatRun(chatId: string): ChatRun {
    const row = this.db
      .prepare<[string], ChatRunRow>('SELECT * FROM chat_runs WHERE chat_id = ?')
      .get(chatId);
    if (!row) return { ...IDLE_RUN };

    return {
      phase: row.phase as ChatRun['phase'],
      mode: row.mode as ChatRun['mode'],
      round: row.round,
      awaiting: row.awaiting,
      generationId: row.generation_id,
      note: row.note,
      error: row.error,
      want: row.want as ChatRun['want'],
      autoAccept: row.auto_accept === 1,
    };
  }

  /** Write it back. Every transition goes through here, including to idle. */
  setChatRun(chatId: string, run: ChatRun): void {
    this.db
      .prepare(
        `INSERT INTO chat_runs
           (chat_id, phase, mode, round, awaiting, generation_id, note, error,
            want, auto_accept, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET
           phase = excluded.phase,
           mode = excluded.mode,
           round = excluded.round,
           awaiting = excluded.awaiting,
           generation_id = excluded.generation_id,
           note = excluded.note,
           error = excluded.error,
           want = excluded.want,
           auto_accept = excluded.auto_accept,
           updated_at = excluded.updated_at`,
      )
      .run(
        chatId,
        run.phase,
        run.mode,
        run.round,
        run.awaiting,
        run.generationId,
        run.note,
        run.error,
        run.want,
        run.autoAccept ? 1 : 0,
        Date.now(),
      );
  }

  /**
   * Every conversation that was mid-something, for a server just starting up.
   *
   * A restart is indistinguishable from a crash from the database's side, and
   * the honest thing to do about a run that was in flight is to look at it —
   * which needs knowing which they were.
   */
  listUnsettledChats(): string[] {
    return this.db
      .prepare<[], { chat_id: string }>(
        "SELECT chat_id FROM chat_runs WHERE phase <> 'idle' ORDER BY updated_at",
      )
      .all()
      .map((row) => row.chat_id);
  }

  close(): void {
    this.db.close();
  }

  /* ---------------------------------------------------------------- */
  /* Workflows                                                         */
  /* ---------------------------------------------------------------- */

  listWorkflows(): WorkflowSummary[] {
    const rows = this.db
      // Without the graph and the file it came from: a list says nothing of them.
      .prepare<[], SummaryRow>(
        `SELECT id, name, schema_json, created_at, updated_at, visible, source_path
           FROM workflows ORDER BY updated_at DESC`,
      )
      .all();
    return rows.map((row) => this.toWorkflowSummary(row));
  }

  getWorkflow(id: string): WorkflowDetail | null {
    const row = this.db
      .prepare<[string], WorkflowRow>('SELECT * FROM workflows WHERE id = ?')
      .get(id);
    if (!row) return null;
    const graph = parseJson<ApiWorkflow>(row.graph_json, {});
    const stored = parseJson<ParamSchema>(row.schema_json, {
      version: 1,
      fields: [],
      outputNodeIds: [],
      capabilities: { img2img: false, seeded: false, video: false, audio: false },
      missingNodeTypes: [],
    });
    return {
      ...this.toWorkflowSummary(row),
      graph,
      // Every node has a Bypass switch, including in forms stored before
      // that was so — added on the way out rather than needing a rescan.
      schema: withFinishedText(withBypassSwitches(stored, graph), graph),
      overrides: parseJson<FieldOverrides>(row.overrides_json, {}),
      lastValues: parseJson<ParamValues>(row.last_values_json, {}),
      layouts: this.listLayouts(row.id),
      activeLayoutId: this.getActiveLayout(row.id)?.id ?? null,
    };
  }

  insertWorkflow(input: {
    id: string;
    name: string;
    graph: ApiWorkflow;
    schema: ParamSchema;
    lastValues: ParamValues;
    /** Where a scanned workflow came from, so a re-scan updates rather than duplicates. */
    sourcePath?: string | null;
    /** The uploaded file itself, so a refresh can convert it again. */
    sourceJson?: unknown;
    visible?: boolean;
  }): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO workflows
           (id, name, graph_json, schema_json, overrides_json, last_values_json,
            created_at, updated_at, visible, source_path, source_json)
         VALUES (?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.name,
        JSON.stringify(input.graph),
        JSON.stringify(input.schema),
        JSON.stringify(input.lastValues),
        now,
        now,
        input.visible === false ? 0 : 1,
        input.sourcePath ?? null,
        input.sourceJson === undefined ? null : JSON.stringify(input.sourceJson),
      );
  }

  /** What a workflow can be read again from: its file, or its uploaded copy. */
  getWorkflowSource(id: string): { path: string | null; json: unknown } | null {
    const row = this.db
      .prepare<[string], Pick<WorkflowRow, 'source_path' | 'source_json'>>(
        'SELECT source_path, source_json FROM workflows WHERE id = ?',
      )
      .get(id);
    if (!row) return null;
    return {
      path: row.source_path,
      json: row.source_json ? parseJson<unknown>(row.source_json, null) : null,
    };
  }

  findWorkflowBySourcePath(sourcePath: string): WorkflowSummary | null {
    const row = this.db
      .prepare<[string], WorkflowRow>('SELECT * FROM workflows WHERE source_path = ?')
      .get(sourcePath);
    return row ? this.toWorkflowSummary(row) : null;
  }

  setWorkflowVisible(id: string, visible: boolean): void {
    this.db
      .prepare('UPDATE workflows SET visible = ?, updated_at = ? WHERE id = ?')
      .run(visible ? 1 : 0, Date.now(), id);
  }

  updateWorkflow(
    id: string,
    patch: {
      name?: string;
      graph?: ApiWorkflow;
      schema?: ParamSchema;
      overrides?: FieldOverrides;
      lastValues?: ParamValues;
    },
  ): void {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (patch.graph !== undefined) {
      sets.push('graph_json = ?');
      params.push(JSON.stringify(patch.graph));
    }
    if (patch.name !== undefined) {
      sets.push('name = ?');
      params.push(patch.name);
    }
    if (patch.schema !== undefined) {
      sets.push('schema_json = ?');
      params.push(JSON.stringify(patch.schema));
    }
    if (patch.overrides !== undefined) {
      sets.push('overrides_json = ?');
      params.push(JSON.stringify(patch.overrides));
    }
    if (patch.lastValues !== undefined) {
      sets.push('last_values_json = ?');
      params.push(JSON.stringify(patch.lastValues));
    }
    if (sets.length === 0) return;

    sets.push('updated_at = ?');
    params.push(Date.now(), id);
    this.db.prepare(`UPDATE workflows SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  deleteWorkflow(id: string): void {
    // Generations keep their denormalised workflow_name, so history survives.
    this.db.prepare('UPDATE generations SET workflow_id = NULL WHERE workflow_id = ?').run(id);
    this.db.prepare('DELETE FROM workflows WHERE id = ?').run(id);
  }

  /** The workflows that have a node of this class in them. */
  workflowsWithNode(classType: string): { id: string; name: string }[] {
    return this.db
      .prepare<[string], { id: string; name: string }>(
        `SELECT id, name FROM workflows
          WHERE visible <> 0 AND instr(graph_json, ?) > 0 ORDER BY updated_at DESC`,
      )
      .all(`"class_type":${JSON.stringify(classType)}`);
  }

  private toWorkflowSummary(row: SummaryRow): WorkflowSummary {
    const schema = parseJson<ParamSchema>(row.schema_json, {
      version: 1,
      fields: [],
      outputNodeIds: [],
      capabilities: { img2img: false, seeded: false, video: false, audio: false },
      missingNodeTypes: [],
    });
    return {
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      capabilities: schema.capabilities,
      missingNodeTypes: schema.missingNodeTypes ?? [],
      visible: row.visible !== 0,
      sourcePath: row.source_path,
      producesVideo: schema.capabilities?.video === true,
      producesAudio: schema.capabilities?.audio === true,
    };
  }

  /* ---------------------------------------------------------------- */
  /* Generations                                                       */
  /* ---------------------------------------------------------------- */

  insertGeneration(record: {
    id: string;
    promptId: string;
    workflowId: string | null;
    workflowName: string;
    title: string;
    values: ParamValues;
    seeds: Record<string, number>;
    params?: ParamSummaryItem[];
    /** The input pictures, when the workflow said which was which. */
    origins?: EditOrigin[];
    /**
     * Where the run came from.
     *
     * `study` is what keeps a parameter study's hundreds of near-identical
     * frames out of the gallery. Everything else about the row is ordinary,
     * which is what lets a shot join the gallery later by changing this one
     * column rather than by moving between tables.
     */
    source?: 'comfy' | 'study';
  }): void {
    this.db
      .prepare(
        `INSERT INTO generations
           (id, prompt_id, workflow_id, workflow_name, status, error, values_json, seeds_json, params_json, origins_json, title, created_at, completed_at, source)
         VALUES (?, ?, ?, ?, 'queued', NULL, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        record.id,
        record.promptId,
        record.workflowId,
        record.workflowName,
        JSON.stringify(record.values),
        JSON.stringify(record.seeds),
        JSON.stringify(record.params ?? []),
        JSON.stringify(record.origins ?? []),
        record.title,
        Date.now(),
        record.source ?? 'comfy',
      );
  }

  setGenerationStatus(promptId: string, status: GenerationStatus, error?: string | null): void {
    const done = status === 'completed' || status === 'failed' || status === 'cancelled';
    this.db
      .prepare(
        `UPDATE generations
            SET status = ?, error = ?, completed_at = CASE WHEN ? THEN ? ELSE completed_at END
          WHERE prompt_id = ?`,
      )
      .run(status, error ?? null, done ? 1 : 0, Date.now(), promptId);
  }

  /**
   * Takes bare ComfyUI refs; rating and archive state are added later by the user.
   *
   * Whether each one moves is settled here, from its name, so nothing further
   * down has to guess: a `.mp4` is a video wherever it turns up, and the key
   * ComfyUI happened to file it under — `images`, `gifs`, `videos` — says
   * nothing reliable about that.
   */
  addImages(
    promptId: string,
    nodeId: string,
    images: (ComfyImageRef & { kind?: MediaKind })[],
  ): void {
    const generation = this.db
      .prepare<[string], { id: string }>('SELECT id FROM generations WHERE prompt_id = ?')
      .get(promptId);
    if (!generation) return;

    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO images (generation_id, node_id, filename, subfolder, type, kind)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const insertAll = this.db.transaction((items: (ComfyImageRef & { kind?: MediaKind })[]) => {
      for (const image of items) {
        insert.run(
          generation.id,
          nodeId,
          image.filename,
          image.subfolder ?? '',
          image.type ?? 'output',
          image.kind ?? mediaKindOf(image.filename),
        );
      }
    });
    insertAll(images);
  }

  /** Record how long a video runs, once something has measured it. */
  setImageDuration(imageId: number, durationMs: number): void {
    this.db
      .prepare('UPDATE images SET duration_ms = ? WHERE id = ? AND duration_ms IS NULL')
      .run(Math.round(durationMs), imageId);
  }

  /**
   * Append text a node produced to the run it belongs to.
   *
   * Appended rather than replaced: a graph can have several preview nodes, and
   * they report one at a time as each finishes.
   */
  addTextOutputs(promptId: string, texts: TextOutput[]): void {
    if (texts.length === 0) return;
    const row = this.db
      .prepare<[string], { id: string; texts_json: string }>(
        'SELECT id, texts_json FROM generations WHERE prompt_id = ?',
      )
      .get(promptId);
    if (!row) return;

    const existing = parseJson<TextOutput[]>(row.texts_json, []);
    this.db
      .prepare('UPDATE generations SET texts_json = ? WHERE id = ?')
      .run(JSON.stringify([...existing, ...texts]), row.id);
  }

  getGenerationByPromptId(promptId: string): GenerationRecord | null {
    const row = this.db
      .prepare<[string], GenerationRow>('SELECT * FROM generations WHERE prompt_id = ?')
      .get(promptId);
    return row ? this.hydrateGeneration(row) : null;
  }

  getGeneration(id: string): GenerationRecord | null {
    const row = this.db
      .prepare<[string], GenerationRow>('SELECT * FROM generations WHERE id = ?')
      .get(id);
    return row ? this.hydrateGeneration(row) : null;
  }

  /**
   * Keyset pagination on `(created_at, id)`. Cursor-based rather than OFFSET so
   * that new generations arriving mid-scroll don't shift the page boundaries.
   */
  /**
   * The best rating anywhere in a run, as SQL.
   *
   * A run is a batch, and sorting batches by their best picture is what people
   * mean by "show me the good ones" — the alternative, an average, buries a
   * five-star image under the three near-misses it came with.
   */
  /** A stored column, kept by triggers. See the migration that added it. */
  private static readonly BEST_RATING = 'best_rating';

  listGenerations(options: {
    limit: number;
    cursor?: string | null;
    workflowId?: string | null;
    /** Only generations holding an image rated at least this highly. */
    minRating?: number;
    sort?: GallerySort;
    /** Only generations holding a clip a video element can play. */
    kind?: 'video';
  }): {
    items: GenerationRecord[];
    nextCursor: string | null;
  } {
    const limit = Math.min(Math.max(options.limit, 1), 100);
    const where: string[] = [];
    const params: unknown[] = [];

    /*
     * Keyset pagination, in whichever direction the sort runs.
     *
     * An offset would skip or repeat rows as the queue drains underneath —
     * which it constantly does — so the cursor is the last row's own key and
     * the comparison flips with the order. Rating pages by rating first and
     * then by time, because a page boundary in the middle of forty four-star
     * pictures has to land somewhere deterministic.
     */
    const sort: GallerySort = options.sort ?? 'newest';
    if (options.cursor) {
      const [createdAt, id, rating] = options.cursor.split('_');
      const ts = Number(createdAt);
      if (Number.isFinite(ts) && id) {
        if (sort === 'oldest') {
          where.push('(created_at > ? OR (created_at = ? AND id > ?))');
          params.push(ts, ts, id);
        } else if (sort === 'rating') {
          const stars = Number(rating ?? 0);
          where.push(
            `(${Store.BEST_RATING} < ?
              OR (${Store.BEST_RATING} = ? AND (created_at < ? OR (created_at = ? AND id < ?))))`,
          );
          params.push(stars, stars, ts, ts, id);
        } else {
          where.push('(created_at < ? OR (created_at = ? AND id < ?))');
          params.push(ts, ts, id);
        }
      }
    }
    if (options.workflowId) {
      where.push('workflow_id = ?');
      params.push(options.workflowId);
    }
    if (options.kind === 'video') {
      where.push(
        `EXISTS (SELECT 1 FROM images WHERE images.generation_id = generations.id AND (${VIDEO_FILE_EXTENSIONS.map(() => 'lower(images.filename) LIKE ?').join(' OR ')}))`,
      );
      params.push(...VIDEO_FILE_EXTENSIONS.map((extension) => `%.${extension}`));
    }
    if (options.minRating && options.minRating > 0) {
      where.push(
        'EXISTS (SELECT 1 FROM images WHERE images.generation_id = generations.id AND images.rating >= ?)',
      );
      params.push(options.minRating);
    }

    /*
     * The gallery is pictures.
     *
     * A run with nothing to show is not an entry: cancelled ones used to leave
     * a tombstone each, and failed and queued ones a tile saying so — a
     * "Failed" card for a llama-server that was down, a "Queued" card for a run
     * ComfyUI had long forgotten. What is running or waiting is on the live bar
     * and the Queue screen, and what failed is listed there with its error
     * (`listFailedGenerations`). A run that stopped or failed partway through
     * a batch keeps whatever it did produce — those are real results.
     */
    where.push('EXISTS (SELECT 1 FROM images WHERE images.generation_id = generations.id)');

    /*
     * A parameter study is not gallery material.
     *
     * Its whole method is producing hundreds of frames that differ by one
     * setting — exactly the pile the gallery's cleanup and its day sections
     * exist to prevent. They live in the study module, where a near-identical
     * neighbour is the point, and a shot you decide to keep is re-marked
     * `comfy` and joins the gallery properly.
     */
    where.push("source <> 'study'");

    const order =
      sort === 'oldest'
        ? 'created_at ASC, id ASC'
        : sort === 'rating'
          ? `${Store.BEST_RATING} DESC, created_at DESC, id DESC`
          : 'created_at DESC, id DESC';

    const sql = `SELECT * FROM generations
                 ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
                 ORDER BY ${order}
                 LIMIT ?`;
    const rows = this.db
      .prepare<unknown[], GenerationRow & { best_rating: number }>(sql)
      .all(...params, limit + 1);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.at(-1);

    return {
      items: page.map((row) => this.hydrateGeneration(row)),
      nextCursor: hasMore && last ? `${last.created_at}_${last.id}_${last.best_rating ?? 0}` : null,
    };
  }

  /**
   * Runs that failed without producing anything, newest first.
   *
   * What the gallery no longer shows, kept where somebody looking for why a
   * run did not happen will look: the Queue screen. A study's failed shots are
   * the study's business.
   */
  listFailedGenerations(limit = 50): GenerationRecord[] {
    const rows = this.db
      .prepare<[number], GenerationRow>(
        `SELECT * FROM generations
          WHERE status = 'failed' AND source <> 'study'
            AND NOT EXISTS (SELECT 1 FROM images WHERE images.generation_id = generations.id)
          ORDER BY created_at DESC, id DESC
          LIMIT ?`,
      )
      .all(Math.min(Math.max(limit, 1), 200));
    return rows.map((row) => this.hydrateGeneration(row));
  }

  /** Forget the failed runs `listFailedGenerations` lists. How many went. */
  clearFailedGenerations(): number {
    return this.db
      .prepare(
        `DELETE FROM generations
          WHERE status = 'failed' AND source <> 'study'
            AND NOT EXISTS (SELECT 1 FROM images WHERE images.generation_id = generations.id)`,
      )
      .run().changes;
  }

  /**
   * Every run a full wipe takes: what this app generated, studies included,
   * that is no longer queued or rendering. An imported folder is somebody's
   * library rather than something made here, and a run in flight is left to
   * finish rather than pulled out from under ComfyUI. `imports` is the other
   * half: that library, for whoever asks for it to go as well.
   */
  listWipeable(imports = false): GenerationRecord[] {
    const rows = this.db
      .prepare<[], GenerationRow>(
        `SELECT * FROM generations
          WHERE source ${imports ? '=' : '<>'} 'import' AND status NOT IN ('queued', 'running')
          ORDER BY created_at ASC`,
      )
      .all();
    return rows.map((row) => this.hydrateGeneration(row));
  }

  /** The images a favourite stands on: a wipe that keeps favourites keeps these. */
  favoriteImageIds(): Set<number> {
    const rows = this.db
      .prepare<[], { image_id: number }>(
        'SELECT image_id FROM favorites WHERE image_id IS NOT NULL',
      )
      .all();
    return new Set(rows.map((row) => row.image_id));
  }

  /** Forget every favourite. How many went. */
  deleteAllFavorites(): number {
    return this.db.prepare('DELETE FROM favorites').run().changes;
  }

  deleteImage(imageId: number): void {
    this.db.prepare('DELETE FROM images WHERE id = ?').run(imageId);
  }

  deleteGeneration(id: string): void {
    this.db.prepare('DELETE FROM images WHERE generation_id = ?').run(id);
    this.db.prepare('DELETE FROM generations WHERE id = ?').run(id);
  }

  /**
   * Generations left "running" when the process died can never complete — the
   * upstream events that would finish them are long gone. Reconciled at boot.
   */
  /**
   * Runs this app still believes are in flight.
   *
   * `olderThanMs` keeps a submit that is seconds old out of it: ComfyUI can take
   * a moment to admit a prompt exists, and reconciling against a queue that has
   * not caught up yet would cancel the job you just started.
   */
  listUnfinished(olderThanMs = 0): GenerationRecord[] {
    return this.db
      .prepare<[number], GenerationRow>(
        `SELECT * FROM generations
          WHERE status IN ('queued', 'running') AND created_at <= ?
          ORDER BY created_at ASC`,
      )
      .all(Date.now() - olderThanMs)
      .map((row) => this.hydrateGeneration(row));
  }

  failStaleGenerations(): number {
    const result = this.db
      .prepare(
        `UPDATE generations
            SET status = 'failed',
                error = 'Interrupted — the Latent server restarted while this job was running.',
                completed_at = ?
          WHERE status IN ('queued', 'running')`,
      )
      .run(Date.now());
    return result.changes;
  }

  private hydrateGeneration(row: GenerationRow): GenerationRecord {
    const images = this.db
      .prepare<[string], ImageRow>('SELECT * FROM images WHERE generation_id = ? ORDER BY id ASC')
      .all(row.id);

    return {
      id: row.id,
      promptId: row.prompt_id,
      workflowId: row.workflow_id,
      workflowName: row.workflow_name,
      status: row.status as GenerationStatus,
      error: row.error,
      values: parseJson<ParamValues>(row.values_json, {}),
      seeds: parseJson<Record<string, number>>(row.seeds_json, {}),
      params: parseJson<ParamSummaryItem[]>(row.params_json, []),
      origins: parseJson<EditOrigin[]>(row.origins_json, []),
      title: row.title,
      images: images.map(toGenerationImage),
      texts: parseJson<TextOutput[]>(row.texts_json, []),
      createdAt: row.created_at,
      completedAt: row.completed_at,
      source: (row.source as 'comfy' | 'import') ?? 'comfy',
    };
  }

  /* ---------------------------------------------------------------- */
  /* Ratings and the local archive                                     */
  /* ---------------------------------------------------------------- */

  /**
   * Find an image row by the reference the client has (a ComfyUI filename).
   * Used by both the rating endpoint and the archive-first image proxy.
   */
  /**
   * The stored row for an image.
   *
   * Name, subfolder and type are **not** a key. ComfyUI restarts its counter
   * when an output folder is emptied, and two imported folders routinely hold
   * the same file name, so the same triple can name several rows — and picking
   * the newest of them is how a thumbnail comes to belong to a different
   * picture than the one it opens.
   *
   * So there are three ways in, best first: the row id, which the client sends
   * whenever it has one; the generation it belongs to, which *is* a key
   * (`UNIQUE (generation_id, filename, subfolder, type)`); and only failing
   * both, the old guess — kept because a live preview arriving over the socket
   * has no row yet.
   */
  /* ---------------------------------------------------------------- */
  /* API keys                                                          */
  /* ---------------------------------------------------------------- */

  createApiKey(name: string, scopes: ApiScope[]): CreatedApiKey {
    const id = randomUUID();
    const key = `${API_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
    const createdAt = Date.now();
    const prefix = key.slice(0, API_KEY_PREFIX.length + 6);
    this.db
      .prepare(
        `INSERT INTO api_keys (id, name, hash, prefix, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, name, hashKey(key), prefix, JSON.stringify(scopes), createdAt);
    return { id, name, scopes, createdAt, lastUsedAt: null, prefix, key };
  }

  listApiKeys(): ApiKeyInfo[] {
    return this.db
      .prepare<[], ApiKeyRow>('SELECT * FROM api_keys ORDER BY created_at DESC')
      .all()
      .map(toApiKeyInfo);
  }

  deleteApiKey(id: string): boolean {
    return this.db.prepare('DELETE FROM api_keys WHERE id = ?').run(id).changes > 0;
  }

  /** The key a request presented, if it is one, noting that it was used. */
  useApiKey(key: string): ApiKeyInfo | null {
    if (!key.startsWith(API_KEY_PREFIX)) return null;
    const row = this.db
      .prepare<[string], ApiKeyRow>('SELECT * FROM api_keys WHERE hash = ?')
      .get(hashKey(key));
    if (!row) return null;
    const now = Date.now();
    // Not on every request: a script polling a job would write once a second.
    if (!row.last_used_at || now - row.last_used_at > 60_000) {
      this.db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(now, row.id);
      row.last_used_at = now;
    }
    return toApiKeyInfo(row);
  }

  /* ---------------------------------------------------------------- */
  /* Modules                                                           */
  /* ---------------------------------------------------------------- */

  moduleFolders(): string[] {
    return this.db
      .prepare<[], { path: string }>('SELECT path FROM module_folders ORDER BY added_at')
      .all()
      .map((row) => row.path);
  }

  addModuleFolder(path: string): void {
    this.db
      .prepare('INSERT OR IGNORE INTO module_folders (path, added_at) VALUES (?, ?)')
      .run(path, Date.now());
  }

  removeModuleFolder(path: string): boolean {
    return this.db.prepare('DELETE FROM module_folders WHERE path = ?').run(path).changes > 0;
  }

  /** On unless switched off: a module dropped into a folder is meant to be used. */
  moduleEnabled(id: string): boolean {
    const row = this.db
      .prepare<[string], { enabled: number }>('SELECT enabled FROM module_state WHERE id = ?')
      .get(id);
    return row ? row.enabled === 1 : true;
  }

  setModuleEnabled(id: string, enabled: boolean): void {
    this.db
      .prepare(
        `INSERT INTO module_state (id, enabled) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled`,
      )
      .run(id, enabled ? 1 : 0);
  }

  moduleStorageKeys(moduleId: string): string[] {
    return this.db
      .prepare<[string], { key: string }>(
        'SELECT key FROM module_storage WHERE module_id = ? ORDER BY key',
      )
      .all(moduleId)
      .map((row) => row.key);
  }

  moduleStorageGet(moduleId: string, key: string): unknown {
    const row = this.db
      .prepare<[string, string], { value: string }>(
        'SELECT value FROM module_storage WHERE module_id = ? AND key = ?',
      )
      .get(moduleId, key);
    return row ? parseJson<unknown>(row.value, null) : undefined;
  }

  /** How many bytes a module keeps, all keys together. */
  moduleStorageBytes(moduleId: string): number {
    const row = this.db
      .prepare<[string], { total: number | null }>(
        'SELECT SUM(LENGTH(key) + LENGTH(value)) AS total FROM module_storage WHERE module_id = ?',
      )
      .get(moduleId);
    return row?.total ?? 0;
  }

  moduleStorageSet(moduleId: string, key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO module_storage (module_id, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(module_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(moduleId, key, JSON.stringify(value), Date.now());
  }

  moduleStorageDelete(moduleId: string, key: string): boolean {
    return (
      this.db
        .prepare('DELETE FROM module_storage WHERE module_id = ? AND key = ?')
        .run(moduleId, key).changes > 0
    );
  }

  /**
   * The gallery runs that show one ComfyUI file, by its folder, subfolder and
   * name. A subfolder is compared with `/` either way: ComfyUI on Windows
   * reports `Latent\\cut`, a folder scan says `Latent/cut`.
   */
  galleryUsesOf(ref: { filename: string; subfolder: string; type: string }): {
    generationId: string;
    title: string;
  }[] {
    return this.db
      .prepare<[string, string, string], { generationId: string; title: string }>(
        `SELECT DISTINCT g.id AS generationId, g.title AS title
           FROM images i JOIN generations g ON g.id = i.generation_id
          WHERE i.filename = ? AND REPLACE(i.subfolder, '\\', '/') = ? AND i.type = ?`,
      )
      .all(ref.filename, ref.subfolder.replace(/\\/g, '/'), ref.type);
  }

  /**
   * Show another, identical file wherever the gallery showed this one.
   *
   * For a spare copy that was removed: its runs keep their picture, from the
   * copy that stayed. A run that already holds the kept file loses only the
   * row for the removed one, which was the same picture twice. Returns how
   * many gallery pictures now point at the kept file.
   */
  repointImages(
    from: { filename: string; subfolder: string; type: string },
    to: { filename: string; subfolder: string; type: string },
  ): number {
    const match = `filename = ? AND REPLACE(subfolder, '\\', '/') = ? AND type = ?`;
    const fromArgs = [from.filename, from.subfolder.replace(/\\/g, '/'), from.type] as const;
    return this.db.transaction(() => {
      const moved = this.db
        .prepare(`UPDATE OR IGNORE images SET filename = ?, subfolder = ?, type = ? WHERE ${match}`)
        .run(to.filename, to.subfolder, to.type, ...fromArgs).changes;
      this.db.prepare(`DELETE FROM images WHERE ${match}`).run(...fromArgs);
      return moved;
    })();
  }

  findImage(
    ref: ComfyImageRef & { id?: number },
    generationId?: string,
  ): (ImageRow & { generationId: string }) | null {
    let row: ImageRow | undefined;

    if (typeof ref.id === 'number') {
      row = this.db.prepare<[number], ImageRow>('SELECT * FROM images WHERE id = ?').get(ref.id);
    }

    if (!row && generationId) {
      row = this.db
        .prepare<[string, string, string, string], ImageRow>(
          `SELECT * FROM images
            WHERE generation_id = ? AND filename = ? AND subfolder = ? AND type = ?`,
        )
        .get(generationId, ref.filename, ref.subfolder ?? '', ref.type ?? 'output');
    }

    if (!row) {
      row = this.db
        .prepare<[string, string, string], ImageRow>(
          `SELECT * FROM images
            WHERE filename = ? AND subfolder = ? AND type = ?
            ORDER BY id DESC LIMIT 1`,
        )
        .get(ref.filename, ref.subfolder ?? '', ref.type ?? 'output');
    }

    return row ? { ...row, generationId: row.generation_id } : null;
  }

  setImageKept(imageId: number, kept: boolean): void {
    this.db.prepare('UPDATE images SET kept = ? WHERE id = ?').run(kept ? 1 : 0, imageId);
  }

  /**
   * Generations old enough to sweep, and worth nobody's attention.
   *
   * "Worth attention" is deliberately generous: a star, a keep, or a favourite
   * anywhere in the run protects the whole run. Deleting three of four pictures
   * from a batch because only one was rated would lose the comparison that made
   * the rating meaningful.
   */
  listSweepable(olderThanMs: number, limit = 200): GenerationRecord[] {
    return this.db
      .prepare<[number, number], GenerationRow>(
        `SELECT g.* FROM generations g
          WHERE g.created_at < ?
            AND g.status IN ('completed', 'failed', 'cancelled')
            AND g.source = 'comfy'
            AND NOT EXISTS (
              SELECT 1 FROM images i
               WHERE i.generation_id = g.id AND (i.rating > 0 OR i.kept = 1)
            )
            AND NOT EXISTS (
              SELECT 1 FROM favorites f WHERE f.generation_id = g.id
            )
          ORDER BY g.created_at ASC
          LIMIT ?`,
      )
      .all(Date.now() - olderThanMs, limit)
      .map((row) => this.hydrateGeneration(row));
  }

  setImageRating(imageId: number, rating: number): void {
    const clamped = Math.max(0, Math.min(5, Math.round(rating)));
    this.db.prepare('UPDATE images SET rating = ? WHERE id = ?').run(clamped, imageId);
  }

  setImageArchive(
    imageId: number,
    archive: {
      path: string;
      bytes: number;
      encrypted: boolean;
      thumbPath?: string | null;
      thumbBytes?: number | null;
      width?: number | null;
      height?: number | null;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE images
            SET archived_path = ?, archived_bytes = ?, encrypted = ?,
                -- Kept when this store has none to offer: a video's poster is
                -- captured long before the file itself is ever archived, and
                -- archiving must not throw the only preview away.
                thumb_path = COALESCE(?, thumb_path),
                thumb_bytes = COALESCE(?, thumb_bytes),
                width = COALESCE(?, width), height = COALESCE(?, height)
          WHERE id = ?`,
      )
      .run(
        archive.path,
        archive.bytes,
        archive.encrypted ? 1 : 0,
        archive.thumbPath ?? null,
        archive.thumbBytes ?? null,
        archive.width ?? null,
        archive.height ?? null,
        imageId,
      );
  }

  /**
   * File a still for something that cannot be resized here.
   *
   * A video has no thumbnail until somebody has decoded a frame of it, which on
   * a server without ffmpeg is the browser — see the poster route. Stored the
   * same way a thumbnail always was, so every grid, sheet and picker gets it
   * without knowing where it came from.
   */
  setImagePoster(
    imageId: number,
    poster: { path: string; bytes: number; width?: number | null; height?: number | null },
  ): void {
    this.db
      .prepare(
        `UPDATE images
            SET thumb_path = ?, thumb_bytes = ?,
                width = COALESCE(?, width), height = COALESCE(?, height)
          WHERE id = ?`,
      )
      .run(poster.path, poster.bytes, poster.width ?? null, poster.height ?? null, imageId);
  }

  /** Remember an image's pixel size so the grid can shape its tile up front. */
  setImageDimensions(imageId: number, width: number, height: number): void {
    this.db
      .prepare('UPDATE images SET width = ?, height = ? WHERE id = ?')
      .run(width, height, imageId);
  }

  /** `null` clears a manual override and returns the tile to automatic sizing. */
  setImageTileSpan(imageId: number, span: TileSpan | null): void {
    this.db
      .prepare('UPDATE images SET tile_span = ? WHERE id = ?')
      .run(span ? `${span.cols}x${span.rows}` : null, imageId);
  }

  getImage(imageId: number): ImageRow | null {
    return (
      this.db.prepare<[number], ImageRow>('SELECT * FROM images WHERE id = ?').get(imageId) ?? null
    );
  }

  clearImageArchive(imageId: number): void {
    this.db
      .prepare(
        `UPDATE images
            SET archived_path = NULL, archived_bytes = NULL,
                thumb_path = NULL, thumb_bytes = NULL, encrypted = 0
          WHERE id = ?`,
      )
      .run(imageId);
  }

  /* ---------------------------------------------------------------- */
  /* Favourites                                                        */
  /* ---------------------------------------------------------------- */

  listFavorites(sort: FavoriteSort = 'rating'): Favorite[] {
    return this.queryFavorites(sort, null, null).items;
  }

  /**
   * One page of favourites, keyset-paged like the gallery.
   *
   * The whole list used to come back on every look, and again after every
   * change to any favourite — each carrying the settings it was made with,
   * which made a few hundred of them most of a megabyte.
   */
  listFavoritesPage(sort: FavoriteSort, limit: number, cursor: string | null): FavoritePage {
    return this.queryFavorites(sort, Math.min(Math.max(Math.floor(limit) || 1, 1), 100), cursor);
  }

  /** Which pictures are favourites. See `FavoriteIndexEntry`. */
  listFavoriteIndex(): FavoriteIndexEntry[] {
    return this.db
      .prepare<
        [],
        { id: string; generation_id: string | null; image_id: number | null; image_json: string }
      >('SELECT id, generation_id, image_id, image_json FROM favorites')
      .all()
      .map((row) => {
        const image = snapshotImage(row.image_json);
        return {
          id: row.id,
          generationId: row.generation_id,
          image: image
            ? {
                id: row.image_id,
                filename: image.filename,
                subfolder: image.subfolder ?? '',
                type: image.type ?? 'output',
              }
            : null,
        };
      });
  }

  private queryFavorites(
    sort: FavoriteSort,
    limit: number | null,
    cursor: string | null,
  ): FavoritePage {
    const order =
      sort === 'newest'
        ? 'created_at DESC, id DESC'
        : sort === 'oldest'
          ? 'created_at ASC, id ASC'
          : 'rating DESC, created_at DESC, id DESC';

    const where: string[] = [];
    const params: unknown[] = [];
    if (cursor) {
      const [ratingText, createdText, ...rest] = cursor.split('_');
      const rating = Number(ratingText);
      const created = Number(createdText);
      const id = rest.join('_');
      if (Number.isFinite(rating) && Number.isFinite(created) && id) {
        if (sort === 'oldest') {
          where.push('(created_at > ? OR (created_at = ? AND id > ?))');
          params.push(created, created, id);
        } else if (sort === 'rating') {
          where.push(
            `(rating < ? OR (rating = ? AND (created_at < ? OR (created_at = ? AND id < ?))))`,
          );
          params.push(rating, rating, created, created, id);
        } else {
          where.push('(created_at < ? OR (created_at = ? AND id < ?))');
          params.push(created, created, id);
        }
      }
    }

    const sql = `SELECT * FROM favorites ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
                 ORDER BY ${order}${limit !== null ? ' LIMIT ?' : ''}`;
    const fetched = this.db
      .prepare<unknown[], FavoriteRow>(sql)
      .all(...params, ...(limit !== null ? [limit + 1] : []));
    const hasMore = limit !== null && fetched.length > limit;
    const rows = hasMore ? fetched.slice(0, limit!) : fetched;

    // One lookup rather than one per row: the list can be long.
    const available = new Set(
      this.db
        .prepare<[], { id: string }>('SELECT id FROM workflows')
        .all()
        .map((row) => row.id),
    );

    /*
     * The rows these favourites point at, where they are still there — which
     * also says which have their bytes here. One query for the page rather
     * than one per row, and only for the pictures on it: this used to read
     * every archived picture in the library to answer for thirty.
     */
    const live = new Map<number, ImageRow>();
    const ids = rows.map((row) => row.image_id).filter((id): id is number => id !== null);
    if (ids.length > 0) {
      const placeholders = ids.map(() => '?').join(', ');
      for (const image of this.db
        .prepare<number[], ImageRow>(`SELECT * FROM images WHERE id IN (${placeholders})`)
        .all(...ids)) {
        live.set(image.id, image);
      }
    }

    const items = rows.map((row) => {
      const image = row.image_id !== null ? (live.get(row.image_id) ?? null) : null;
      return toFavorite(
        row,
        row.workflow_id !== null && available.has(row.workflow_id),
        image?.archived_path != null,
        image,
      );
    });
    const last = rows.at(-1);
    return {
      items,
      nextCursor: hasMore && last ? `${last.rating}_${last.created_at}_${last.id}` : null,
    };
  }

  getFavorite(id: string): Favorite | null {
    const row = this.db
      .prepare<[string], FavoriteRow>('SELECT * FROM favorites WHERE id = ?')
      .get(id);
    if (!row) return null;
    const available = row.workflow_id !== null && this.getWorkflow(row.workflow_id) !== null;
    return toFavorite(
      row,
      available,
      this.isArchived(row.image_id),
      row.image_id !== null ? this.getImage(row.image_id) : null,
    );
  }

  /** Whether an image's bytes are stored here rather than only referenced. */
  private isArchived(imageId: number | null): boolean {
    if (imageId === null) return false;
    return this.getImage(imageId)?.archived_path != null;
  }

  /** True when this exact image is already a favourite, so the UI can toggle. */
  findFavoriteByImage(imageId: number): Favorite | null {
    const row = this.db
      .prepare<[number], FavoriteRow>('SELECT * FROM favorites WHERE image_id = ? LIMIT 1')
      .get(imageId);
    if (!row) return null;
    return toFavorite(
      row,
      row.workflow_id !== null && this.getWorkflow(row.workflow_id) !== null,
      this.isArchived(row.image_id),
      this.getImage(imageId),
    );
  }

  insertFavorite(favorite: {
    id: string;
    imageId: number | null;
    generationId: string | null;
    workflowId: string | null;
    title: string;
    note: string | null;
    values: ParamValues;
    image: GenerationImage | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO favorites
           (id, image_id, generation_id, workflow_id, title, note, rating, values_json, image_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      )
      .run(
        favorite.id,
        favorite.imageId,
        favorite.generationId,
        favorite.workflowId,
        favorite.title,
        favorite.note,
        JSON.stringify(favorite.values),
        JSON.stringify(favorite.image),
        Date.now(),
      );
  }

  updateFavorite(id: string, patch: { rating?: number; note?: string | null }): void {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (patch.rating !== undefined) {
      sets.push('rating = ?');
      params.push(Math.max(0, Math.min(5, Math.round(patch.rating))));
    }
    if (patch.note !== undefined) {
      sets.push('note = ?');
      params.push(patch.note);
    }
    if (sets.length === 0) return;

    params.push(id);
    this.db.prepare(`UPDATE favorites SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  deleteFavorite(id: string): void {
    this.db.prepare('DELETE FROM favorites WHERE id = ?').run(id);
  }

  /* ---------------------------------------------------------------- */
  /* Form layouts                                                      */
  /* ---------------------------------------------------------------- */

  listLayouts(workflowId: string): FormLayout[] {
    return this.db
      .prepare<[string], LayoutRow>(
        'SELECT * FROM layouts WHERE workflow_id = ? ORDER BY created_at ASC',
      )
      .all(workflowId)
      .map(toLayout);
  }

  getLayout(id: string): FormLayout | null {
    const row = this.db.prepare<[string], LayoutRow>('SELECT * FROM layouts WHERE id = ?').get(id);
    return row ? toLayout(row) : null;
  }

  getActiveLayout(workflowId: string): FormLayout | null {
    const row = this.db
      .prepare<[string], LayoutRow>(
        'SELECT * FROM layouts WHERE workflow_id = ? AND is_active = 1 LIMIT 1',
      )
      .get(workflowId);
    return row ? toLayout(row) : null;
  }

  /** Saving over an existing name replaces it, as with parameter presets. */
  upsertLayout(
    id: string,
    workflowId: string,
    name: string,
    overrides: FieldOverrides,
  ): FormLayout {
    this.db
      .prepare(
        `INSERT INTO layouts (id, workflow_id, name, overrides_json, is_active, created_at)
         VALUES (?, ?, ?, ?, 0, ?)
         ON CONFLICT (workflow_id, name)
           DO UPDATE SET overrides_json = excluded.overrides_json`,
      )
      .run(id, workflowId, name.trim(), JSON.stringify(overrides), Date.now());

    const row = this.db
      .prepare<[string, string], LayoutRow>(
        'SELECT * FROM layouts WHERE workflow_id = ? AND name = ?',
      )
      .get(workflowId, name.trim());
    if (!row) throw new Error('Layout vanished immediately after being written');
    return toLayout(row);
  }

  updateLayoutOverrides(id: string, overrides: FieldOverrides): void {
    this.db
      .prepare('UPDATE layouts SET overrides_json = ? WHERE id = ?')
      .run(JSON.stringify(overrides), id);
  }

  activateLayout(workflowId: string, id: string | null): void {
    const activate = this.db.transaction(() => {
      this.db.prepare('UPDATE layouts SET is_active = 0 WHERE workflow_id = ?').run(workflowId);
      if (id) this.db.prepare('UPDATE layouts SET is_active = 1 WHERE id = ?').run(id);
    });
    activate();
  }

  deleteLayout(id: string): void {
    this.db.prepare('DELETE FROM layouts WHERE id = ?').run(id);
  }

  /* ---------------------------------------------------------------- */
  /* Prompt building blocks                                            */
  /* ---------------------------------------------------------------- */

  listPromptBlocks(): PromptBlock[] {
    return this.db
      .prepare<[], PromptBlockRow>(
        'SELECT * FROM prompt_blocks ORDER BY category ASC, position ASC, created_at ASC',
      )
      .all()
      .map(toPromptBlock);
  }

  getPromptBlock(id: string): PromptBlock | null {
    const row = this.db
      .prepare<[string], PromptBlockRow>('SELECT * FROM prompt_blocks WHERE id = ?')
      .get(id);
    return row ? toPromptBlock(row) : null;
  }

  insertPromptBlock(id: string, input: PromptBlockInput): PromptBlock {
    this.db
      .prepare(
        `INSERT INTO prompt_blocks (id, name, category, text, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        (input.category ?? '').trim(),
        input.text,
        input.position ?? 0,
        Date.now(),
      );
    return this.getPromptBlock(id) as PromptBlock;
  }

  updatePromptBlock(id: string, input: Partial<PromptBlockInput>): void {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (input.name !== undefined) {
      sets.push('name = ?');
      params.push(input.name.trim());
    }
    if (input.category !== undefined) {
      sets.push('category = ?');
      params.push(input.category.trim());
    }
    if (input.text !== undefined) {
      sets.push('text = ?');
      params.push(input.text);
    }
    if (input.position !== undefined) {
      sets.push('position = ?');
      params.push(input.position);
    }
    if (sets.length === 0) return;

    params.push(id);
    this.db.prepare(`UPDATE prompt_blocks SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  deletePromptBlock(id: string): void {
    this.db.prepare('DELETE FROM prompt_blocks WHERE id = ?').run(id);
  }

  /**
   * Write a whole order at once.
   *
   * A drag produces one new sequence, not a series of individual moves, and
   * sending it as one statement per block would leave the list half-reordered
   * if the connection dropped in the middle.
   */
  reorderPromptBlocks(ids: string[]): void {
    const update = this.db.prepare('UPDATE prompt_blocks SET position = ? WHERE id = ?');
    this.db.transaction(() => {
      ids.forEach((id, index) => update.run(index, id));
    })();
  }

  /* ---------------------------------------------------------------- */
  /* Notes about what the user likes                                   */
  /* ---------------------------------------------------------------- */

  /*
   * Ciphertext in, ciphertext out.
   *
   * The methods below move opaque strings; only `Taste` knows what is in them.
   * Keeping the split at this line means the database layer cannot leak a
   * plaintext it never holds, and the ordering and switching still work while
   * the vault is locked.
   */

  listTasteCategoryRows(): TasteCategoryRow[] {
    return this.db
      .prepare<[], TasteCategoryRow>(
        'SELECT * FROM taste_categories ORDER BY position ASC, created_at ASC',
      )
      .all();
  }

  getTasteCategoryRow(id: string): TasteCategoryRow | null {
    return (
      this.db
        .prepare<[string], TasteCategoryRow>('SELECT * FROM taste_categories WHERE id = ?')
        .get(id) ?? null
    );
  }

  /** Appends: a new heading belongs at the end of the list, not the top of it. */
  insertTasteCategory(id: string, name: string): TasteCategoryRow {
    this.db
      .prepare(
        `INSERT INTO taste_categories (id, name, active, position, created_at)
         VALUES (?, ?, 1, COALESCE((SELECT MAX(position) + 1 FROM taste_categories), 0), ?)`,
      )
      .run(id, name, Date.now());
    return this.getTasteCategoryRow(id) as TasteCategoryRow;
  }

  updateTasteCategory(
    id: string,
    input: { name?: string; active?: boolean; position?: number },
  ): void {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (input.name !== undefined) {
      sets.push('name = ?');
      params.push(input.name);
    }
    if (input.active !== undefined) {
      sets.push('active = ?');
      params.push(input.active ? 1 : 0);
    }
    if (input.position !== undefined) {
      sets.push('position = ?');
      params.push(input.position);
    }
    if (sets.length === 0) return;

    params.push(id);
    this.db.prepare(`UPDATE taste_categories SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  /**
   * Delete the heading, keep the notes.
   *
   * The foreign key says the same thing, but it is spelled out here as well:
   * a database opened without `foreign_keys` on would otherwise orphan rows
   * that the profile then cannot show at all.
   */
  deleteTasteCategory(id: string): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE taste_entries SET category_id = NULL WHERE category_id = ?').run(id);
      this.db.prepare('DELETE FROM taste_categories WHERE id = ?').run(id);
    })();
  }

  /**
   * Write a whole order at once.
   *
   * One drag is one new sequence, not a series of moves — and a statement per
   * category would leave the list half-reordered if the connection dropped in
   * the middle of it.
   */
  reorderTasteCategories(ids: string[]): void {
    const update = this.db.prepare('UPDATE taste_categories SET position = ? WHERE id = ?');
    this.db.transaction(() => {
      ids.forEach((id, index) => update.run(index, id));
    })();
  }

  listTasteEntryRows(): TasteEntryRow[] {
    return this.db
      .prepare<[], TasteEntryRow>(
        'SELECT * FROM taste_entries ORDER BY position ASC, created_at ASC',
      )
      .all();
  }

  getTasteEntryRow(id: string): TasteEntryRow | null {
    return (
      this.db
        .prepare<[string], TasteEntryRow>('SELECT * FROM taste_entries WHERE id = ?')
        .get(id) ?? null
    );
  }

  insertTasteEntry(
    id: string,
    input: { categoryId: string | null; text: string; always?: boolean },
  ): TasteEntryRow {
    this.db
      .prepare(
        `INSERT INTO taste_entries (id, category_id, text, active, always_on, position, created_at)
         VALUES (?, ?, ?, 1, ?, COALESCE((SELECT MAX(position) + 1 FROM taste_entries), 0), ?)`,
      )
      .run(id, input.categoryId, input.text, input.always ? 1 : 0, Date.now());
    return this.getTasteEntryRow(id) as TasteEntryRow;
  }

  updateTasteEntry(
    id: string,
    input: {
      categoryId?: string | null;
      text?: string;
      active?: boolean;
      always?: boolean;
      position?: number;
    },
  ): void {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (input.categoryId !== undefined) {
      sets.push('category_id = ?');
      params.push(input.categoryId);
    }
    if (input.text !== undefined) {
      sets.push('text = ?');
      params.push(input.text);
    }
    if (input.active !== undefined) {
      sets.push('active = ?');
      params.push(input.active ? 1 : 0);
    }
    if (input.always !== undefined) {
      sets.push('always_on = ?');
      params.push(input.always ? 1 : 0);
    }
    if (input.position !== undefined) {
      sets.push('position = ?');
      params.push(input.position);
    }
    if (sets.length === 0) return;

    params.push(id);
    this.db.prepare(`UPDATE taste_entries SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  deleteTasteEntry(id: string): void {
    this.db.prepare('DELETE FROM taste_entries WHERE id = ?').run(id);
  }

  /* ---------------------------------------------------------------- */
  /* System prompts                                                    */
  /* ---------------------------------------------------------------- */

  listSystemPrompts(): SystemPrompt[] {
    return this.db
      .prepare<[], SystemPromptRow>(
        'SELECT * FROM system_prompts ORDER BY position ASC, created_at ASC',
      )
      .all()
      .map(toSystemPrompt);
  }

  getSystemPrompt(id: string): SystemPrompt | null {
    const row = this.db
      .prepare<[string], SystemPromptRow>('SELECT * FROM system_prompts WHERE id = ?')
      .get(id);
    return row ? toSystemPrompt(row) : null;
  }

  /**
   * Look one up by name, the way a workflow's field does.
   *
   * Case-insensitive, because the name is matched against a label somebody
   * typed into ComfyUI months ago and "Caption" and "caption" are the same
   * instruction.
   */
  findSystemPromptByName(name: string): SystemPrompt | null {
    const row = this.db
      .prepare<[string], SystemPromptRow>(
        'SELECT * FROM system_prompts WHERE lower(trim(name)) = ? LIMIT 1',
      )
      .get(name.trim().toLowerCase());
    return row ? toSystemPrompt(row) : null;
  }

  insertSystemPrompt(id: string, input: SystemPromptInput): SystemPrompt {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO system_prompts (id, name, text, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        input.text,
        input.position ?? this.countSystemPrompts(),
        now,
        now,
      );
    return this.getSystemPrompt(id) as SystemPrompt;
  }

  updateSystemPrompt(id: string, input: Partial<SystemPromptInput>): void {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (input.name !== undefined) {
      sets.push('name = ?');
      params.push(input.name.trim());
    }
    if (input.text !== undefined) {
      sets.push('text = ?');
      params.push(input.text);
    }
    if (input.position !== undefined) {
      sets.push('position = ?');
      params.push(input.position);
    }
    if (sets.length === 0) return;

    sets.push('updated_at = ?');
    params.push(Date.now(), id);
    this.db.prepare(`UPDATE system_prompts SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  deleteSystemPrompt(id: string): void {
    this.db.prepare('DELETE FROM system_prompts WHERE id = ?').run(id);
  }

  countSystemPrompts(): number {
    const row = this.db
      .prepare<[], { count: number }>('SELECT COUNT(*) AS count FROM system_prompts')
      .get();
    return row?.count ?? 0;
  }

  /* ---------------------------------------------------------------- */
  /* Imported images                                                   */
  /* ---------------------------------------------------------------- */

  /**
   * Record a file scanned from a folder as a gallery entry.
   *
   * Imports become ordinary generations with `source = 'import'`, so the whole
   * rating, archiving and favouriting machinery applies to them unchanged.
   */
  insertImportedImage(input: {
    generationId: string;
    promptId: string;
    title: string;
    filename: string;
    subfolder: string;
    modifiedAt: number;
    /**
     * Recovered from the image's own metadata, when it had any.
     *
     * This is what makes "use these settings again" work for a picture Latent
     * never generated — without it an imported image is a dead end.
     */
    workflowId?: string | null;
    workflowName?: string;
    values?: ParamValues;
    params?: ParamSummaryItem[];
  }): number {
    this.db
      .prepare(
        `INSERT INTO generations
           (id, prompt_id, workflow_id, workflow_name, status, error, values_json, seeds_json, title, created_at, completed_at, source, params_json)
         VALUES (?, ?, ?, ?, 'completed', NULL, ?, '{}', ?, ?, ?, 'import', ?)`,
      )
      .run(
        input.generationId,
        input.promptId,
        input.workflowId ?? null,
        input.workflowName ?? 'Imported',
        JSON.stringify(input.values ?? {}),
        input.title,
        input.modifiedAt,
        input.modifiedAt,
        JSON.stringify(input.params ?? []),
      );

    const result = this.db
      .prepare(
        `INSERT INTO images (generation_id, node_id, filename, subfolder, type, kind)
         VALUES (?, 'import', ?, ?, 'import', ?)`,
      )
      .run(input.generationId, input.filename, input.subfolder, mediaKindOf(input.filename));

    return Number(result.lastInsertRowid);
  }

  /**
   * Remove import rows for this file that never got their copy.
   *
   * Left by an import that failed before this was handled; the file is about
   * to be imported again and would otherwise appear twice.
   */
  dropUnarchivedImports(filename: string, subfolder: string): void {
    const rows = this.db
      .prepare<[string, string], { generation_id: string }>(
        `SELECT generation_id FROM images
          WHERE type = 'import' AND archived_path IS NULL AND filename = ? AND subfolder = ?`,
      )
      .all(filename, subfolder);
    for (const row of rows) this.deleteGeneration(row.generation_id);
  }

  /**
   * Which of these relative paths have already been imported.
   *
   * Only those with a copy: an import whose copy failed is not imported, and
   * counting it made trying again skip the file.
   */
  importedPaths(): Set<string> {
    const rows = this.db
      .prepare<[], { filename: string; subfolder: string }>(
        "SELECT filename, subfolder FROM images WHERE type = 'import' AND archived_path IS NOT NULL",
      )
      .all();
    return new Set(
      rows.map((row) => (row.subfolder ? `${row.subfolder}/${row.filename}` : row.filename)),
    );
  }

  /**
   * True when some other row still points at this file.
   *
   * Archive paths are content-addressed and therefore shared between duplicate
   * images; deleting one row's copy must not blank another's. Checks both the
   * full image and thumbnail columns, since a path could be either.
   */
  archivePathInUseElsewhere(path: string, exceptImageId: number): boolean {
    const row = this.db
      .prepare<[string, string, number], { count: number }>(
        `SELECT COUNT(*) AS count FROM images
          WHERE (archived_path = ? OR thumb_path = ?) AND id != ?`,
      )
      .get(path, path, exceptImageId);
    return (row?.count ?? 0) > 0;
  }

  archiveStats(): ArchiveStats {
    const row = this.db
      .prepare<[], { images: number; bytes: number | null }>(
        `SELECT COUNT(*) AS images, SUM(archived_bytes) AS bytes
           FROM images WHERE archived_path IS NOT NULL`,
      )
      .get();
    return { images: row?.images ?? 0, bytes: row?.bytes ?? 0 };
  }

  /**
   * Archived images nobody rated, offered up for cleanup.
   *
   * The same protection the sweep gives (see `listSweepable`): a star, a keep
   * or a favourite anywhere in the run spares the whole run, and imports are
   * never touched. The archived copy is often the only one left, so "unrated"
   * cannot mean only "rating is zero" — a favourite would lose its picture.
   */
  listUnratedArchived(): ImageRow[] {
    return this.db
      .prepare<[], ImageRow>(
        `SELECT i.* FROM images i
           JOIN generations g ON g.id = i.generation_id
          WHERE i.archived_path IS NOT NULL
            AND g.source != 'import'
            AND NOT EXISTS (
              SELECT 1 FROM images s
               WHERE s.generation_id = i.generation_id AND (s.rating > 0 OR s.kept = 1)
            )
            AND NOT EXISTS (
              SELECT 1 FROM favorites f
               WHERE f.generation_id = i.generation_id
                  OR f.image_id IN (SELECT s.id FROM images s WHERE s.generation_id = i.generation_id)
            )`,
      )
      .all();
  }

  /* ---------------------------------------------------------------- */
  /* Connections                                                       */
  /* ---------------------------------------------------------------- */

  /**
   * Every connection, both kinds, oldest first.
   *
   * Kind is a column rather than a separate listing: they are shown as one list
   * and the client decides how to group them, which is the only arrangement that
   * survives a third kind ever existing.
   */
  listConnections(): ConnectionSummary[] {
    return this.db
      .prepare<[], ConnectionRow>('SELECT * FROM connections ORDER BY created_at ASC')
      .all()
      .map(toConnectionSummary);
  }

  getConnection(id: string): ConnectionSummary | null {
    const row = this.db
      .prepare<[string], ConnectionRow>('SELECT * FROM connections WHERE id = ?')
      .get(id);
    return row ? toConnectionSummary(row) : null;
  }

  /** Includes the secret — server-side only, never handed to a route response. */
  getConnectionWithSecret(id: string): (ConnectionSummary & { secret: string | null }) | null {
    const row = this.db
      .prepare<[string], ConnectionRow>('SELECT * FROM connections WHERE id = ?')
      .get(id);
    return row ? { ...toConnectionSummary(row), secret: row.secret } : null;
  }

  /** The one in use for a kind. Both kinds have one at the same time. */
  getActiveConnection(
    kind: ConnectionKind = 'comfy',
  ): (ConnectionSummary & { secret: string | null }) | null {
    const row = this.db
      .prepare<[string], ConnectionRow>(
        'SELECT * FROM connections WHERE is_active = 1 AND kind = ? LIMIT 1',
      )
      .get(kind);
    return row ? { ...toConnectionSummary(row), secret: row.secret } : null;
  }

  insertConnection(id: string, input: ConnectionInput): void {
    this.db
      .prepare(
        `INSERT INTO connections
           (id, kind, name, url, auth_mode, username, secret, allow_self_signed, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        id,
        input.kind === 'llama' ? 'llama' : 'comfy',
        input.name.trim(),
        normaliseUrl(input.url),
        input.authMode ?? 'none',
        input.username ?? null,
        input.secret ?? null,
        input.allowSelfSigned ? 1 : 0,
        Date.now(),
      );
  }

  updateConnection(id: string, input: ConnectionInput): void {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (input.kind !== undefined) {
      sets.push('kind = ?');
      params.push(input.kind === 'llama' ? 'llama' : 'comfy');
    }
    if (input.name !== undefined) {
      sets.push('name = ?');
      params.push(input.name.trim());
    }
    if (input.url !== undefined) {
      sets.push('url = ?');
      params.push(normaliseUrl(input.url));
    }
    if (input.authMode !== undefined) {
      sets.push('auth_mode = ?');
      params.push(input.authMode);
    }
    if (input.username !== undefined) {
      sets.push('username = ?');
      params.push(input.username);
    }
    // Undefined keeps the stored secret; an empty string deliberately clears it.
    if (input.secret !== undefined) {
      sets.push('secret = ?');
      params.push(input.secret === '' ? null : input.secret);
    }
    if (input.allowSelfSigned !== undefined) {
      sets.push('allow_self_signed = ?');
      params.push(input.allowSelfSigned ? 1 : 0);
    }
    if (sets.length === 0) return;

    params.push(id);
    this.db.prepare(`UPDATE connections SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  deleteConnection(id: string): void {
    this.db.prepare('DELETE FROM connections WHERE id = ?').run(id);
  }

  /**
   * Put one connection in use, within its own kind.
   *
   * Only its own kind is stood down: choosing a model server must not switch
   * ComfyUI off, which is exactly what a single global "active" flag would do
   * now that both live in one table.
   */
  activateConnection(id: string): void {
    const activate = this.db.transaction((target: string) => {
      const row = this.db
        .prepare<[string], ConnectionRow>('SELECT * FROM connections WHERE id = ?')
        .get(target);
      if (!row) return;
      this.db.prepare('UPDATE connections SET is_active = 0 WHERE kind = ?').run(row.kind);
      this.db.prepare('UPDATE connections SET is_active = 1 WHERE id = ?').run(target);
    });
    activate(id);
  }

  countConnections(kind?: ConnectionKind): number {
    const row = kind
      ? this.db
          .prepare<[string], { count: number }>(
            'SELECT COUNT(*) AS count FROM connections WHERE kind = ?',
          )
          .get(kind)
      : this.db.prepare<[], { count: number }>('SELECT COUNT(*) AS count FROM connections').get();
    return row?.count ?? 0;
  }

  /* ---------------------------------------------------------------- */
  /* Workflow parameter presets                                        */
  /* ---------------------------------------------------------------- */

  listPresets(workflowId: string): WorkflowPreset[] {
    return this.db
      .prepare<[string], PresetRow>(
        'SELECT * FROM presets WHERE workflow_id = ? ORDER BY created_at ASC',
      )
      .all(workflowId)
      .map(toPreset);
  }

  getPreset(id: string): WorkflowPreset | null {
    const row = this.db.prepare<[string], PresetRow>('SELECT * FROM presets WHERE id = ?').get(id);
    return row ? toPreset(row) : null;
  }

  /** Saving under an existing name overwrites it, which is what "save" means here. */
  upsertPreset(id: string, workflowId: string, name: string, values: ParamValues): WorkflowPreset {
    this.db
      .prepare(
        `INSERT INTO presets (id, workflow_id, name, values_json, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (workflow_id, name)
           DO UPDATE SET values_json = excluded.values_json`,
      )
      .run(id, workflowId, name.trim(), JSON.stringify(values), Date.now());

    const row = this.db
      .prepare<[string, string], PresetRow>(
        'SELECT * FROM presets WHERE workflow_id = ? AND name = ?',
      )
      .get(workflowId, name.trim());
    if (!row) throw new Error('Preset vanished immediately after being written');
    return toPreset(row);
  }

  deletePreset(id: string): void {
    this.db.prepare('DELETE FROM presets WHERE id = ?').run(id);
  }

  /* ---------------------------------------------------------------- */
  /* Settings                                                          */
  /* ---------------------------------------------------------------- */

  /** Raw key/value access, used for the password hash. */
  getSecretSetting(key: string): string | null {
    const row = this.db
      .prepare<[string], { value: string }>('SELECT value FROM settings WHERE key = ?')
      .get(key);
    return row?.value ?? null;
  }

  /**
   * Run `fn` as one transaction: every write in it lands, or none does.
   *
   * For changes that span several of the methods here and would be worse than
   * useless half-done — a password whose archive key was never re-wrapped.
   * Throwing out of `fn` rolls it back.
   */
  atomically<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  setSecretSetting(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  /**
   * The random-prompt configuration.
   *
   * Server-side rather than per-device because the draw itself happens here, once
   * per queued item — a phone that queues eight and walks away must not have to
   * stay connected for the remaining seven to be randomised.
   *
   * Stored as one JSON blob in `settings`, so no migration is needed and adding a
   * field later cannot invalidate what is already saved: `normalise` fills gaps.
   */
  getRandomPromptConfig(): RandomPromptConfig {
    const raw = this.getSecretSetting(RANDOM_PROMPT_KEY);
    if (!raw) return { ...DEFAULT_RANDOM_PROMPT_CONFIG };
    try {
      return normaliseRandomPromptConfig(JSON.parse(raw));
    } catch {
      // A corrupt value must not take the server down; fall back to "off".
      return { ...DEFAULT_RANDOM_PROMPT_CONFIG };
    }
  }

  setRandomPromptConfig(patch: Partial<RandomPromptConfig>): RandomPromptConfig {
    const next = normaliseRandomPromptConfig({ ...this.getRandomPromptConfig(), ...patch });
    this.setSecretSetting(RANDOM_PROMPT_KEY, JSON.stringify(next));
    return next;
  }

  /* ---------------------------------------------------------------- */
  /* Saved variation setups                                            */
  /* ---------------------------------------------------------------- */

  listVariationPresets(): VariationPreset[] {
    return this.db
      .prepare<[], { id: string; name: string; config_json: string; created_at: number }>(
        'SELECT * FROM variation_presets ORDER BY name ASC',
      )
      .all()
      .map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: row.created_at,
        config: normaliseRandomPromptConfig(parseJson<unknown>(row.config_json, {})),
      }));
  }

  /** Saving under an existing name overwrites it — that is what people mean. */
  saveVariationPreset(id: string, name: string, config: RandomPromptConfig): VariationPreset {
    this.db
      .prepare(
        `INSERT INTO variation_presets (id, name, config_json, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET config_json = excluded.config_json`,
      )
      .run(id, name, JSON.stringify(normaliseRandomPromptConfig(config)), Date.now());

    const saved = this.listVariationPresets().find((preset) => preset.name === name);
    if (!saved) throw new Error('Preset vanished immediately after being saved');
    return saved;
  }

  getVariationPreset(id: string): VariationPreset | null {
    return this.listVariationPresets().find((preset) => preset.id === id) ?? null;
  }

  deleteVariationPreset(id: string): void {
    this.db.prepare('DELETE FROM variation_presets WHERE id = ?').run(id);
  }

  /* ---------------------------------------------------------------- */
  /* The model library                                                  */
  /* ---------------------------------------------------------------- */

  listModelNotes(folder: ModelFolder): ModelNote[] {
    const rows = this.db
      .prepare<[string], ModelNoteRow>('SELECT * FROM model_notes WHERE folder = ?')
      .all(folder);
    return rows.map(toModelNote);
  }

  getModelNote(folder: ModelFolder, name: string): ModelNote | null {
    const row = this.db
      .prepare<[string, string], ModelNoteRow>(
        'SELECT * FROM model_notes WHERE folder = ? AND name = ?',
      )
      .get(folder, name);
    return row ? toModelNote(row) : null;
  }

  /**
   * Write part of a model's note, leaving the rest.
   *
   * Patched a field at a time because two different things write here — you,
   * typing trigger words, and a Civitai lookup filling in what the creator
   * said — and a whole-row write from either would silently discard the other.
   */
  saveModelNote(
    folder: ModelFolder,
    name: string,
    patch: Partial<Omit<ModelNote, 'folder' | 'name' | 'updatedAt'>>,
  ): ModelNote {
    const current = this.getModelNote(folder, name);
    const next: ModelNote = {
      folder,
      name,
      triggerWords: patch.triggerWords ?? current?.triggerWords ?? [],
      notes: patch.notes ?? current?.notes ?? '',
      strength: patch.strength !== undefined ? patch.strength : (current?.strength ?? null),
      civitai: patch.civitai !== undefined ? patch.civitai : (current?.civitai ?? null),
      sha256: patch.sha256 !== undefined ? patch.sha256 : (current?.sha256 ?? null),
      updatedAt: Date.now(),
    };

    this.db
      .prepare(
        `INSERT INTO model_notes
           (folder, name, trigger_words, notes, strength, civitai_json, sha256, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(folder, name) DO UPDATE SET
           trigger_words = excluded.trigger_words,
           notes         = excluded.notes,
           strength      = excluded.strength,
           civitai_json  = excluded.civitai_json,
           sha256        = excluded.sha256,
           updated_at    = excluded.updated_at`,
      )
      .run(
        folder,
        name,
        JSON.stringify(next.triggerWords),
        next.notes,
        next.strength,
        next.civitai ? JSON.stringify(next.civitai) : null,
        next.sha256,
        next.updatedAt,
      );

    return next;
  }

  deleteModelNote(folder: ModelFolder, name: string): void {
    this.db.prepare('DELETE FROM model_notes WHERE folder = ? AND name = ?').run(folder, name);
  }

  /* ---------------------------------------------------------------- */
  /* Scripts                                                           */
  /* ---------------------------------------------------------------- */

  listScripts(): ScriptSummary[] {
    return this.db
      .prepare<[], { doc_json: string }>('SELECT doc_json FROM scripts ORDER BY updated_at DESC')
      .all()
      .map((row) => summarizeScript(parseJson<Script>(row.doc_json, {} as Script)))
      .filter((summary) => summary.id);
  }

  getScript(id: string): Script | null {
    const row = this.db
      .prepare<[string], { doc_json: string }>('SELECT doc_json FROM scripts WHERE id = ?')
      .get(id);
    return row ? parseJson<Script | null>(row.doc_json, null) : null;
  }

  /** Insert or replace, stamping the time. Returns what was stored. */
  saveScript(script: Script): Script {
    const stored = { ...script, updatedAt: Date.now() };
    this.db
      .prepare(
        `INSERT INTO scripts (id, title, doc_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title, doc_json = excluded.doc_json, updated_at = excluded.updated_at`,
      )
      .run(stored.id, stored.title, JSON.stringify(stored), stored.createdAt, stored.updatedAt);
    return stored;
  }

  deleteScript(id: string): boolean {
    return this.db.prepare('DELETE FROM scripts WHERE id = ?').run(id).changes > 0;
  }

  /* ---------------------------------------------------------------- */
  /* Supervised services                                               */
  /* ---------------------------------------------------------------- */

  /**
   * Every configured service, oldest first.
   *
   * Oldest first because the list is a list of things you set up, and the order
   * you set them up in is the order you think of them in — ComfyUI, then the
   * model server, then whatever came after. Nothing here is time-sensitive, so
   * there is no argument for putting the newest at the top.
   */
  listServices(): ServiceConfig[] {
    return this.db
      .prepare<[], ServiceRow>('SELECT * FROM services ORDER BY created_at ASC')
      .all()
      .map(toService);
  }

  getService(id: string): ServiceConfig | null {
    const row = this.db
      .prepare<[string], ServiceRow>('SELECT * FROM services WHERE id = ?')
      .get(id);
    return row ? toService(row) : null;
  }

  insertService(config: ServiceConfig): void {
    this.db
      .prepare(
        `INSERT INTO services (id, kind, name, config_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(config.id, config.kind, config.name, JSON.stringify(config), config.createdAt);
  }

  /**
   * Patch a service, one field at a time.
   *
   * Merged over what is stored rather than replacing it, because the screen
   * edits one thing at a time — a switch, a single argument — and a client that
   * had to send the whole configuration back would overwrite anything another
   * device changed in between. `id`, `kind` and `createdAt` are fixed: they are
   * what the record *is*, and a patch that could change them would be a
   * different record wearing the same row.
   */
  updateService(id: string, patch: Partial<ServiceConfig>): ServiceConfig | null {
    const current = this.getService(id);
    if (!current) return null;

    const next: ServiceConfig = {
      ...current,
      ...patch,
      id: current.id,
      kind: current.kind,
      createdAt: current.createdAt,
    };

    this.db
      .prepare('UPDATE services SET name = ?, config_json = ? WHERE id = ?')
      .run(next.name, JSON.stringify(next), id);
    return next;
  }

  deleteService(id: string): void {
    this.db.prepare('DELETE FROM services WHERE id = ?').run(id);
  }

  getSettings(): AppSettings {
    const rows = this.db
      .prepare<[], { key: string; value: string }>('SELECT * FROM settings')
      .all();
    const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const row of rows) {
      if (!(row.key in DEFAULT_SETTINGS)) continue;

      /*
       * Most settings are a single value and are stored as text. A couple are
       * a group of related ones — the chat's model, reply limit and tool pace
       * belong together and are always set together — and those are stored as
       * JSON under one key, merged over the defaults so a value added in a
       * later version appears rather than being undefined.
       */
      if (isListSetting(row.key)) {
        settings[row.key] = parseJson<unknown[]>(row.value, []);
        continue;
      }
      if (isObjectSetting(row.key)) {
        settings[row.key] = mergeSetting(
          (DEFAULT_SETTINGS as unknown as Record<string, object>)[row.key] ?? {},
          parseJson<object>(row.value, {}),
        );
        continue;
      }
      settings[row.key] = row.value === '' ? null : row.value;
    }
    // Settings are stored as text; the one number among them has to come back
    // as a number or every comparison against it is a string comparison.
    const hours = Number(settings.autoDeleteHours);
    settings.autoDeleteHours = Number.isFinite(hours) && hours > 0 ? hours : null;
    // One of ComfyUI's names, or the default: anything else would be sent on
    // every run and quietly ignored there.
    if (!(LIVE_PREVIEW_METHODS as readonly unknown[]).includes(settings.livePreview)) {
      settings.livePreview = DEFAULT_SETTINGS.livePreview;
    }
    return settings as unknown as AppSettings;
  }

  /**
   * The services to start again after Latent restarts itself: the ones that
   * were running when it went down. Kept in the settings table under a key
   * that is not a setting, so it is never served, and read once.
   */
  setResumeServices(ids: string[]): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES ('resumeServices', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(JSON.stringify(ids));
  }

  /** The services a restart left to bring back, forgotten as they are read. */
  takeResumeServices(): string[] {
    const row = this.db
      .prepare<[], { value: string }>("SELECT value FROM settings WHERE key = 'resumeServices'")
      .get();
    if (!row) return [];
    this.db.prepare("DELETE FROM settings WHERE key = 'resumeServices'").run();
    const ids = parseJson<unknown>(row.value, []);
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const upsert = this.db.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );
    const current = this.getSettings() as unknown as Record<string, unknown>;

    for (const [key, value] of Object.entries(patch)) {
      if (!(key in DEFAULT_SETTINGS)) continue;

      if (isListSetting(key)) {
        upsert.run(key, JSON.stringify(Array.isArray(value) ? value : []));
        continue;
      }

      // Patched a field at a time, so setting the chat's model does not
      // silently reset which system prompt it uses.
      if (isObjectSetting(key)) {
        // One group deep, like the read side: patching the chat's review
        // settings must not drop the fields of it the patch did not mention.
        upsert.run(key, JSON.stringify(mergeSetting(current[key] as object, value as object)));
        continue;
      }
      upsert.run(key, value == null ? '' : String(value));
    }
    return this.getSettings();
  }

  /**
   * Move the chat's address and instructions out of the settings blob.
   *
   * Both were fields on `chat` before the model server became an ordinary
   * connection and system prompts became a collection. They are moved rather
   * than dropped: the address is somebody's rented box, and the instructions are
   * often months of tuning. Runs on every boot and does nothing once there is
   * nothing left to move.
   *
   * `temperature` is deleted outright — sampling belongs to the model server's
   * launch flags, and a stale number here would keep overriding them.
   */
  migrateChatSettings(makeId: () => string): void {
    const row = this.db
      .prepare<[string], { value: string }>('SELECT value FROM settings WHERE key = ?')
      .get('chat');
    if (!row) return;

    const legacy = parseJson<Record<string, unknown>>(row.value, {});
    const hasLegacy = ['baseUrl', 'systemPrompt', 'temperature'].some((key) => key in legacy);
    if (!hasLegacy) return;

    const baseUrl = typeof legacy.baseUrl === 'string' ? legacy.baseUrl.trim() : '';
    const systemPrompt = typeof legacy.systemPrompt === 'string' ? legacy.systemPrompt : '';

    const next = { ...legacy };
    delete next.baseUrl;
    delete next.systemPrompt;
    delete next.temperature;

    if (baseUrl !== '' && this.countConnections('llama') === 0) {
      const id = makeId();
      this.insertConnection(id, {
        kind: 'llama',
        name: 'Model server',
        url: baseUrl,
        authMode: 'none',
      });
      this.activateConnection(id);
    }

    if (systemPrompt.trim() !== '' && next.systemPromptId == null) {
      const kept =
        this.findSystemPromptByName('Chat') ??
        this.insertSystemPrompt(makeId(), { name: 'Chat', text: systemPrompt });
      next.systemPromptId = kept.id;
    }

    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES ('chat', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(JSON.stringify(next));
  }

  /* ---------------------------------------------------------------- */
  /* Portable state                                                    */
  /* ---------------------------------------------------------------- */

  /**
   * How many rows have been written since this was opened.
   *
   * For whoever looks regularly whether anything is different: the same number
   * means that nothing is.
   */
  get writes(): number {
    return Number(
      this.db.prepare<[], { count: number }>('SELECT total_changes() AS count').get()?.count ?? 0,
    );
  }

  /** Everything that was arranged by hand, in a form that survives this file. */
  exportUiState(): UiState {
    const workflows: Record<string, WorkflowUiState> = {};
    // Only the columns that are wanted. The graph and its schema are most of a
    // row, and unpacking them for every workflow there is took the server away
    // from everybody else each time this ran.
    const rows = this.db
      .prepare<[], Pick<WorkflowRow, 'id' | 'name' | 'overrides_json' | 'last_values_json'>>(
        'SELECT id, name, overrides_json, last_values_json FROM workflows ORDER BY updated_at DESC',
      )
      .all();
    for (const row of rows) {
      workflows[row.name] = {
        overrides: parseJson<FieldOverrides>(row.overrides_json, {}),
        lastValues: parseJson<ParamValues>(row.last_values_json, {}),
        layouts: this.listLayouts(row.id).map((layout) => ({
          name: layout.name,
          overrides: layout.overrides,
          active: layout.isActive,
        })),
        presets: this.listPresets(row.id).map((preset) => ({
          name: preset.name,
          values: preset.values,
        })),
      };
    }

    return {
      version: 1,
      savedAt: Date.now(),
      settings: this.getSettings(),
      connections: this.listConnections().map((connection) => ({
        kind: connection.kind,
        name: connection.name,
        url: connection.url,
        authMode: connection.authMode,
        username: connection.username,
        secret: this.getConnectionWithSecret(connection.id)?.secret ?? null,
        allowSelfSigned: connection.allowSelfSigned,
        active: connection.isActive,
      })),
      systemPrompts: this.listSystemPrompts().map(({ name, text, position }) => ({
        name,
        text,
        position,
      })),
      variation: {
        config: this.getRandomPromptConfig(),
        presets: this.listVariationPresets().map((preset) => ({
          name: preset.name,
          config: preset.config,
        })),
      },
      workflows,
    };
  }

  /**
   * Take back everything the current database does not already have.
   *
   * Additive on purpose: this runs on every boot, and a restore that overwrote
   * live data would turn a stale file into a way of losing work. Anything
   * already present wins.
   */
  importUiState(state: UiState, makeId: () => string): void {
    const settings = this.getSettings();
    /*
     * "Not set" for a list is an empty one, not null — a setting stored as a
     * list always comes back as an array, so the null test alone would call an
     * install with no favourites yet "already has favourites" and never restore
     * the ones in the file.
     */
    const unset = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0);
    const missing = Object.fromEntries(
      Object.entries(state.settings ?? {}).filter(
        ([key, value]) =>
          key in settings && !unset(value) && unset(settings[key as keyof AppSettings]),
      ),
    ) as Partial<AppSettings>;
    if (Object.keys(missing).length > 0) this.updateSettings(missing);

    if (this.countConnections() === 0) {
      for (const connection of state.connections ?? []) {
        const id = makeId();
        this.insertConnection(id, {
          kind: connection.kind ?? 'comfy',
          name: connection.name,
          url: connection.url,
          authMode: connection.authMode,
          username: connection.username,
          secret: connection.secret,
          allowSelfSigned: connection.allowSelfSigned,
        });
        if (connection.active) this.activateConnection(id);
      }
    }

    // Restored by name, one at a time: unlike connections, a half-populated
    // collection is normal — you write the chat's instructions on day one and
    // a workflow's captioning rules a month later.
    for (const prompt of state.systemPrompts ?? []) {
      if (!prompt?.name) continue;
      if (this.findSystemPromptByName(prompt.name)) continue;
      this.insertSystemPrompt(makeId(), prompt);
    }

    if (state.variation?.config) this.setRandomPromptConfig(state.variation.config);
    if (this.listVariationPresets().length === 0) {
      for (const preset of state.variation?.presets ?? []) {
        this.saveVariationPreset(makeId(), preset.name, preset.config);
      }
    }
  }

  /**
   * Re-attach a saved arrangement to a workflow that has just been imported.
   *
   * The point of the whole exercise: you delete the project folder, import the
   * same workflow JSON again, and the form is the one you built rather than the
   * one the heuristics derive.
   */
  adoptWorkflowState(workflowId: string, state: WorkflowUiState, makeId: () => string): void {
    const detail = this.getWorkflow(workflowId);
    if (!detail) return;

    if (Object.keys(detail.overrides).length === 0 && Object.keys(state.overrides).length > 0) {
      this.updateWorkflow(workflowId, { overrides: state.overrides });
    }
    if (Object.keys(detail.lastValues).length === 0 && Object.keys(state.lastValues).length > 0) {
      this.updateWorkflow(workflowId, { lastValues: state.lastValues });
    }

    if (this.listLayouts(workflowId).length === 0) {
      for (const layout of state.layouts) {
        const id = makeId();
        this.upsertLayout(id, workflowId, layout.name, layout.overrides);
        if (layout.active) this.activateLayout(workflowId, id);
      }
    }
    if (this.listPresets(workflowId).length === 0) {
      for (const preset of state.presets) {
        this.upsertPreset(makeId(), workflowId, preset.name, preset.values);
      }
    }
  }

  exportPromptBlocks(): BlockState {
    return {
      version: 1,
      savedAt: Date.now(),
      blocks: this.listPromptBlocks().map(({ name, category, text, position }) => ({
        name,
        category,
        text,
        position,
      })),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Parameter studies                                                 */
  /* ---------------------------------------------------------------- */

  /** The counts both phases are measured by, as SQL both listings share. */
  private static readonly SHOT_COUNTS = `
    (SELECT COUNT(*) FROM study_shots s WHERE s.study_id = studies.id AND s.status = 'done')
      AS rendered,
    (SELECT COUNT(*) FROM study_shots s WHERE s.study_id = studies.id AND s.status = 'failed')
      AS failed,
    (SELECT COUNT(*) FROM study_shots s WHERE s.study_id = studies.id AND s.rating IS NOT NULL)
      AS rated`;

  listStudies(): StudySummary[] {
    return this.db
      .prepare<[], StudyRow & StudyCounts>(
        `SELECT *, ${Store.SHOT_COUNTS} FROM studies ORDER BY updated_at DESC`,
      )
      .all()
      .map(toStudySummary);
  }

  getStudy(id: string): StudyDetail | null {
    const row = this.db
      .prepare<[string], StudyRow & StudyCounts>(
        `SELECT *, ${Store.SHOT_COUNTS} FROM studies WHERE id = ?`,
      )
      .get(id);
    if (!row) return null;

    return {
      ...toStudySummary(row),
      factors: parseJson<unknown[]>(row.factors_json, []),
      base: parseJson<ParamValues>(row.base_json, {}),
      seed: row.seed,
    };
  }

  insertStudy(input: {
    id: string;
    name: string;
    workflowId: string | null;
    workflowName: string;
    seed: number;
  }): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO studies
           (id, name, workflow_id, workflow_name, status, factors_json, base_json,
            sampling, shot_count, seed, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'draft', '[]', '{}', 'lhs', 40, ?, ?, ?)`,
      )
      .run(input.id, input.name, input.workflowId, input.workflowName, input.seed, now, now);
  }

  updateStudy(
    id: string,
    patch: {
      name?: string;
      factors?: unknown[];
      base?: ParamValues;
      sampling?: StudySamplingName;
      shotCount?: number;
      seed?: number;
      status?: StudyStatus;
    },
  ): void {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (patch.name !== undefined) {
      sets.push('name = ?');
      params.push(patch.name);
    }
    if (patch.factors !== undefined) {
      sets.push('factors_json = ?');
      params.push(JSON.stringify(patch.factors));
    }
    if (patch.base !== undefined) {
      sets.push('base_json = ?');
      params.push(JSON.stringify(patch.base));
    }
    if (patch.sampling !== undefined) {
      sets.push('sampling = ?');
      params.push(patch.sampling);
    }
    if (patch.shotCount !== undefined) {
      sets.push('shot_count = ?');
      params.push(Math.max(1, Math.floor(patch.shotCount)));
    }
    if (patch.seed !== undefined) {
      sets.push('seed = ?');
      params.push(Math.floor(patch.seed));
    }
    if (patch.status !== undefined) {
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (sets.length === 0) return;

    sets.push('updated_at = ?');
    params.push(Date.now(), id);
    this.db.prepare(`UPDATE studies SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  /**
   * Delete a study, and the pictures it made.
   *
   * `study_shots` cascades, but the generations do not — they are ordinary
   * rows carrying `source = 'study'` — so they go explicitly. A shot promoted
   * to a favourite is `comfy` by then and deliberately survives: keeping it
   * was the whole point of promoting it.
   */
  deleteStudy(id: string): void {
    const run = this.db.transaction(() => {
      this.dropStudyGenerations(id);
      this.db.prepare('DELETE FROM studies WHERE id = ?').run(id);
    });
    run();
  }

  /** Every picture a study made that has not been promoted out of it. */
  private dropStudyGenerations(studyId: string): void {
    const ids = this.db
      .prepare<[string], { generation_id: string }>(
        `SELECT generation_id FROM study_shots
          WHERE study_id = ? AND generation_id IS NOT NULL`,
      )
      .all(studyId)
      .map((row) => row.generation_id);

    const drop = this.db.prepare("DELETE FROM generations WHERE id = ? AND source = 'study'");
    for (const generationId of ids) drop.run(generationId);
  }

  /**
   * Write a freshly drawn plan, replacing whatever was there.
   *
   * Replacing rather than appending, because re-planning is what you do after
   * changing the factors — and the old shots were drawn against the old setup.
   * Their pictures go with them; keeping them would silently mix two studies
   * into one set of statistics.
   */
  replaceShots(studyId: string, shots: { id: string; values: ParamValues }[]): void {
    const insert = this.db.prepare(
      `INSERT INTO study_shots (id, study_id, ordinal, values_json, status)
       VALUES (?, ?, ?, ?, 'pending')`,
    );
    const run = this.db.transaction(() => {
      this.dropStudyGenerations(studyId);
      this.db.prepare('DELETE FROM study_shots WHERE study_id = ?').run(studyId);
      shots.forEach((shot, index) => {
        insert.run(shot.id, studyId, index, JSON.stringify(shot.values));
      });
    });
    run();
  }

  listShots(studyId: string): StudyShot[] {
    return this.db
      .prepare<[string], StudyShotRow>(
        'SELECT * FROM study_shots WHERE study_id = ? ORDER BY ordinal',
      )
      .all(studyId)
      .map(toStudyShot);
  }

  getShot(id: string): (StudyShot & { studyId: string }) | null {
    const row = this.db
      .prepare<[string], StudyShotRow>('SELECT * FROM study_shots WHERE id = ?')
      .get(id);
    return row ? { ...toStudyShot(row), studyId: row.study_id } : null;
  }

  /** The next shots to render, in plan order — which is already cost order. */
  nextPendingShots(studyId: string, limit: number): StudyShot[] {
    return this.db
      .prepare<[string, number], StudyShotRow>(
        `SELECT * FROM study_shots
          WHERE study_id = ? AND status = 'pending'
          ORDER BY ordinal LIMIT ?`,
      )
      .all(studyId, limit)
      .map(toStudyShot);
  }

  setShotStatus(id: string, status: StudyShotStatus, generationId?: string | null): void {
    this.db
      .prepare(
        `UPDATE study_shots
            SET status = ?, generation_id = COALESCE(?, generation_id)
          WHERE id = ?`,
      )
      .run(status, generationId ?? null, id);
  }

  /**
   * Settle the queued shots of a study that are no longer in flight.
   *
   * A shot marked queued whose prompt never reached ComfyUI — a crash, a lost
   * connection, a pause landing mid-submit — would otherwise be skipped
   * forever, leaving a hole in the plan that nothing fills, so it goes back to
   * pending. But only that one. A shot whose run is still queued or rendering
   * is in flight and stays queued: requeuing those on every resume rendered
   * them a second time, a minute's pause and resume being enough. A shot whose
   * run finished while nobody was listening is simply done.
   */
  requeueStranded(studyId: string): number {
    const settle = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE study_shots SET status = 'done'
            WHERE study_id = ? AND status = 'queued'
              AND EXISTS (SELECT 1 FROM generations g
                           WHERE g.id = study_shots.generation_id AND g.status = 'completed')`,
        )
        .run(studyId);
      return this.db
        .prepare(
          `UPDATE study_shots SET status = 'pending'
            WHERE study_id = ? AND status = 'queued'
              AND NOT EXISTS (SELECT 1 FROM generations g
                               WHERE g.id = study_shots.generation_id
                                 AND g.status IN ('queued', 'running'))`,
        )
        .run(studyId).changes;
    });
    return settle();
  }

  /** Whether any shot of a study is still waiting to be rendered or rendering. */
  hasUnfinishedShots(studyId: string): boolean {
    const row = this.db
      .prepare<[string], { count: number }>(
        `SELECT COUNT(*) AS count FROM study_shots
          WHERE study_id = ? AND status IN ('pending', 'queued')`,
      )
      .get(studyId);
    return (row?.count ?? 0) > 0;
  }

  /** Which shot a finished generation belongs to, if any. */
  findShotByGeneration(generationId: string): (StudyShot & { studyId: string }) | null {
    const row = this.db
      .prepare<[string], StudyShotRow>('SELECT * FROM study_shots WHERE generation_id = ?')
      .get(generationId);
    return row ? { ...toStudyShot(row), studyId: row.study_id } : null;
  }

  setShotRating(id: string, rating: number | null): void {
    const clamped = rating === null ? null : Math.max(1, Math.min(3, Math.round(rating)));
    this.db
      .prepare('UPDATE study_shots SET rating = ?, rated_at = ? WHERE id = ?')
      .run(clamped, clamped === null ? null : Date.now(), id);
  }

  /**
   * A rendered shot nobody has rated, drawn at random.
   *
   * Random on purpose, and it is the one place in the app where that is a
   * methodological requirement rather than a flourish. The plan runs in cost
   * order, so the pictures arrive grouped by model and by resolution; rating
   * them in that order means judging forty frames from one checkpoint in a
   * row, and by the tenth you have recalibrated to it. What you would be
   * measuring is drift in your own eye. Shuffling keeps the ratings comparable
   * across the study rather than within a block of it.
   */
  randomUnratedShot(studyId: string): StudyShot | null {
    const row = this.db
      .prepare<[string], StudyShotRow>(
        `SELECT * FROM study_shots
          WHERE study_id = ? AND rating IS NULL AND status = 'done'
            AND EXISTS (SELECT 1 FROM images WHERE images.generation_id = study_shots.generation_id)
          ORDER BY RANDOM() LIMIT 1`,
      )
      .get(studyId);
    return row ? toStudyShot(row) : null;
  }

  /** Every rated shot, for the statistics. */
  ratedShots(studyId: string): { values: ParamValues; rating: StudyRating }[] {
    return this.db
      .prepare<[string], { values_json: string; rating: number }>(
        'SELECT values_json, rating FROM study_shots WHERE study_id = ? AND rating IS NOT NULL',
      )
      .all(studyId)
      .map((row) => ({
        values: parseJson<ParamValues>(row.values_json, {}),
        rating: row.rating as StudyRating,
      }));
  }

  /**
   * Move a study's picture into the gallery.
   *
   * One column. The run stops being a study run and becomes an ordinary one,
   * after which every other part of the app — gallery, favourites, archive,
   * the automatic cleanup — treats it like anything else, with no special case
   * anywhere. That is the whole reason the exclusion is a `source` value
   * rather than a separate table.
   */
  promoteStudyGeneration(generationId: string): boolean {
    return (
      this.db
        .prepare("UPDATE generations SET source = 'comfy' WHERE id = ? AND source = 'study'")
        .run(generationId).changes > 0
    );
  }

  /** Only into an empty library — never merged, so nothing is duplicated. */
  importPromptBlocks(state: BlockState, makeId: () => string): number {
    if (this.listPromptBlocks().length > 0) return 0;
    let restored = 0;
    for (const block of state.blocks ?? []) {
      if (!block?.name || !block?.text) continue;
      this.insertPromptBlock(makeId(), block);
      restored += 1;
    }
    return restored;
  }
}

interface StudyRow {
  id: string;
  name: string;
  workflow_id: string | null;
  workflow_name: string;
  status: string;
  factors_json: string;
  base_json: string;
  sampling: string;
  shot_count: number;
  seed: number;
  created_at: number;
  updated_at: number;
}

interface StudyCounts {
  rendered: number;
  failed: number;
  rated: number;
}

interface StudyShotRow {
  id: string;
  study_id: string;
  ordinal: number;
  values_json: string;
  status: string;
  generation_id: string | null;
  rating: number | null;
  rated_at: number | null;
}

function toStudySummary(row: StudyRow & StudyCounts): StudySummary {
  return {
    id: row.id,
    name: row.name,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    status: row.status as StudyStatus,
    sampling: (row.sampling as StudySamplingName) ?? 'lhs',
    shotCount: row.shot_count,
    rendered: row.rendered,
    failed: row.failed,
    rated: row.rated,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toStudyShot(row: StudyShotRow): StudyShot {
  return {
    id: row.id,
    ordinal: row.ordinal,
    values: parseJson<ParamValues>(row.values_json, {}),
    status: row.status as StudyShotStatus,
    generationId: row.generation_id,
    rating: row.rating === null ? null : (row.rating as StudyRating),
    ratedAt: row.rated_at,
  };
}

interface ApiKeyRow {
  id: string;
  name: string;
  hash: string;
  prefix: string;
  scopes: string;
  created_at: number;
  last_used_at: number | null;
}

function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

function toApiKeyInfo(row: ApiKeyRow): ApiKeyInfo {
  return {
    id: row.id,
    name: row.name,
    scopes: parseJson<unknown[]>(row.scopes, []).filter(isApiScope),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    prefix: row.prefix,
  };
}
