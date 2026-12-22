import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';

import {
  acceptFor,
  batchPosition,
  browseKindOf,
  pruneBatches,
  REFERENCE_PICKER_CLASSES,
  referenceKindsOf,
} from '@latent/shared';
import type { InputImage, ParamField, WidgetValue } from '@latent/shared';
import { switchVariants } from '@heroui/styles';
import { Toggle as KonstaToggle } from 'konsta/react';

import { api, browseThumbUrl, imageUrl, inputImageUrl } from '../api/client';
import { useOllamaModels } from '../api/queries';
import { ImageEditor } from './ImageEditor';
import { InputImagePicker } from './InputImagePicker';
import { NumericInput } from './NumericInput';
import { FolderImagePicker } from './FolderImagePicker';
import { ClipStill } from './ClipStill';
import { Button, cn, ErrorNote, Sheet, Spinner } from './ui';
import { useDesign } from '../state/design';
import { useFileDrop } from '../state/dropFiles';
import { useFormDrafts } from '../state/formDraft';

/**
 * One frozen empty list, so a slot with no batch is referentially stable.
 *
 * A fresh `[]` out of a zustand selector is a new object every render, which
 * makes the store believe the value changed and re-render forever.
 */
const EMPTY_BATCH: string[] = [];

/**
 * Which workflow the surrounding form belongs to.
 *
 * A context rather than a prop because only one control needs it — an empty
 * combo, which has to ask the server what its options are — and threading it
 * through every chip and sheet to reach that one place would be noise
 * everywhere else.
 */
const WorkflowContext = createContext<string | null>(null);

export function WorkflowScope({
  workflowId,
  children,
}: {
  workflowId: string | null;
  children: React.ReactNode;
}) {
  return <WorkflowContext.Provider value={workflowId}>{children}</WorkflowContext.Provider>;
}

interface ControlProps {
  field: ParamField;
  value: WidgetValue;
  onChange: (value: WidgetValue) => void;
}

const MAX_SAFE_SEED = Number.MAX_SAFE_INTEGER;

/* ------------------------------------------------------------------ */
/* Prompt (multiline text)                                             */
/* ------------------------------------------------------------------ */

