import { create } from 'zustand';

import type { GenerationRecord, LiveState, QueueState, ServerEvent } from '@latent/shared';

interface LiveStore {
  /** Our own socket to the Latent server. */
  socketConnected: boolean;
  live: LiveState;
  /**
   * When this client received the current `live` (its own clock).
   *
   * The job's ETA is measured on the server and arrives once per sampler step,
   * which for a slow model is every few seconds — long enough for a static
   * countdown to look frozen. Interpolating needs a start point, and it has to be
   * a local one: the server's timestamps come from a different clock, and on a
   * rented box that clock can be minutes off.
   */
  liveAt: number;
  queue: QueueState;
  /** Object URL of the most recent sampler preview frame. */
  previewUrl: string | null;
  /**
   * What that preview is: a still, or a short clip — KJNodes' preview override
   * sends a video model's frames so far as an MP4. See `previewKindOf`.
   */
  previewKind: PreviewKind;
  /** Generations that changed, so screens can react without polling. */
  lastGeneration: GenerationRecord | null;
  /**
   * The run that just finished, held so the result stays on screen.
   *
   * Without this the progress sheet unmounts the instant the job clears — which
   * is precisely the moment the user wants to look at the picture they were
   * waiting for. Cleared only when they dismiss it or the next job starts.
   */
  finished: GenerationRecord | null;

  applyEvent: (event: ServerEvent) => void;
  setPreview: (blob: Blob) => Promise<void>;
  clearPreview: () => void;
  dismissFinished: () => void;
  setSocketConnected: (connected: boolean) => void;
}

const initialLive: LiveState = {
  connected: false,
  comfyOnline: false,
  queueRemaining: 0,
  job: null,
  lastError: null,
};

export type PreviewKind = 'image' | 'video';

let previewSequence = 0;

/**
 * Whether a preview's bytes are a clip rather than a picture.
 *
 * They arrive with no type, and an `<img>` sniffs JPEG, PNG and WebP — animated
 * WebP included — by itself. An MP4 it cannot play, and that is what the
 * preview override sends for a video model. An MP4 opens with a box whose type,
 * at bytes 4–8, is `ftyp`.
 */
export async function previewKindOf(blob: Blob): Promise<PreviewKind> {
  try {
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const box = String.fromCharCode(...head.subarray(4, 8));
    return box === 'ftyp' ? 'video' : 'image';
  } catch {
    return 'image';
  }
}

export const useLiveStore = create<LiveStore>((set, get) => ({
  socketConnected: false,
  live: initialLive,
  liveAt: 0,
  queue: { running: [], pending: [] },
  previewUrl: null,
  previewKind: 'image',
  lastGeneration: null,
  finished: null,

  applyEvent: (event) => {
    switch (event.type) {
      case 'snapshot':
      case 'state': {
        const previous = get().live;
        const jobChanged = previous.job?.promptId !== event.data.job?.promptId;
        // A new job (or no job) invalidates the preview from the last one.
        if (jobChanged) get().clearPreview();
        /*
         * The finished result deliberately survives the next job starting.
         *
         * Clearing it here is what made a batch unwatchable: item one finished,
         * item two started in the same breath, and the picture was replaced by
         * an empty frame before anyone could look at it. It stays until
         * something better replaces it — the next finished run, or a preview
         * frame from the one now sampling.
         */
        set({ live: event.data, liveAt: Date.now() });
        break;
      }
      case 'queue':
        set({ queue: event.data });
        break;
      case 'generation': {
        const record = event.data;
        set({ lastGeneration: record });

        // Hold on to a run that has just ended so the UI can show its result
        // rather than snapping back to the form.
        //
        // Cancelling is excluded on purpose. You already know what happened —
        // you did it — so a card announcing the run you just stopped is noise,
        // and it used to say "Done" over an empty frame.
        const wasWatching = get().live.job?.promptId === record.promptId;
        const ended = record.status === 'completed' || record.status === 'failed';

        /*
         * A parameter study's shots are not results you asked to see.
         *
         * The result sheet exists because a single render finishing while you
         * look at the form was a picture you never got shown. A study renders
         * hundreds unattended, and presenting each one would mean a sheet
         * opening over whatever you were doing every few seconds — including
         * over the study's own rating screen, where it lands on top of the
         * thing you are tapping.
         */
        const fromStudy = record.source === 'study';

        if (record.status === 'cancelled' && get().finished?.id === record.id) {
          set({ finished: null });
        } else if (!fromStudy && ended && (wasWatching || get().finished?.id === record.id)) {
          set({ finished: record });
        }
        break;
      }
      default:
        break;
    }
  },

  dismissFinished: () => set({ finished: null }),

  setPreview: async (blob) => {
    // Read before anything is shown, and a later frame may overtake this one
    // while it is read: only the newest is kept.
    const sequence = ++previewSequence;
    const kind = await previewKindOf(blob);
    if (sequence !== previewSequence) return;
    const previous = get().previewUrl;
    const url = URL.createObjectURL(
      kind === 'video' ? new Blob([blob], { type: 'video/mp4' }) : blob,
    );
    set({ previewUrl: url, previewKind: kind });
    // Previews arrive several times a second; without this the tab leaks a
    // blob per frame.
    if (previous) URL.revokeObjectURL(previous);
  },

  clearPreview: () => {
    const previous = get().previewUrl;
    if (previous) URL.revokeObjectURL(previous);
    set({ previewUrl: null });
  },

  setSocketConnected: (connected) =>
    set((state) => ({
      socketConnected: connected,
      live: connected ? state.live : { ...state.live, connected: false },
    })),
}));

/** Convenience selectors — subscribing narrowly keeps re-renders cheap. */
export const selectJob = (state: LiveStore) => state.live.job;
export const selectComfyOnline = (state: LiveStore) => state.live.comfyOnline;
export const selectQueue = (state: LiveStore) => state.queue;
