import { createHash, randomUUID } from 'node:crypto';

import fastifyMultipart from '@fastify/multipart';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type RouteHandlerMethod } from 'fastify';
import type { WebSocket } from 'ws';

import {
  BINARY_EVENT_PREVIEW_IMAGE,
  BINARY_IMAGE_TYPE_PNG,
  contentTypeOf as contentTypeFor,
  isNodeLink,
  isAudioOutputClass,
  isVideoOutputClass,
} from '@latent/shared';
import type { ApiWorkflow, ComfyImageRef, HistoryEntry } from '@latent/shared';
import {
  CHECKPOINTS,
  INPUT_IMAGES,
  LORAS,
  objectInfoFixture,
  UPSCALE_MODELS,
} from '@latent/shared/fixtures';

import { renderPlaceholderClip, renderPlaceholderWebm } from './gif.js';
import { renderPlaceholder } from './png.js';
import { renderPlaceholderWav } from './wav.js';

/**
 * A stand-in for a real ComfyUI server.
 *
 * It implements the routes and the WebSocket event sequence that Latent depends
 * on, closely enough that the whole app — import, generate, live progress,
 * gallery, queue, uploads — can be exercised end to end without a GPU. It is a
 * development and test tool, never part of a production deployment.
 */

interface QueuedPrompt {
  promptId: string;
  number: number;
  clientId: string;
  workflow: ApiWorkflow;
  /** As submitted; `preview_method` in it decides whether previews stream. */
  extraData: Record<string, unknown>;
}

export interface MockComfyOptions {
  /** Milliseconds per simulated sampler step. Lower is faster. */
  stepDelayMs?: number;
  /**
   * The server's own preview method, as `--preview-method` sets it.
   *
   * Off by default, as ComfyUI's is: previews stream only for a prompt whose
   * `extra_data.preview_method` asks for them, or when this is on.
   */
  previews?: boolean;
  logLevel?: string;
  /**
   * Demand `Authorization: Bearer <token>` (or Basic `vastai:<token>`), the way
   * a vast.ai instance behind its Caddy proxy does. Exercises the whole
   * authenticated-connection path without renting a GPU.
   */
  requireToken?: string;
  /**
   * Longest side of a rendered output.
   *
   * Raised by tests that care what happens to a big picture — an upscaled
   * 4000×4000 is what makes a gallery grid unsurvivable, and the default here
   * is deliberately small enough that nothing needs shrinking.
   */
  outputSize?: number;
  /**
   * A ComfyUI with no comfyllama in its `custom_nodes`.
   *
   * The default mock has it, because that is what these features are built
   * against and there is no way to drive the folder browser or the model
   * library without a far end that answers. This is the other case, and it is
   * the one worth a test of its own: everything under `/comfyllama/` 404s, the
   * way a stock install does, so what Latent says about it can be proved rather
   * than assumed.
   */
  withoutComfyllama?: boolean;
}

export interface MockComfy {
  app: FastifyInstance;
  listen(port: number, host?: string): Promise<string>;
  close(): Promise<void>;
}

const OUTPUT_SIZE = 384;
const PREVIEW_SIZE = 96;
/**
 * The start of an MP4 — the box that says what it is, `ftyp` — which is all
 * the phone reads to decide it has a clip rather than a picture. Not playable,
 * and not meant to be: the test is that it is offered to a video element.
 */
const MP4_HEADER = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypisom', 'ascii'),
  Buffer.alloc(12),
]);