/** Grows with its content so a long prompt never hides behind a scrollbar. */
export function PromptField({
  field,
  value,
  onChange,
  compact = false,
}: ControlProps & { compact?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const text = typeof value === 'string' ? value : String(value ?? '');

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, compact ? 140 : 260)}px`;
  }, [text, compact]);

  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium tracking-wide text-muted uppercase">
        {field.label}
      </span>
      <textarea
        ref={ref}
        value={text}
        onChange={(event) => onChange(event.target.value)}
        rows={compact ? 2 : 3}
        placeholder={field.role === 'negative_prompt' ? 'What to avoid…' : 'Describe the image…'}
        /*
          What `/` jumps to. Marked rather than found by placeholder or by
          position: a workflow can have three text areas and only one of them is
          the thing you came to type in, and the negative prompt sitting right
          beneath it is exactly the wrong one to land in.
        */
        {...(field.role === 'prompt' ? { 'data-prompt': '' } : {})}
        className={cn(
          'w-full resize-none rounded-xl border border-line bg-surface px-3 py-2',
          'leading-relaxed placeholder:text-muted/60',
          'focus:border-accent focus:outline-none',
        )}
      />
    </label>
  );
}

/* ------------------------------------------------------------------ */
/* Seed                                                                */
/* ------------------------------------------------------------------ */

export function SeedField({
  field,
  value,
  onChange,
  locked,
  onToggleLock,
}: ControlProps & { locked: boolean; onToggleLock: () => void }) {
  const seed = typeof value === 'number' ? value : Number(value ?? 0);

  return (
    <div className="flex items-center gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-surface px-3">
        <span className="shrink-0 text-xs text-muted">Seed</span>
        <NumericInput
          value={Number.isFinite(seed) ? seed : 0}
          onChange={onChange}
          integer
          min={0}
          max={field.max}
          aria-label="Seed"
          className="min-w-0 flex-1 border-0 bg-transparent px-0 text-right focus:border-0"
        />
      </div>
      <button
        type="button"
        onClick={() =>
          onChange(Math.floor(Math.random() * Math.min(field.max ?? 2 ** 32, MAX_SAFE_SEED)))
        }
        aria-label="Roll a new seed"
        className="grid size-11 shrink-0 place-items-center rounded-xl bg-surface-2 text-lg active:bg-surface-3"
      >
        🎲
      </button>
      <button
        type="button"
        onClick={onToggleLock}
        aria-pressed={locked}
        aria-label={locked ? 'Unlock seed' : 'Lock seed'}
        title={locked ? 'Seed is fixed for every run' : 'A new seed is used each run'}
        className={cn(
          'grid size-11 shrink-0 place-items-center rounded-xl text-lg active:bg-surface-3',
          locked ? 'bg-accent/20 text-accent' : 'bg-surface-2',
        )}
      >
        {locked ? '🔒' : '🔓'}
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Image input                                                         */
/* ------------------------------------------------------------------ */

/** Where one image input remembers whether it is folded away. */
const foldKey = (fieldId: string) => `latent.imageField.${fieldId}`;

/**
 * A Bypass beside a picture: its node, and the encode it feeds, left out.
 *
 * Offered on the folder pictures comfyllama ships, which is where a workflow
 * built around a picture is most often wanted without one. See `bypassGroup`.
 */
export interface PictureBypass {
  on: boolean;
  onToggle: () => void;
  /** The other nodes that go with it — the encode — named for the button's title. */
  alongside: string[];
  /** It leaves out this one file, not the node it is on. */
  only?: boolean;
  /** Why Generate would refuse it, when it would. */
  problem?: string;
}

/** A file's own kind, from the type the browser gave it; null when it gave none. */
function mediaKindOf(file: File): 'image' | 'video' | 'audio' | null {
  const family = file.type.split('/')[0];
  return family === 'image' || family === 'video' || family === 'audio' ? family : null;
}

/**
 * Whether a file can go in a slot of this kind, and if not, what it is.
 *
 * Its name first: the type the browser reports comes from the operating
 * system's registry, which on Windows often calls an `.m4a` a video. A name
 * that says nothing falls back to the type, and a file with neither is let
 * through for the server to judge.
 */
function fitFor(file: File, kind: 'image' | 'video' | 'audio') {
  const named = referenceKindsOf(file.name);
  if (named.length > 0) return { fits: named.includes(kind), is: named[0]! };
  // No type at all is for the server to judge; a type that is not media is not.
  if (!file.type) return { fits: true, is: null };
  const typed = mediaKindOf(file);
  return { fits: typed === kind, is: typed };
}

export function ImageField({
  field,
  value,
  onChange,
  bypass,
}: ControlProps & { bypass?: PictureBypass }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  /** How far through a pick of several files the upload is. */
  const [uploadingMany, setUploadingMany] = useState<{ at: number; of: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Held back for editing rather than uploaded straight away. */
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [picking, setPicking] = useState(false);
  const stored = typeof value === 'string' ? value : '';

  /*
   * The pictures this slot is working through, if more than one was ticked.
   *
   * Read straight out of the form's draft rather than passed in, because it
   * belongs to the workflow and outlives this screen exactly as the values do —
   * and because threading a second value and a second setter through every
   * caller of `ImageField` would put a batch list in the signature of the one
   * control in six that has one. See `advanceBatch` for what it is for.
   */
  const workflowId = useContext(WorkflowContext);
  const batch = useFormDrafts(
    (state) =>
      (workflowId ? state.drafts[workflowId]?.batchInputs?.[field.id] : undefined) ?? EMPTY_BATCH,
  );
  const patchDraft = useFormDrafts((state) => state.patch);

  const setBatch = (list: string[]) => {
    if (!workflowId) return;
    const current = useFormDrafts.getState().drafts[workflowId]?.batchInputs ?? {};
    patchDraft(workflowId, { batchInputs: pruneBatches({ ...current, [field.id]: list }) });
  };

  /*
   * Ticking a list sets the slot to the first of it.
   *
   * Otherwise the field would still be holding whatever it held, the strip
   * underneath would be highlighting nothing, and the first Generate would run
   * the old picture before the list started — which reads as the tick having
   * been ignored.
   */
  const useBatch = (list: string[]) => {
    setBatch(list);
    const first = list[0];
    if (first !== undefined && first !== stored) onChange(first);
  };

  /*
   * Taking the file out again.
   *
   * Once chosen it could be replaced but not removed, so a run with one
   * reference after a run with two meant resetting the whole form. The file
   * itself stays where it is; only the slot is emptied, and its list with it,
   * or the next run would put the list's next picture straight back.
   *
   * Offered where empty means something: a reference slot, which is then
   * skipped, or a loader the form can bypass. A loader ComfyUI insists on
   * having a file for keeps the one it has.
   */
  const removable = stored !== '' && (REFERENCE_PICKER_CLASSES.has(field.classType) || !!bypass);
  const remove = () => {
    setError(null);
    if (batch.length > 0) setBatch([]);
    onChange('');
  };

  /** Where in the list the slot is, counting from one. `0` when it is not in it. */
  const position = batchPosition(batch, stored || null);

  /*
   * The same field, with a different folder behind the second button.
   *
   * comfyllama's browser holds `output/monday/render.png` and can reach the
   * output folder; the stock input holds a filename in ComfyUI's input
   * directory. Everything else — the fold, the preview, replacing the picture
   * from the camera roll — is identical, and two components alike in all but
   * one dialog is how the two of them drift apart.
   */
  const browsesFolders = field.control === 'folderImage';
  /**
   * What the slot takes. A picture, except on the reference picker's clip and
   * sound slots — which asked the phone for photos only, so a video could not
   * be chosen at all.
   */
  const kind = browseKindOf(field);
  const noun = kind === 'video' ? 'video' : kind === 'audio' ? 'sound' : 'image';

  /**
   * A picture goes through the editor first; a clip or a sound goes straight
   * up, since there is nothing to crop. A file of the wrong kind for the slot
   * says so rather than becoming a run that fails inside ComfyUI.
   */
  const accept = (file: File) => {
    setError(null);
    const { fits, is: fileKind } = fitFor(file, kind);
    if (!fits) {
      const wanted = noun === 'image' ? 'a picture' : `a ${noun}`;
      setError(
        fileKind
          ? `That is ${fileKind === 'image' ? 'a picture' : fileKind === 'video' ? 'a video' : 'a sound'}; this slot takes ${wanted}.`
          : `That file is not ${wanted}.`,
      );
      return;
    }
    if (kind === 'image') setPendingFile(file);
    else void upload(file);
  };
  /** Only the last segment is a name when the value is a path. */
  const filename = browsesFolders ? (stored.split('/').pop() ?? '') : stored;
  /*
   * A still of what is loaded. A picture shows itself; a clip shows a frame
   * from a little way in — taken by the folder browser for a clip picked from
   * a folder, and by the browser's own video element for one uploaded to
   * ComfyUI — so two reference clips can be told apart without playing
   * either. A sound has nothing to show and keeps its icon.
   */
  const preview =
    !stored || kind === 'audio'
      ? ''
      : browsesFolders
        ? browseThumbUrl(stored)
        : kind === 'video'
          ? ''
          : imageUrl({ filename: stored, subfolder: '', type: 'input' });
  const clipFrame =
    stored && kind === 'video' && !browsesFolders
      ? `${imageUrl({ filename: stored, subfolder: '', type: 'input' })}#t=0.5`
      : '';
  const [open, setOpen] = useState(() => localStorage.getItem(foldKey(field.id)) !== 'closed');

  useEffect(() => {
    localStorage.setItem(foldKey(field.id), open ? 'open' : 'closed');
  }, [field.id, open]);

  /**
   * Pull a folder image down so it can be edited before use.
   *
   * Only on request: the point of the folder picker is that choosing a picture
   * normally costs nothing on the phone's connection, and downloading a 12 MP
   * original just in case would throw that away.
   */
  const editFromFolder = async (image: InputImage) => {
    setPicking(false);
    setError(null);
    try {
      const response = await fetch(inputImageUrl(image.path));
      if (!response.ok) throw new Error('That image could not be read');
      const blob = await response.blob();
      setPendingFile(new File([blob], image.name, { type: blob.type || 'image/png' }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open that image');
    }
  };

  /*
    Straight into the editor, like the file picker's own result. A dropped file
    is not a different kind of picture from a chosen one, so it must not take a
    different path — a second route to the same place is a second thing to keep
    right, and the one that gets used less is the one that rots.
  */
  const drop = useFileDrop(
    (files) => {
      if (files.length > 1) void acceptMany(files);
      else if (files[0]) accept(files[0]);
    },
    { accept: (file) => fitFor(file, kind).fits },
  );

  /** Up to ComfyUI's input folder, as the value the slot holds for it. */
  const send = async (file: File): Promise<string> => {
    const result = await api.upload(file);
    // ComfyUI addresses uploads in subfolders as "sub/name".
    const uploaded = result.subfolder ? `${result.subfolder}/${result.name}` : result.name;
    // An upload lands in ComfyUI's input directory, which the folder browser
    // also serves — so naming it that way keeps one kind of value in the
    // field, rather than two that look alike and resolve differently.
    return browsesFolders ? `input/${uploaded}` : uploaded;
  };

  const upload = async (file: File) => {
    setUploading(true);
    setError(null);
    try {
      onChange(await send(file));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  /*
   * Several files at once: up one after another, then onto the slot's list —
   * the same list ticking pictures in the folder picker makes, so they run one
   * per generation and endless generation walks through them.
   *
   * No editor here. Cropping a dozen photos one by one is not what picking a
   * dozen means; a single file still goes through it, as before.
   *
   * Added to a list already running rather than replacing it, which is what
   * "add to the queue" means; with none running, the slot moves to the first
   * new one, as a fresh tick does. Clear under the strip starts over.
   */
  const acceptMany = async (files: File[]) => {
    setError(null);
    // A file the browser gave no type is sent and left to the server to judge.
    const fitting = files.filter((file) => fitFor(file, kind).fits);
    const notes: string[] = [];
    if (fitting.length < files.length) {
      const left = files.length - fitting.length;
      notes.push(
        `${left} ${left === 1 ? 'file was' : 'files were'} not ${noun === 'image' ? 'a picture' : `a ${noun}`} and ${left === 1 ? 'was' : 'were'} left out.`,
      );
    }

    const added: string[] = [];
    let failed = 0;
    let lastFailure = '';
    setUploading(true);
    try {
      for (const [at, file] of fitting.entries()) {
        setUploadingMany({ at: at + 1, of: fitting.length });
        try {
          added.push(await send(file));
        } catch (cause) {
          failed += 1;
          lastFailure = cause instanceof Error ? cause.message : 'Upload failed';
        }
      }
    } finally {
      setUploading(false);
      setUploadingMany(null);
    }
    if (failed > 0) {
      notes.push(`${failed} of ${fitting.length} could not be uploaded: ${lastFailure}`);
    }

    if (added.length > 0) {
      if (!workflowId) {
        // Nowhere to keep a list (a form shown outside a workflow): the first.
        onChange(added[0]!);
      } else {
        // Read now, not from the render that started this: uploads take a while.
        const running = useFormDrafts.getState().drafts[workflowId]?.batchInputs?.[field.id] ?? [];
        const list = [...running, ...added.filter((entry) => !running.includes(entry))];
        if (running.length === 0) useBatch(list);
        else setBatch(list);
      }
    }
    if (notes.length > 0) setError(notes.join(' '));
  };

  return (
    /*
      A drop target, on the field that wants the picture.

      On the field rather than on the page, because a workflow can have two
      image inputs and a page-level drop would have to guess which — dropping
      on the thing is unambiguous and is the gesture anyway. What lands here
      goes to the editor first, exactly as a file chosen from the picker does:
      a dropped photograph is as likely to be the wrong way up or the wrong
      shape as one browsed for, and fixing it before the upload saves both.
    */
    <div
      {...drop.props}
      data-testid="image-drop"
      className={cn(
        'space-y-2 rounded-xl transition-colors',
        drop.over && 'outline-2 outline-offset-4 outline-dashed outline-accent',
      )}
    >
      {/*
        Foldable, and it remembers.

        The preview is the whole picture at thumbnail size, sitting on the
        screen you look at with other people around. Folding it away leaves the
        filename — enough to know what is loaded — and the choice is kept per
        field, because it is a decision about this input rather than about the
        app.
      */}
      <button
        type="button"
        data-testid="image-fold"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 text-left"
      >
        <span aria-hidden className="text-[10px] text-muted">
          {open ? '▾' : '▸'}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium tracking-wide text-muted uppercase">
          {field.label}
        </span>
        {/*
          The position, even folded away.

          A folded field says which picture is loaded; with a list running, the
          thing you actually want to know from across the form is how far
          through it you are — and that is precisely the state that changes
          under you between runs.
        */}
        {batch.length > 1 && (
          <span className="shrink-0 rounded-md bg-surface-2 px-1.5 text-[10px] text-muted tabular-nums">
            {position > 0 ? `${position}/${batch.length}` : `–/${batch.length}`}
          </span>
        )}
        {!open && (
          <span className="min-w-0 max-w-[55%] truncate text-[11px] text-muted">
            {filename || 'none'}
          </span>
        )}
      </button>

      <div className={cn('flex items-center gap-3', !open && 'hidden')}>
        <div className="relative shrink-0">
          <div
            className={cn(
              'relative size-20 overflow-hidden rounded-xl border border-line bg-surface-2',
              bypass?.on && 'opacity-40',
            )}
          >
            {preview && kind === 'video' && browsesFolders ? (
              <ClipStill reference={stored} className="size-full" testId="slot-preview" />
            ) : preview ? (
              <img
                src={preview}
                alt=""
                data-testid="slot-preview"
                className="size-full object-cover"
                // A stale filename (input dir cleared) shouldn't show a broken icon.
                onError={(event) => {
                  event.currentTarget.style.visibility = 'hidden';
                }}
              />
            ) : clipFrame ? (
              <video
                src={clipFrame}
                data-testid="slot-preview"
                muted
                playsInline
                preload="metadata"
                className="pointer-events-none size-full object-cover"
              />
            ) : (
              <div className="grid size-full place-items-center text-2xl opacity-30">
                {kind === 'video' ? '🎬' : kind === 'audio' ? '🎵' : '🖼'}
              </div>
            )}
            {/* Marked as a clip, so its still is not mistaken for a picture. */}
            {kind === 'video' && (preview || clipFrame) && (
              <span
                aria-hidden
                className="pointer-events-none absolute bottom-1 left-1 rounded bg-black/60 px-1 text-[10px] text-white"
              >
                ▶
              </span>
            )}
          </div>
          {removable && (
            <button
              type="button"
              onClick={remove}
              disabled={uploading}
              aria-label={`Remove ${field.label}`}
              // Over the corner rather than inside it, and reaching past what is
              // drawn: a finger has to hit it, and the picture stays visible.
              className="absolute -top-2 -right-2 grid size-7 place-items-center rounded-full border border-line bg-surface-3 text-xs text-body shadow after:absolute after:-inset-2 active:bg-danger active:text-white"
            >
              <span aria-hidden>✕</span>
            </button>
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-2">
          <p className="truncate text-sm text-muted">{filename || `No ${noun} selected`}</p>
          {/* Which folder it came from: the same name exists under several. */}
          {browsesFolders && stored && <p className="truncate text-[11px] text-muted">{stored}</p>}
          <div className="flex flex-wrap gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              busy={uploading}
              onClick={() => inputRef.current?.click()}
            >
              {/* One short word either way, so Bypass keeps to the row beside it: the
                  icon and "No video selected" already say what the slot takes. */}
              {uploadingMany
                ? `${uploadingMany.at}/${uploadingMany.of}…`
                : uploading
                  ? 'Uploading…'
                  : filename
                    ? 'Replace'
                    : 'Upload'}
            </Button>
            {/* The folder on the Latent machine, for reference shots and masks
                that were never on the phone to begin with. */}
            {/* The same button as Replace beside it, not a bare word. */}
            <Button variant="secondary" size="xs" onClick={() => setPicking(true)}>
              {browsesFolders ? 'Browse folders' : 'From folder'}
            </Button>
            {bypass && (
              <button
                type="button"
                aria-pressed={bypass.on}
                onClick={bypass.onToggle}
                title={
                  bypass.only
                    ? 'Leaves this one out, and keeps it here'
                    : bypass.alongside.length > 0
                      ? `Bypasses this node and ${bypass.alongside.join(', ')}`
                      : 'Bypasses this node'
                }
                // The same shape as Replace and Browse folders beside it.
                className={cn(
                  'inline-flex h-8 items-center justify-center rounded-lg px-2 text-[13px] font-medium transition-colors',
                  bypass.on
                    ? 'bg-fuchsia-600 text-white'
                    : 'bg-surface-2 text-body hover:bg-surface-3 active:bg-surface-3',
                )}
              >
                {/* One word either way: the background says which. */}
                Bypass
              </button>
            )}
          </div>
          {bypass?.on && bypass.problem && (
            <p className="text-[11px] text-warn">{bypass.problem}</p>
          )}
        </div>
      </div>

      {/*
        The list itself, whenever one has been ticked.

        Under the field rather than inside the picker, because it is not a thing
        you set up and forget: it is what the slot is going to do over the next
        twelve renders, the tile it is on moves after every one of them, and
        watching that happen is how you know the batch is running at all.

        Drawn for a list of one too, which looks redundant beside the preview of
        that same picture and is not. Ticking one box and getting no visible
        change at all is indistinguishable from ticking one box and having it
        ignored — and "I ticked things and nothing iterated" is exactly how this
        reads when the only feedback is a strip that waits for a second entry.
        A slot with no list — the ordinary case, where you tapped a picture —
        still draws nothing.
      */}
      {batch.length > 0 && open && (
        <BatchStrip
          batch={batch}
          current={stored}
          folder={browsesFolders}
          onPick={onChange}
          onRemove={(reference) => setBatch(batch.filter((entry) => entry !== reference))}
          onClear={() => setBatch([])}
        />
      )}

      {browsesFolders ? (
        <FolderImagePicker
          open={picking}
          onClose={() => setPicking(false)}
          onPicked={onChange}
          batch={batch}
          onBatch={useBatch}
          kind={browseKindOf(field)}
        />
      ) : (
        <InputImagePicker
          open={picking}
          onClose={() => setPicking(false)}
          onPicked={onChange}
          batch={batch}
          onBatch={useBatch}
          onEdit={(image) => void editFromFolder(image)}
        />
      )}

      {/*
        No `capture` attribute: it forces the camera and hides the photo
        library, which is the wrong default when most img2img inputs are
        existing pictures. The OS sheet offers the camera anyway.
      */}
      <input
        ref={inputRef}
        type="file"
        // The slot's own kind: asking for images on a clip slot is what hid
        // every video in the phone's library.
        accept={acceptFor(kind)}
        // Several at once become the slot's list, one per run.
        multiple
        className="hidden"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          if (files.length > 1) {
            void acceptMany(files);
            return;
          }
          // A picture goes into the editor rather than up at once: a camera
          // roll photo almost never has the shape or orientation the workflow
          // wants, and fixing it here saves an upload and a wasted render.
          if (files[0]) accept(files[0]);
        }}
      />

      {pendingFile && (
        <ImageEditor
          file={pendingFile}
          onCancel={() => setPendingFile(null)}
          onDone={(edited) => {
            setPendingFile(null);
            void upload(edited);
          }}
        />
      )}

      <ErrorNote>{error}</ErrorNote>
      {uploading && <Spinner className="size-4 text-muted" />}
    </div>
  );
}

/**
 * The pictures a slot is working through, as a strip you can scroll.
 *
 * The one on deck is ringed; tapping any other jumps to it, which is what you
 * want when a run went wrong and you would like that photograph again rather
 * than eleven more presses of Generate to come back round to it. Jumping does
 * not reorder anything — the next run is still the one after whatever you
 * landed on, so the list keeps its order and only your place in it moves.
 *
 * Horizontal, and deliberately not a grid: this is a queue, and a queue reads
 * as a line. A grid of twelve thumbnails under an image field would also be
 * most of a phone screen for something that is not the picture you are
 * currently working on.
 */
function BatchStrip({
  batch,
  current,
  folder,
  onPick,
  onRemove,
  onClear,
}: {
  batch: string[];
  current: string;
  /** Folder references and plain input filenames are addressed differently. */
  folder: boolean;
  onPick: (reference: string) => void;
  onRemove: (reference: string) => void;
  onClear: () => void;
}) {
  return (
    <div className="space-y-1.5" data-testid="batch-strip">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] text-muted">
          {batch.length === 1
            ? 'One picture — every run uses it'
            : `${batch.length} pictures, one per run`}
        </span>
        <button type="button" onClick={onClear} className="shrink-0 text-[11px] text-accent">
          Clear
        </button>
      </div>

      {/*
        `touch-pan-x` so a sideways drag scrolls the strip and a vertical one
        still scrolls the form underneath it, rather than the strip swallowing
        both and pinning the page.
      */}
      <ul className="flex touch-pan-x gap-1.5 overflow-x-auto pb-1">
        {batch.map((reference, at) => {
          const on = reference === current;
          const name = reference.split('/').pop() ?? reference;
          return (
            <li key={`${reference}-${at}`} className="relative shrink-0">
              <button
                type="button"
                onClick={() => onPick(reference)}
                title={reference}
                aria-current={on}
                aria-label={`Use ${name} next`}
                className={cn(
                  'block size-14 overflow-hidden rounded-lg border bg-surface-2',
                  on ? 'border-accent ring-2 ring-accent/50' : 'border-line',
                )}
              >
                <img
                  src={
                    folder
                      ? browseThumbUrl(reference)
                      : imageUrl({ filename: reference, subfolder: '', type: 'input' }, 'webp;70')
                  }
                  alt=""
                  loading="lazy"
                  className="size-full object-cover"
                  onError={(event) => {
                    event.currentTarget.style.visibility = 'hidden';
                  }}
                />
              </button>
              {/*
                The remove control is a sibling of the tile, not a child: a
                button inside a button is invalid, and the browsers that render
                it anyway disagree about which one a tap belongs to.
              */}
              <button
                type="button"
                onClick={() => onRemove(reference)}
                aria-label={`Remove ${name} from the batch`}
                className="absolute -top-1 -right-1 grid size-4 place-items-center rounded-full bg-ink/80 text-[10px] leading-none text-muted"
              >
                ×
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Chip + sheet editor for numbers, combos and booleans                */
/* ------------------------------------------------------------------ */

export function formatValue(field: ParamField, value: WidgetValue): string {
  if (value === null || value === undefined || value === '') return '—';
  if (field.control === 'boolean') return value ? 'On' : 'Off';
  if (field.control === 'float') {
    const n = Number(value);
    return Number.isFinite(n) ? String(Number(n.toFixed(3))) : String(value);
  }
  const text = String(value);
  // Model filenames are long and the meaningful part is the end.
  if (field.role === 'model' || field.role === 'lora' || field.role === 'vae') {
    return (
      text
        .replace(/\.(safetensors|ckpt|pth|gguf|pt)$/i, '')
        .split(/[\\/]/)
        .pop() ?? text
    );
  }
  return text.length > 18 ? `${text.slice(0, 17)}…` : text;
}

/**
 * `block` fills its container and pushes the value to the right edge, so a grid
 * of chips lines its labels and values up into columns instead of scattering
 * them at whatever width each happens to be.
 */
export function FieldChip({
  field,
  value,
  onChange,
  block = false,
}: ControlProps & { block?: boolean }) {
  const [open, setOpen] = useState(false);

  const shell = block
    ? 'flex h-10 w-full min-w-0 items-center justify-between gap-1.5 rounded-lg border px-2.5'
    : 'flex h-10 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 whitespace-nowrap';

  if (field.control === 'boolean') {
    return (
      <button
        type="button"
        onClick={() => onChange(!value)}
        aria-pressed={Boolean(value)}
        className={cn(
          shell,
          value ? 'border-accent/50 bg-accent/15 text-accent' : 'border-line bg-surface text-muted',
        )}
      >
        <span className="min-w-0 truncate text-[11px]">{field.label}</span>
        <span className="shrink-0 text-sm font-medium">{value ? 'On' : 'Off'}</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(shell, 'border-line bg-surface active:bg-surface-2')}
      >
        <span className="min-w-0 truncate text-[11px] text-muted">{field.label}</span>
        <span
          className={cn(
            'shrink-0 truncate text-sm font-medium tabular-nums',
            block ? 'max-w-[55%]' : 'max-w-32',
          )}
        >
          {formatValue(field, value)}
        </span>
      </button>

      <Sheet open={open} onClose={() => setOpen(false)} title={field.label}>
        <FieldEditor field={field} value={value} onChange={onChange} />
      </Sheet>
    </>
  );
}

/** The full-size control shown inside a sheet. */
export function FieldEditor({ field, value, onChange }: ControlProps) {
  switch (field.control) {
    case 'combo':
      return <ComboEditor field={field} value={value} onChange={onChange} />;
    case 'int':
    case 'float':
      return <NumberEditor field={field} value={value} onChange={onChange} />;
    case 'boolean':
      return (
        <div className="flex items-center justify-between py-3">
          <span>{field.label}</span>
          <Toggle checked={Boolean(value)} onChange={onChange} />
        </div>
      );
    case 'textarea':
      return <PromptField field={field} value={value} onChange={onChange} />;
    case 'image':
      return <ImageField field={field} value={value} onChange={onChange} />;
    case 'folderImage':
      // The same field; only the folder behind its second button differs.
      return <ImageField field={field} value={value} onChange={onChange} />;
    case 'text':
    default:
      return (
        <input
          type="text"
          value={typeof value === 'string' ? value : String(value ?? '')}
          onChange={(event) => onChange(event.target.value)}
          className="w-full rounded-xl border border-line bg-surface px-4 py-3 focus:border-accent focus:outline-none"
        />
      );
  }
}

function NumberEditor({ field, value, onChange }: ControlProps) {
  const numeric = Number(value ?? field.defaultValue ?? 0);
  const current = Number.isFinite(numeric) ? numeric : 0;
  const isInt = field.control === 'int';
  const step = field.step ?? (isInt ? 1 : 0.01);

  /*
   * Two ranges, and the difference is the whole point.
   *
   * `min`/`max` are what ComfyUI will tolerate — steps up to 10000. Spanning
   * that on a phone-width slider gives ~40 steps per pixel, so the control is
   * decorative. `softMin`/`softMax` are the range people actually work in; the
   * toggle below reaches the full one when it is genuinely needed, and the
   * number field always accepts anything within the hard limits.
   */
  const [fullRange, setFullRange] = useState(false);
  const hasSoftRange = field.softMin !== undefined && field.softMax !== undefined;

  const sliderMin = (fullRange || !hasSoftRange ? field.min : field.softMin) ?? field.min ?? 0;
  const sliderMax = (fullRange || !hasSoftRange ? field.max : field.softMax) ?? field.max ?? 0;
  const showSlider =
    Number.isFinite(sliderMin) && Number.isFinite(sliderMax) && sliderMax > sliderMin;

  // A value nudged past the soft range from elsewhere must still be visible on
  // the slider rather than pinned silently at one end.
  const outsideSoftRange = hasSoftRange && (current < sliderMin || current > sliderMax);

  return (
    <div className="space-y-5 py-2">
      <NumericInput
        value={current}
        onChange={onChange}
        integer={isInt}
        min={field.min}
        max={field.max}
        step={step}
        aria-label={field.label}
        className="w-full text-center text-2xl font-semibold"
      />

      {showSlider && (
        <input
          type="range"
          min={outsideSoftRange ? (field.min ?? sliderMin) : sliderMin}
          max={outsideSoftRange ? (field.max ?? sliderMax) : sliderMax}
          step={step}
          value={current}
          onChange={(event) => onChange(Number(event.target.value))}
          className="h-11 w-full accent-[var(--color-accent)]"
          aria-label={`${field.label} slider`}
        />
      )}

      <div className="flex items-center justify-between text-xs text-muted">
        <span className="tabular-nums">
          {showSlider ? `${trim(sliderMin)} – ${trim(sliderMax)}` : 'No limit'}
        </span>
        {hasSoftRange && (
          <button
            type="button"
            onClick={() => setFullRange((current) => !current)}
            className="rounded-lg px-2 py-1 text-accent active:bg-surface-2"
          >
            {fullRange
              ? 'Usual range'
              : `Full range (${trim(field.min ?? 0)}–${trim(field.max ?? 0)})`}
          </button>
        )}
      </div>

      {field.tooltip && <p className="text-sm text-muted">{field.tooltip}</p>}
    </div>
  );
}

/** Keep range labels short — `2048` not `2048.0000001`. */
function trim(value: number): string {
  return String(Number(value.toFixed(3)));
}

function ComboEditor({ field, value, onChange }: ControlProps) {
  const [filter, setFilter] = useState('');
  const workflowId = useContext(WorkflowContext);
  const declared = field.options ?? [];

  /*
   * A combo `/object_info` declares with *no* options is not a dropdown at all
   * — it is a node that fills its own list in from the browser, which is how
   * the Ollama nodes publish their model picker. Latent never loads those
   * extensions, so the list arrives empty and the picker becomes a dead end
   * saying "nothing matches" about a list that was never populated.
   *
   * Two answers, in order of preference: ask the source, and failing that let
   * the name be typed. The node takes a plain string either way.
   *
   * Asked only about what can be an Ollama model. Every empty list used to
   * end up there, and a dropdown for the number of segments in a video said
   * that Ollama was not answering.
   */
  const dynamic = declared.length === 0;
  const maybeOllama = /ollama/i.test(field.classType) || field.role === 'model';
  const fetched = useOllamaModels(workflowId, field.nodeId, dynamic && maybeOllama);
  const options = dynamic ? (fetched.data?.models ?? []) : declared;

  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) => option.toLowerCase().includes(needle));
  }, [filter, options]);

  return (
    <div className="space-y-3">
      {dynamic && (
        <div className="space-y-2">
          <label className="block text-xs text-muted">
            {maybeOllama
              ? 'This node names its own choices, so they are read from the server rather than from the workflow. Type one if it is not listed.'
              : 'ComfyUI does not say what this node’s choices are. Type the one you want, exactly as the node has it.'}
          </label>
          <input
            type="text"
            value={typeof value === 'string' ? value : String(value ?? '')}
            onChange={(event) => onChange(event.target.value)}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-label={field.label}
            className="w-full rounded-xl border border-line bg-surface px-4 py-3 focus:border-accent focus:outline-none"
          />
          {fetched.isLoading && <p className="text-xs text-muted">Looking…</p>}
          {fetched.data && !fetched.data.ok && (
            <p className="text-xs text-warn">{fetched.data.message}</p>
          )}
          {fetched.isError && (
            <p className="text-xs text-warn">Could not reach that node’s server.</p>
          )}
        </div>
      )}

      {/* Model lists on a well-stocked server run to hundreds of entries. */}
      {options.length > 8 && (
        <input
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter…"
          className="w-full rounded-xl border border-line bg-surface px-4 py-3 focus:border-accent focus:outline-none"
        />
      )}

      <ul className="space-y-1">
        {filtered.map((option) => {
          const selected = option === value;
          return (
            <li key={option}>
              <button
                type="button"
                onClick={() => onChange(option)}
                className={cn(
                  'flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left',
                  selected ? 'bg-accent/15 text-accent' : 'active:bg-surface-2',
                )}
              >
                <span className="min-w-0 truncate">{option}</span>
                {selected && <span aria-hidden>✓</span>}
              </button>
            </li>
          );
        })}
        {filtered.length === 0 && !dynamic && (
          <li className="px-4 py-6 text-center text-sm text-muted">Nothing matches “{filter}”.</li>
        )}
      </ul>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  /**
   * Accessible name. Needed wherever the switch is not already described by
   * adjacent text a screen reader will reach — a `<label>` element cannot name a
   * button, so this is the only way to name one.
   */
  label?: string;
}) {
  const design = useDesign((state) => state.design);

  /*
   * One control under every design: a button that is a switch. What changes
   * is what is drawn inside it — Konsta's iOS switch, HeroUI's switch track —
   * so the name, the role and the state a screen reader hears are the same
   * whichever library is drawing, and so is everything that finds the switch
   * by them. The drawing is `inert`: Konsta's has a checkbox of its own inside,
   * which must not become a second thing to tab to.
   */
  if (design === 'ios') {
    return (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className="shrink-0 rounded-full"
      >
        <KonstaToggle
          component="span"
          checked={checked}
          readOnly
          inert
          aria-hidden
          className="pointer-events-none"
        />
      </button>
    );
  }

  if (design === 'hero') {
    const slots = switchVariants({ size: 'lg' });
    return (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={cn(slots.base(), 'shrink-0')}
      >
        <span className={slots.control()}>
          <span className={slots.thumb()} />
        </span>
      </button>
    );
  }

  if (design === 'shadcn') {
    return (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={cn(
          'inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-transparent shadow-xs transition-all outline-none',
          'focus-visible:ring-[3px] focus-visible:ring-accent/50',
          checked ? 'bg-accent' : 'bg-surface-3',
        )}
      >
        <span
          className={cn(
            'pointer-events-none block size-5 rounded-full ring-0 transition-transform',
            checked ? 'translate-x-[calc(100%+2px)] bg-white' : 'translate-x-0.5 bg-body',
          )}
        />
      </button>
    );
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-7 w-12 shrink-0 rounded-full transition-colors',
        checked ? 'bg-accent' : 'bg-surface-3',
      )}
    >
      {/*
        `left-0` is not decoration. An absolutely positioned box with `left`
        and `right` both auto sits at its *static* position, and a button
        centres its content — so the knob started in the middle of the track and
        the translate then carried it off the right-hand end.
      */}
      <span
        className={cn(
          'absolute top-1 left-0 size-5 rounded-full bg-white transition-transform',
          checked ? 'translate-x-6' : 'translate-x-1',
        )}
      />
    </button>
  );
}