export function createMockComfy(options: MockComfyOptions = {}): MockComfy {
  const outputSize = options.outputSize ?? OUTPUT_SIZE;
  const stepDelayMs = options.stepDelayMs ?? 35;
  const serverPreviews = options.previews ?? false;
  /** ComfyUI's `set_preview_method`: the prompt's choice, else the server's. */
  const previewsFor = (extraData: Record<string, unknown>) => {
    const asked = extraData.preview_method;
    if (asked === 'none') return false;
    if (asked === 'auto' || asked === 'latent2rgb' || asked === 'taesd') return true;
    return serverPreviews;
  };

  // Uploads as big as a real ComfyUI takes: a clip copied in to be cut is
  // routinely past Fastify's default 1 MB.
  const app = Fastify({
    logger: { level: options.logLevel ?? 'warn' },
    bodyLimit: 512 * 1024 * 1024,
  });
  const requiredToken = options.requireToken ?? null;

  /** Accepts either scheme vast.ai's proxy supports. */
  function tokenAccepted(header: string | undefined): boolean {
    if (!requiredToken) return true;
    if (!header) return false;

    if (header.startsWith('Bearer ')) return header.slice(7) === requiredToken;
    if (header.startsWith('Basic ')) {
      const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
      const separator = decoded.indexOf(':');
      return separator >= 0 && decoded.slice(separator + 1) === requiredToken;
    }
    return false;
  }

  const sockets = new Map<string, Set<WebSocket>>();
  const pending: QueuedPrompt[] = [];
  const history = new Map<string, HistoryEntry>();
  /** Images this mock has "produced" or had uploaded, keyed by `type/subfolder/filename`. */
  const files = new Map<string, Buffer>();

  /*
   * The pictures `/object_info` says are already in the input directory.
   *
   * A real ComfyUI lists what is on its disk, so every name a `LoadImage`
   * offers can be fetched. This mock listed them and had none of them, which
   * looks like nothing at all until something asks for one — the before/after
   * comparison fetches the picture an edit was made from, and against an empty
   * input directory it correctly concluded there was nothing to compare.
   */
  for (const [index, name] of INPUT_IMAGES.entries()) {
    // Portrait, and each a different size, so anything that lines two of them
    // up is doing it by the picture rather than by luck.
    files.set(`input//${name}`, renderPlaceholder(384, 512, `input#${index}`));
  }

  let running: QueuedPrompt | null = null;
  let interrupted = false;
  let promptCounter = 0;
  let draining = false;

  /* ---------------------------------------------------------------- */
  /* WebSocket plumbing                                                */
  /* ---------------------------------------------------------------- */

  function send(clientId: string, type: string, data: unknown): void {
    const payload = JSON.stringify({ type, data });
    for (const socket of sockets.get(clientId) ?? []) {
      if (socket.readyState === socket.OPEN) socket.send(payload);
    }
  }

  function sendBinary(clientId: string, image: Buffer): void {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(BINARY_EVENT_PREVIEW_IMAGE, 0);
    header.writeUInt32BE(BINARY_IMAGE_TYPE_PNG, 4);
    const frame = Buffer.concat([header, image]);
    for (const socket of sockets.get(clientId) ?? []) {
      if (socket.readyState === socket.OPEN) socket.send(frame, { binary: true });
    }
  }

  /** ComfyUI broadcasts queue depth to every client, not just the submitter. */
  function broadcastStatus(): void {
    const remaining = pending.length + (running ? 1 : 0);
    const payload = JSON.stringify({
      type: 'status',
      data: { status: { exec_info: { queue_remaining: remaining } } },
    });
    for (const set of sockets.values()) {
      for (const socket of set) {
        if (socket.readyState === socket.OPEN) socket.send(payload);
      }
    }
  }

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /* ---------------------------------------------------------------- */
  /* Execution simulation                                              */
  /* ---------------------------------------------------------------- */

  /** Rough topological order: a node runs after the nodes it links to. */
  function executionOrder(workflow: ApiWorkflow): string[] {
    const visited = new Set<string>();
    const order: string[] = [];

    const visit = (nodeId: string, stack: Set<string>): void => {
      if (visited.has(nodeId) || stack.has(nodeId)) return;
      stack.add(nodeId);
      const node = workflow[nodeId];
      if (node) {
        for (const value of Object.values(node.inputs ?? {})) {
          if (isNodeLink(value)) visit(String(value[0]), stack);
        }
      }
      stack.delete(nodeId);
      visited.add(nodeId);
      order.push(nodeId);
    };

    for (const nodeId of Object.keys(workflow)) visit(nodeId, new Set());
    return order;
  }

  function seedOf(workflow: ApiWorkflow): string {
    const parts: string[] = [];
    for (const node of Object.values(workflow)) {
      for (const [name, value] of Object.entries(node.inputs ?? {})) {
        if ((name === 'seed' || name === 'noise_seed') && typeof value === 'number') {
          parts.push(String(value));
        }
        if ((name === 'text' || name === 'prompt') && typeof value === 'string') {
          parts.push(value);
        }
      }
    }
    return parts.join('|') || 'default';
  }

  async function execute(job: QueuedPrompt): Promise<void> {
    const { promptId, clientId, workflow, extraData } = job;
    const previewsEnabled = previewsFor(extraData);
    const seed = seedOf(workflow);
    const order = executionOrder(workflow);
    const override = Object.values(workflow).find(
      (node) => node?.class_type === 'ModelPreviewOverrideKJ',
    );
    const outputs: HistoryEntry['outputs'] = {};

    send(clientId, 'execution_start', { prompt_id: promptId, timestamp: Date.now() });
    send(clientId, 'execution_cached', { prompt_id: promptId, nodes: [], timestamp: Date.now() });

    /*
     * A run that fails, for the screens that list failures: a prompt asking
     * for one with `[fail]` ends the way a node raising does in ComfyUI —
     * `execution_error`, naming the node and what it said.
     */
    if (JSON.stringify(workflow).includes('[fail]')) {
      await sleep(stepDelayMs);
      send(clientId, 'execution_error', {
        prompt_id: promptId,
        node_id: order[0] ?? null,
        node_type: 'LlamaServerConnect',
        exception_message: 'Could not reach llama-server at 127.0.0.1:8093',
        exception_type: 'RuntimeError',
      });
      history.set(promptId, {
        prompt: [0, promptId, workflow, extraData, []],
        outputs,
        status: { status_str: 'error', completed: false, messages: [] },
      });
      return;
    }

    for (const nodeId of order) {
      if (interrupted) break;
      const node = workflow[nodeId];
      if (!node) continue;

      send(clientId, 'executing', { prompt_id: promptId, node: nodeId });

      const steps = typeof node.inputs?.steps === 'number' ? node.inputs.steps : 0;
      if (steps > 0) {
        // A sampler: report per-step progress and stream previews, as ComfyUI does.
        for (let step = 1; step <= steps; step += 1) {
          if (interrupted) break;
          await sleep(stepDelayMs);
          send(clientId, 'progress', {
            prompt_id: promptId,
            node: nodeId,
            value: step,
            max: steps,
          });
          if (override && step % 2 === 0) {
            /*
             * KJNodes' Model Preview Override: its own message, base64 in
             * JSON, whatever the preview method — an MP4 of the frames so far
             * when it animates, a still otherwise — and ComfyUI's own preview
             * suppressed, as the node does by default.
             */
            const frames = Number(override.inputs?.preview_frames ?? 1);
            const bytes =
              frames > 1
                ? MP4_HEADER
                : renderPlaceholder(PREVIEW_SIZE, PREVIEW_SIZE, seed, step / steps);
            send(clientId, 'kj_preview_override', {
              node_id: nodeId,
              image: bytes.toString('base64'),
              mime: frames > 1 ? 'video/mp4' : 'image/jpeg',
              step,
              total: steps,
            });
          } else if (previewsEnabled && step % 2 === 0) {
            sendBinary(clientId, renderPlaceholder(PREVIEW_SIZE, PREVIEW_SIZE, seed, step / steps));
          }
        }
      } else {
        await sleep(Math.min(stepDelayMs, 20));
      }

      if (interrupted) break;

      // Text previews are output nodes too, but they emit words, not pictures.
      const isTextNode = /^(PreviewAny|ShowText)/.test(node.class_type);
      const isOutput =
        !isTextNode &&
        (objectInfoFixture[node.class_type]?.output_node === true ||
          /^(SaveImage|PreviewImage)/.test(node.class_type) ||
          isVideoOutputClass(node.class_type) ||
          isAudioOutputClass(node.class_type));

      if (node.class_type === 'LoadVideo') {
        /*
         * Core's Load Video reports a preview of the clip it loaded, as an
         * `input` file, the way the real node does (`preview_input_video`). It
         * is what the run read, not what it made, and must not be filed.
         */
        const file = String(node.inputs.file ?? '');
        const cut = file.lastIndexOf('/');
        const output = {
          images: [
            {
              filename: cut < 0 ? file : file.slice(cut + 1),
              subfolder: cut < 0 ? '' : file.slice(0, cut),
              type: 'input',
            },
          ],
          animated: [true],
        };
        outputs[nodeId] = output as (typeof outputs)[string];
        send(clientId, 'executed', { prompt_id: promptId, node: nodeId, output });
      } else if (isOutput && isAudioOutputClass(node.class_type)) {
        /*
         * A sound node, reported under `audio` the way ComfyUI reports one.
         *
         * A playable WAV rather than a labelled blob: the point of the mock is
         * that everything downstream of it is real, and "downstream" here ends
         * at a browser deciding whether it can play the file.
         */
        const seconds = findSeconds(workflow);
        const filename = `Latent_${String(job.number).padStart(5, '0')}_${nodeId}.wav`;
        files.set(`output//${filename}`, renderPlaceholderWav(String(seed), seconds));

        const output = {
          audio: [{ filename, subfolder: '', type: 'output', format: 'audio/wav' }],
        };
        outputs[nodeId] = output as (typeof outputs)[string];
        send(clientId, 'executed', { prompt_id: promptId, node: nodeId, output });
      } else if (isOutput && isVideoOutputClass(node.class_type)) {
        /*
         * A video node, reported the way its own pack reports one.
         *
         * The key matters and is not `images` for everybody: VideoHelperSuite
         * files its result under `gifs` whatever the container is, while core's
         * own WEBM saver uses `images` with an `.webm` inside. A client that
         * only reads one of those loses the output of a whole class of
         * workflow, so the mock produces both shapes.
         */
        const vhs = /VideoCombine/i.test(node.class_type);
        const frames = findFrameCount(workflow);
        const fps = findFrameRate(workflow);
        const size = Math.min(findOutputSize(workflow), 128);
        const filename = `Latent_${String(job.number).padStart(5, '0')}_${nodeId}.${vhs ? 'gif' : 'webm'}`;

        files.set(
          `output//${filename}`,
          vhs
            ? renderPlaceholderClip(size, size, String(seed), Math.min(frames, 16), fps)
            : renderPlaceholderWebm(String(seed)),
        );

        const file = {
          filename,
          subfolder: '',
          type: 'output',
          ...(vhs ? { format: 'image/gif', frame_rate: fps } : {}),
        };
        const output = vhs ? { gifs: [file] } : { images: [file] };
        outputs[nodeId] = output as (typeof outputs)[string];
        send(clientId, 'executed', { prompt_id: promptId, node: nodeId, output });
      } else if (isOutput) {
        const batch = typeof findBatchSize(workflow) === 'number' ? findBatchSize(workflow) : 1;
        const { width, height } = findOutputShape(workflow);
        const images: ComfyImageRef[] = [];
        for (let i = 0; i < batch; i += 1) {
          /*
           * Numbered from *this* job, not the live counter. Reading the shared
           * counter here named two prompts of one batch identically, because
           * both were submitted before either finished executing — real ComfyUI
           * never repeats an output filename, and neither should the mock.
           */
          const filename = `Latent_${String(job.number).padStart(5, '0')}_${nodeId}_${i}.png`;
          files.set(`output//${filename}`, renderPlaceholder(width, height, `${seed}#${i}`));
          images.push({ filename, subfolder: '', type: 'output' });
        }
        outputs[nodeId] = { images };
        send(clientId, 'executed', { prompt_id: promptId, node: nodeId, output: { images } });
      }

      /*
       * A "preview as text" node: an output with words in it and no pictures.
       * Real graphs use these to report what they decided, and a client that
       * only looks for images never sees them.
       */
      if (isTextNode) {
        // Reports on the *prompt*, the way a real preview node reports on
        // whatever it is wired to — this node has no settings of its own.
        const sampler = Object.values(workflow).find(
          (candidate) => typeof candidate.inputs?.steps === 'number',
        );
        const text = `seed=${seed} steps=${sampler?.inputs?.steps ?? 0}`;
        outputs[nodeId] = { text: [text] };
        send(clientId, 'executed', { prompt_id: promptId, node: nodeId, output: { text: [text] } });
      }
    }

    if (interrupted) {
      send(clientId, 'execution_interrupted', { prompt_id: promptId, node_id: null });
      history.set(promptId, {
        prompt: [0, promptId, workflow, extraData, []],
        outputs,
        status: { status_str: 'error', completed: false, messages: [] },
      });
      return;
    }

    // End of prompt: ComfyUI sends `executing: null` and then execution_success.
    send(clientId, 'executing', { prompt_id: promptId, node: null });
    send(clientId, 'execution_success', { prompt_id: promptId, timestamp: Date.now() });
    /*
     * The graph that ran, the way ComfyUI records it: `[number, id, prompt,
     * extra_data, outputs_to_execute]`. Latent does not read it, but a test
     * asking what was actually submitted has nowhere else to look.
     */
    history.set(promptId, {
      prompt: [0, promptId, workflow, extraData, []],
      outputs,
      status: { status_str: 'success', completed: true, messages: [] },
    });
  }

  /** How many frames the graph asked for, for a clip of a plausible length. */
  function findFrameCount(workflow: ApiWorkflow): number {
    for (const node of Object.values(workflow)) {
      for (const name of ['length', 'num_frames', 'frames']) {
        const value = node.inputs?.[name];
        if (typeof value === 'number' && value > 1) return Math.min(value, 64);
      }
    }
    return 8;
  }

  function findFrameRate(workflow: ApiWorkflow): number {
    for (const node of Object.values(workflow)) {
      for (const name of ['frame_rate', 'fps']) {
        const value = node.inputs?.[name];
        if (typeof value === 'number' && value > 0) return Math.min(value, 60);
      }
    }
    return 8;
  }

  /** How long the sound runs, capped so a test never renders a whole song. */
  function findSeconds(workflow: ApiWorkflow): number {
    for (const node of Object.values(workflow)) {
      for (const name of ['seconds', 'duration', 'length_seconds']) {
        const value = node.inputs?.[name];
        if (typeof value === 'number' && value > 0) return Math.min(value, 3);
      }
    }
    return 1;
  }

  function findBatchSize(workflow: ApiWorkflow): number {
    for (const node of Object.values(workflow)) {
      const value = node.inputs?.batch_size;
      if (typeof value === 'number' && value > 0) return Math.min(value, 8);
    }
    return 1;
  }

  /**
   * The size the graph asked for, when it asked for a bigger one.
   *
   * Real ComfyUI produces an output the size of its latent, and a test about
   * what happens to a *big* picture has no other way to ask for one — the
   * default here is deliberately small, because every pixel is drawn in
   * JavaScript and a suite full of megapixel renders is a slow suite. Only ever
   * upwards, so nothing that does not ask is affected. Capped, because a typo
   * in a workflow should not hang the mock.
   */
  function findOutputSize(workflow: ApiWorkflow): number {
    const { width, height } = findOutputShape(workflow);
    return Math.max(width, height);
  }

  /**
   * The shape of the picture, not just how big it is.
   *
   * Width and height are read separately so a workflow asking for 832x1216 gets
   * a portrait. It used to take the larger of the two for both, which made
   * every mock render square — fine until something downstream cared what shape
   * a picture was, and the gallery's tile layout cares a great deal.
   */
  function findOutputShape(workflow: ApiWorkflow): { width: number; height: number } {
    let width = outputSize;
    let height = outputSize;
    for (const node of Object.values(workflow)) {
      const w = node.inputs?.width;
      const h = node.inputs?.height;
      if (typeof w === 'number' && w > width) width = Math.min(w, 4096);
      if (typeof h === 'number' && h > height) height = Math.min(h, 4096);
    }
    return { width, height };
  }

  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      while (pending.length > 0) {
        const job = pending.shift();
        if (!job) break;
        running = job;
        interrupted = false;
        broadcastStatus();
        await execute(job);
        running = null;
        broadcastStatus();
      }
    } finally {
      draining = false;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Routes (registered at both `/x` and `/api/x`, like recent ComfyUI) */
  /* ---------------------------------------------------------------- */

  function route(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    handler: RouteHandlerMethod,
  ): void {
    // A stock ComfyUI has none of these, and Fastify's own 404 is exactly what
    // it answers with — which is the condition Latent's "install comfyllama"
    // message is written for, so it is left to happen rather than faked.
    if (options.withoutComfyllama && path.startsWith('/comfyllama/')) return;
    app.route({ method, url: path, handler });
    app.route({ method, url: `/api${path}`, handler });
  }

  const registerRoutes = async (): Promise<void> => {
    await app.register(fastifyMultipart);
    await app.register(fastifyWebsocket);

    // The proxy in front of a real vast.ai instance guards every route,
    // WebSocket upgrade included.
    app.addHook('onRequest', async (request, reply) => {
      if (tokenAccepted(request.headers.authorization)) return;
      await reply.code(401).send({ error: 'unauthorized' });
    });

    app.get('/ws', { websocket: true }, (socket, request) => {
      const clientId = String((request.query as { clientId?: string }).clientId ?? randomUUID());
      let set = sockets.get(clientId);
      if (!set) {
        set = new Set();
        sockets.set(clientId, set);
      }
      set.add(socket);

      socket.send(JSON.stringify({ type: 'status', data: { sid: clientId } }));
      broadcastStatus();

      socket.on('close', () => {
        set?.delete(socket);
        if (set && set.size === 0) sockets.delete(clientId);
      });
    });

    route('GET', '/object_info', async () => objectInfoFixture);

    route('GET', '/models/:folder', async (request, reply) => {
      const { folder } = request.params as { folder: string };
      if (folder === 'loras') return LORAS;
      if (folder === 'checkpoints') return CHECKPOINTS;
      if (folder === 'upscale_models') return UPSCALE_MODELS;
      return reply.code(404).send({ error: 'unknown model folder' });
    });

    route('GET', '/object_info/:classType', async (request, reply) => {
      const { classType } = request.params as { classType: string };
      const def = objectInfoFixture[classType];
      if (!def) return reply.code(404).send({ error: 'Unknown node type' });
      return { [classType]: def };
    });

    /*
     * VRAM moves with the work, as it does on a real box: a model is resident
     * while a prompt runs and the memory comes back afterwards. A flat reading
     * would make the monitor look like it worked without ever proving it.
     */
    route('GET', '/system_stats', async () => {
      const busy = running !== null;
      return {
        system: {
          os: 'posix',
          comfyui_version: '0.3.27-mock',
          python_version: '3.11.0 (mock)',
          ram_total: 32 * 1024 ** 3,
          ram_free: (busy ? 12 : 18) * 1024 ** 3,
        },
        devices: [
          {
            name: 'Mock GPU (no hardware)',
            type: 'cuda',
            vram_total: 24 * 1024 ** 3,
            vram_free: (busy ? 9 : 20) * 1024 ** 3,
          },
        ],
      };
    });

    /*
     * The power draw, as comfyllama would report it.
     *
     * Moves with the work like the VRAM above, and for the same reason: the
     * whole point of the reading is that it changes within a run, and a
     * constant would let a monitor that never actually samples still look
     * right. The idle figure is a card with a model resident and nothing to do.
     */
    route('GET', '/comfyllama/power', async () => ({
      gpus: [{ watts: running !== null ? 412.5 : 61.2, limit: 450 }],
      source: 'nvml',
    }));

    /*
     * The folder browser, as comfyllama would serve it.
     *
     * A tree rather than a flat list, because the browser's job is walking one:
     * `output` holds a `monday` folder with two renders in it and a clip beside
     * them, and `input` and `temp` are the two other roots any ComfyUI has. The
     * point of serving it here is that Latent only ever proxies these — which
     * folders may be read is decided on the machine that has them — so there is
     * no way to exercise the browser at all without a far end that answers.
     */
    const TREE: Record<string, { folders: string[]; files: string[] }> = {
      'output:': { folders: ['monday'], files: ['render_0001.png', 'a-clip.webm'] },
      'output:monday': { folders: [], files: ['render_0007.png', 'render_0008.png'] },
      'input:': { folders: [], files: ['reference.png'] },
      'temp:': { folders: [], files: [] },
      // A folder of its own, as COMFYLLAMA_IMAGE_ROOTS adds one: ComfyUI's
      // /view cannot serve what is in it.
      'clips:': { folders: [], files: ['holiday.webm'] },
    };

    route('GET', '/comfyllama/browse/roots', async () => ({
      roots: [
        { key: 'output', path: '/comfy/output' },
        { key: 'input', path: '/comfy/input' },
        { key: 'temp', path: '/comfy/temp' },
        { key: 'clips', path: '/media/clips' },
      ],
    }));

    route('GET', '/comfyllama/browse/list', async (request) => {
      const query = request.query as { root?: string; path?: string; q?: string; kind?: string };
      const root = query.root ?? 'output';
      const path = query.path ?? '';
      const here = TREE[`${root}:${path}`] ?? { folders: [], files: [] };
      const kind = query.kind ?? 'image';

      // The real one filters by what the slot can load, and by the search box.
      // Both matter to the browser's behaviour, so both are honoured here.
      const wanted = (name: string) =>
        kind === 'video' ? /\.(webm|mp4)$/.test(name) : /\.(png|jpg|jpeg|webp)$/.test(name);
      const matches = (name: string) =>
        query.q ? name.toLowerCase().includes(query.q.toLowerCase()) : true;

      const entry = (name: string) => ({
        name,
        path: path ? `${path}/${name}` : name,
        size: 1024,
        mtime: 1_700_000_000,
      });

      const files = here.files.filter((name) => wanted(name) && matches(name)).map(entry);
      return {
        kind,
        root,
        path,
        folders: here.folders.map(entry),
        files,
        truncated: false,
        total: files.length,
      };
    });

    // A clip or a sound from a browsable folder. Only the clips the tree lists.
    route('GET', '/comfyllama/browse/file', async (request, reply) => {
      const { root = '', path = '' } = request.query as { root?: string; path?: string };
      const cut = path.lastIndexOf('/');
      const folder = TREE[`${root}:${cut < 0 ? '' : path.slice(0, cut)}`];
      const name = cut < 0 ? path : path.slice(cut + 1);
      if (!folder?.files.includes(name) || !/\.(webm|mp4)$/.test(name)) {
        return reply.code(404).send({ error: 'There is nothing at that path.' });
      }
      return reply
        .header('content-type', 'video/webm')
        .header('accept-ranges', 'bytes')
        .send(renderPlaceholderWebm(path));
    });

    route('GET', '/comfyllama/browse/thumb', async (request, reply) => {
      const { path = 'thumb' } = request.query as { path?: string };
      return reply.header('content-type', 'image/png').send(renderPlaceholder(64, 64, path));
    });

    /*
     * What the chat asks about a reference. A file of a name the tree does not
     * hold is one that was uploaded, unless it says that it is missing.
     */
    route('GET', '/comfyllama/chat/look', async (request, reply) => {
      const { reference = '', frames, sound } = request.query as Record<string, string>;
      if (/missing/.test(reference)) {
        return reply.code(404).send({ error: `'${reference}' is not a file.` });
      }
      const kind = /\.(webm|mp4|mov)$/i.test(reference)
        ? 'video'
        : /\.(wav|mp3|flac)$/i.test(reference)
          ? 'audio'
          : 'image';
      const picture = `data:image/png;base64,${renderPlaceholder(8, 8, reference).toString('base64')}`;
      const hasSound = kind === 'audio' || (kind === 'video' && !/silent/.test(reference));
      return {
        kind,
        seconds: kind === 'image' ? null : 6.5,
        hasSound,
        pictures:
          kind === 'audio'
            ? []
            : Array.from({ length: kind === 'video' ? Number(frames ?? 6) : 1 }, () => picture),
        ...(sound === '1' && hasSound ? { sound: 'UklGRg==' } : {}),
      };
    });

    /** The Prompt Writer's instructions, and which segments a text lacks. */
    route('POST', '/comfyllama/chat/writer', async (request) => {
      const body = request.body as {
        duration: number;
        segments: number;
        system?: string;
        text?: string;
        references?: { label: string; soundLabel?: string }[];
      };
      const has = (what: string) => new RegExp(`=== ${what} ===`).test(body.text ?? '');
      const wanted =
        body.segments > 1
          ? ['SHARED', ...Array.from({ length: body.segments }, (_, at) => `SEGMENT ${at + 1}`)]
          : [];
      const labels = (body.references ?? []).flatMap((one) =>
        [one.label, one.soundLabel].filter(Boolean),
      );
      return {
        system: `${body.system || 'Write the prompt.'}\n${wanted.map((one) => `=== ${one} ===`).join('\n')}`,
        facts: `The video is ${body.duration} seconds long.\nThe references are: ${labels.join(', ')}.`,
        segments: body.segments,
        seconds: body.duration,
        about:
          body.segments > 1
            ? `${body.segments} segments, ${body.duration} s in all`
            : `${body.duration} s`,
        missing: body.text
          ? wanted
              .filter((one) => !has(one))
              .map((one) => (one === 'SHARED' ? 'the shared part' : one.toLowerCase()))
          : [],
        prompts: Array.from(
          { length: body.text ? body.segments : 0 },
          (_, at) => `[Shot 1] Prompt ${at + 1} of ${body.segments}: ${body.text}`,
        ),
      };
    });

    /*
     * The model library, as comfyllama would report it.
     *
     * One LoRA with a header worth reading and one without, because the
     * interesting case is the second: a `.ckpt` or a file trained by somebody
     * who wrote no metadata still has to appear in the list, with a name you
     * can write your own trigger words against.
     */
    route('GET', '/comfyllama/models', async (request) => {
      const folder = (request.query as { folder?: string }).folder ?? 'loras';
      if (folder !== 'loras') {
        return {
          folder,
          models: CHECKPOINTS.map((name) => ({
            name,
            size: 2 * 1024 ** 3,
            modified: Date.now() / 1000,
            trainedTags: [],
            baseModel: 'SD 1.5',
            title: null,
            description: null,
            networkDim: null,
            networkAlpha: null,
            clipSkip: null,
            trainImages: null,
            hasMetadata: true,
          })),
        };
      }

      return {
        folder,
        models: LORAS.map((name, index) => ({
          name,
          size: 144 * 1024 ** 2,
          modified: Date.now() / 1000,
          trainedTags: index === 0 ? ['a lighthouse', 'storm light'] : [],
          baseModel: index === 0 ? 'sdxl_base_v1-0' : null,
          title: index === 0 ? 'Lighthouses' : null,
          description: null,
          networkDim: index === 0 ? '64' : null,
          networkAlpha: index === 0 ? '32' : null,
          clipSkip: null,
          trainImages: index === 0 ? '180' : null,
          hasMetadata: index === 0,
        })),
      };
    });

    route('GET', '/comfyllama/models/hash', async () => ({
      sha256: 'b'.repeat(64),
    }));

    /*
     * Civitai, as far as Latent is concerned.
     *
     * Two endpoints because the client asks twice: the version by hash, then
     * the model behind it — which is where the creator's actual explanation
     * lives, and the half worth proving reaches the screen.
     */
    route('GET', '/civitai/model-versions/by-hash/:hash', async () => ({
      id: 456,
      modelId: 123,
      name: 'v2',
      baseModel: 'SDXL 1.0',
      trainedWords: ['lighthousestyle'],
      description: '<p>Fixed the hands.</p>',
      model: { name: 'Lighthouses', type: 'LORA' },
      images: [
        {
          url: `http://127.0.0.1:${process.env.MOCK_PORT ?? 8188}/civitai/image`,
          width: 832,
          height: 1216,
          nsfwLevel: 1,
          type: 'image',
          meta: { prompt: 'a lighthouse in a storm, dusk' },
        },
      ],
    }));

    route('GET', '/civitai/models/:id', async () => ({
      name: 'Lighthouses',
      type: 'LORA',
      description: '<p>Works best at 0.7. Fights with detail LoRAs.</p>',
      tags: ['style', 'landscape'],
      creator: { username: 'somebody' },
    }));

    /** The example picture itself, so the proxy has something to fetch. */
    route('GET', '/civitai/image', async (_request, reply) =>
      reply.header('content-type', 'image/png').send(renderPlaceholder(64, 96, 'example')),
    );

    route('POST', '/prompt', async (request, reply) => {
      const body = request.body as {
        prompt?: ApiWorkflow;
        client_id?: string;
        extra_data?: unknown;
      };

      if (!body?.prompt || typeof body.prompt !== 'object') {
        return reply.code(400).send({ error: { message: 'No prompt provided' } });
      }

      // Mimic ComfyUI's validation error shape so error handling is exercised.
      for (const [nodeId, node] of Object.entries(body.prompt)) {
        if (!node?.class_type) {
          return reply.code(400).send({
            error: {
              type: 'invalid_prompt',
              message: 'Cannot execute because a node is missing a class_type.',
            },
            node_errors: {
              [nodeId]: { errors: [{ message: 'Missing class_type', details: '' }] },
            },
          });
        }
        if (!objectInfoFixture[node.class_type]) {
          return reply.code(400).send({
            error: { type: 'invalid_prompt', message: 'Prompt has an unknown node type.' },
            node_errors: {
              [nodeId]: {
                errors: [
                  {
                    message: `Node type not found: ${node.class_type}`,
                    details: 'Install the custom node.',
                  },
                ],
              },
            },
          });
        }
      }

      promptCounter += 1;
      const promptId = randomUUID();
      pending.push({
        promptId,
        number: promptCounter,
        clientId: body.client_id ?? 'anonymous',
        workflow: body.prompt,
        extraData:
          body.extra_data && typeof body.extra_data === 'object'
            ? (body.extra_data as Record<string, unknown>)
            : {},
      });

      /*
       * The prompt writer as it is on every run after its first: ComfyUI still
       * has the answer, and reports it before the reply to this very request.
       */
      for (const [nodeId, node] of Object.entries(body.prompt)) {
        if (node.class_type !== 'ReferencePromptWriter') continue;
        const idea = String(node.inputs.prompt ?? '');
        send(body.client_id ?? 'anonymous', 'executed', {
          prompt_id: promptId,
          node: nodeId,
          output: {
            answer: [`integrated_multimodal_description: [Shot 1] ${idea}, told at length.`],
            thinking: [`What would really happen in "${idea}"? Let me think that through.`],
          },
        });
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      broadcastStatus();
      void drain();

      return { prompt_id: promptId, number: promptCounter, node_errors: {} };
    });

    route('GET', '/queue', async () => ({
      queue_running: running ? [[running.number, running.promptId, running.workflow, {}, []]] : [],
      queue_pending: pending.map((job) => [job.number, job.promptId, job.workflow, {}, []]),
    }));

    route('POST', '/queue', async (request, reply) => {
      const body = (request.body ?? {}) as { clear?: boolean; delete?: string[] };
      if (body.clear) {
        pending.length = 0;
      } else if (Array.isArray(body.delete)) {
        for (const promptId of body.delete) {
          const index = pending.findIndex((job) => job.promptId === promptId);
          if (index >= 0) pending.splice(index, 1);
        }
      }
      broadcastStatus();
      return reply.code(200).send({});
    });

    route('POST', '/interrupt', async (_request, reply) => {
      if (running) interrupted = true;
      return reply.code(200).send({});
    });

    route('GET', '/history', async (request) => {
      const { max_items: maxItems } = request.query as { max_items?: string };
      const limit = Number(maxItems ?? 64);
      const entries = [...history.entries()].slice(-(Number.isFinite(limit) ? limit : 64));
      return Object.fromEntries(entries);
    });

    route('GET', '/history/:promptId', async (request) => {
      const { promptId } = request.params as { promptId: string };
      const entry = history.get(promptId);
      return entry ? { [promptId]: entry } : {};
    });

    route('GET', '/view', async (request, reply) => {
      const query = request.query as {
        filename?: string;
        subfolder?: string;
        type?: string;
        preview?: string;
      };
      if (!query.filename) return reply.code(400).send({ error: 'filename is required' });

      const key = `${query.type ?? 'output'}/${query.subfolder ?? ''}/${query.filename}`;
      const stored = files.get(key);
      if (!stored) return reply.code(404).send({ error: 'not found' });

      /*
       * Byte ranges, because a video is fetched in pieces.
       *
       * Real ComfyUI serves output files with aiohttp's own file response,
       * which honours `Range`; a mock that ignored it would let a bug through
       * in exactly the code path that decides whether a clip starts playing or
       * has to be downloaded first.
       */
      const contentType = contentTypeFor(query.filename);
      const rangeHeader = request.headers.range;
      const range =
        typeof rangeHeader === 'string' ? /^bytes=(\d+)-(\d*)$/.exec(rangeHeader) : null;
      if (range) {
        const start = Math.min(Number(range[1]), Math.max(0, stored.length - 1));
        const end = Math.min(range[2] ? Number(range[2]) : stored.length - 1, stored.length - 1);
        return reply
          .code(206)
          .header('content-type', contentType)
          .header('accept-ranges', 'bytes')
          .header('content-range', `bytes ${start}-${end}/${stored.length}`)
          .send(stored.subarray(start, end + 1));
      }
      if (contentType !== 'image/png') {
        return reply
          .header('content-type', contentType)
          .header('accept-ranges', 'bytes')
          .send(stored);
      }

      /*
       * `preview` re-encodes and does *not* resize — read the real thing:
       * ComfyUI opens the file, saves it as webp or jpeg at the given quality,
       * and every pixel stays where it was. This mock used to answer with a
       * 128×128 image, which quietly made the whole gallery look correct while
       * the real one was shipping full-size pictures to a phone.
       *
       * Real ComfyUI hands back webp; this hands back the same PNG, because
       * what matters downstream is the dimensions and there is no webp encoder
       * here to be honest with.
       */
      return reply.header('content-type', 'image/png').send(stored);
    });

    /*
     * Identical files, found the way comfyllama finds them: by content. The
     * mock's files are its renders and uploads, and two runs of one seed make
     * the same bytes, so the duplicates here are real ones. The scan finishes
     * at once; removal checks the kept copy is still there and identical.
     */
    let duplicateScan: Record<string, unknown> = { state: 'idle' };
    const fingerprint = (data: Buffer) => createHash('sha1').update(data).digest('hex');
    const splitKey = (key: string) => {
      const [root, subfolder, ...rest] = key.split('/');
      const name = rest.join('/');
      return { root: root!, path: subfolder ? `${subfolder}/${name}` : name, name };
    };
    const keyOf = (root: string, path: string) => {
      const cut = path.lastIndexOf('/');
      return cut < 0 ? `${root}//${path}` : `${root}/${path.slice(0, cut)}/${path.slice(cut + 1)}`;
    };
    const scanDuplicates = (roots: string[] | undefined, kinds: string[] | undefined) => {
      const extensions: Record<string, RegExp> = {
        image: /\.(png|jpe?g|webp|gif)$/i,
        video: /\.(webm|mp4|mov)$/i,
        audio: /\.(wav|mp3|flac)$/i,
      };
      const wanted = (kinds?.length ? kinds : Object.keys(extensions)).map(
        (kind) => extensions[kind],
      );
      const byHash = new Map<string, Record<string, unknown>[]>();
      let scanned = 0;
      [...files.entries()].forEach(([key, data], index) => {
        const file = splitKey(key);
        if (roots?.length ? !roots.includes(file.root) : file.root === 'temp') return;
        if (!wanted.some((pattern) => pattern?.test(file.name))) return;
        scanned += 1;
        const hash = fingerprint(data);
        const entry = { ...file, size: data.length, mtime: 1_700_000_000 + index };
        byHash.set(hash, [...(byHash.get(hash) ?? []), entry]);
      });
      const groups = [...byHash.entries()]
        .filter(([, same]) => same.length > 1)
        .map(([hash, same]) => ({ hash, size: same[0]!.size, files: same }));
      return {
        roots: roots?.length ? roots : ['output', 'input', 'clips'],
        kinds: kinds?.length ? kinds : Object.keys(extensions),
        scanned,
        truncated: false,
        stopped: false,
        groups,
        seconds: 0.01,
      };
    };

    route('GET', '/comfyllama/duplicates/scan', async () => duplicateScan);
    route('POST', '/comfyllama/duplicates/scan', async (request, reply) => {
      const body = (request.body ?? {}) as { roots?: string[]; kinds?: string[] };
      if (body.roots?.some((root) => !['output', 'input', 'temp', 'clips'].includes(root))) {
        return reply.code(400).send({ error: 'Not a folder this server offers.' });
      }
      duplicateScan = { state: 'done', result: scanDuplicates(body.roots, body.kinds) };
      return duplicateScan;
    });
    route('DELETE', '/comfyllama/duplicates/scan', async () => duplicateScan);
    route('POST', '/comfyllama/duplicates/remove', async (request) => {
      const body = (request.body ?? {}) as {
        remove?: { root: string; path: string; keep: { root: string; path: string } }[];
      };
      const requests = body.remove ?? [];
      const removing = new Set(requests.map((item) => keyOf(item.root, item.path)));
      const removed: { root: string; path: string }[] = [];
      const skipped: { root: string; path: string; reason: string }[] = [];
      for (const item of requests) {
        const key = keyOf(item.root, item.path);
        const keep = keyOf(item.keep.root, item.keep.path);
        const data = files.get(key);
        const kept = files.get(keep);
        const reason = !data
          ? 'That is not a file.'
          : !kept
            ? 'The copy to keep is not there.'
            : key === keep
              ? 'That is the copy being kept.'
              : removing.has(keep)
                ? 'The copy to keep is being removed too.'
                : fingerprint(data) !== fingerprint(kept)
                  ? 'The two files are no longer identical.'
                  : null;
        if (reason) {
          skipped.push({ root: item.root, path: item.path, reason });
          continue;
        }
        files.delete(key);
        removed.push({ root: item.root, path: item.path });
      }
      const result = duplicateScan.result as ReturnType<typeof scanDuplicates> | undefined;
      if (result) {
        const gone = new Set(removed.map((item) => keyOf(item.root, item.path)));
        result.groups = result.groups
          .map((group) => ({
            ...group,
            files: group.files.filter(
              (file) => !gone.has(keyOf(String(file.root), String(file.path))),
            ),
          }))
          .filter((group) => group.files.length > 1);
      }
      return { removed, skipped };
    });

    route('POST', '/upload/image', async (request, reply) => {
      const file = await (
        request as unknown as {
          file: () => Promise<{ filename: string; toBuffer(): Promise<Buffer> } | undefined>;
        }
      ).file();
      if (!file) return reply.code(400).send({ error: 'no image supplied' });

      const buffer = await file.toBuffer();
      const name = file.filename || `upload_${Date.now()}.png`;
      files.set(`input//${name}`, buffer);
      return { name, subfolder: '', type: 'input' };
    });
  };

  const ready = registerRoutes();

  return {
    app,
    async listen(port: number, host = '127.0.0.1') {
      await ready;
      return app.listen({ port, host });
    },
    async close() {
      await app.close();
    },
  };
}
