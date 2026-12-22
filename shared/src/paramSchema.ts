import type {
  ApiWorkflow,
  ApiWorkflowNode,
  ComboChoices,
  InputOptions,
  InputSpec,
  NodeLink,
  ObjectInfo,
  WidgetValue,
} from './comfyTypes.js';
import {
  CUSTOM_COMBO_CLASS,
  customComboChoices,
  isCustomComboInternal,
  placeCustomCombos,
} from './customCombo.js';
import { hasLoraTags } from './loraTags.js';
import { bypassableNodes, bypassField, isBypassField } from './bypass.js';
import { imageOffField, isImageOffField, switchableImageNodes } from './imageOff.js';
import { producesAudio, producesVideo } from './media.js';
import {
  applySwitchValues,
  CHOICE_INPUT,
  isSwitchNode,
  panelLabel,
  switchPanelOf,
} from './workflowSwitches.js';
import type {
  ControlKind,
  FieldOverrides,
  FormSection,
  ParamField,
  ParamGroup,
  ParamRole,
  ParamSchema,
  ParamValues,
} from './paramTypes.js';

/* ------------------------------------------------------------------ */
/* Low-level helpers                                                   */
/* ------------------------------------------------------------------ */

/** A node input is a *link* when it is `[nodeId, slotIndex]`. Links aren't editable. */
export function isNodeLink(value: unknown): value is NodeLink {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    (typeof value[0] === 'string' || typeof value[0] === 'number') &&
    typeof value[1] === 'number'
  );
}

function isWidgetValue(value: unknown): value is WidgetValue {
  const t = typeof value;
  return t === 'string' || t === 'number' || t === 'boolean' || value === null;
}

function specType(spec: InputSpec | undefined): string | ComboChoices | undefined {
  /*
   * A combo declared the newer way — `["COMBO", { options: [...] }]`, as every
   * node written against ComfyUI's V3 API declares one — is the same thing as
   * the bare list older nodes use. Read as a type name, its choices were lost
   * and the dropdown became a box to type into.
   */
  if (spec?.[0] === 'COMBO') {
    const options = (specOptions(spec) as { options?: unknown }).options;
    if (Array.isArray(options)) return options as ComboChoices;
  }
  return spec?.[0];
}

function specOptions(spec: InputSpec | undefined): InputOptions {
  const opts = spec && spec.length > 1 ? (spec as [unknown, InputOptions])[1] : undefined;
  return opts && typeof opts === 'object' ? opts : {};
}

/** Look up an input's spec across required/optional (ignoring hidden inputs). */
function findInputSpec(
  objectInfo: ObjectInfo,
  classType: string,
  inputName: string,
): InputSpec | undefined {
  const def = objectInfo[classType];
  if (!def?.input) return undefined;
  return def.input.required?.[inputName] ?? def.input.optional?.[inputName];
}

/**
 * ComfyUI advertises huge seed ranges (up to 2^64-1) that JavaScript numbers
 * cannot represent. Clamp anything beyond the safe integer range.
 */
function safeNumber(n: number | undefined): number | undefined {
  if (n === undefined || !Number.isFinite(n)) return undefined;
  if (n > Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER;
  if (n < -Number.MAX_SAFE_INTEGER) return -Number.MAX_SAFE_INTEGER;
  return n;
}

/* ------------------------------------------------------------------ */
/* Workflow format validation                                          */
/* ------------------------------------------------------------------ */

export class WorkflowFormatError extends Error {
  override name = 'WorkflowFormatError';
}

/**
 * Accepts a parsed JSON blob and asserts it is an API-format workflow.
 *
 * The most common mistake by far is exporting the *UI* format ("Workflow >
 * Export") instead of "Export (API)" / "Save (API Format)". That file has a
 * `nodes` array and a `links` array, so we detect it and say exactly what to do
 * rather than failing with a confusing type error later.
 */
export function assertApiWorkflow(input: unknown): ApiWorkflow {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new WorkflowFormatError('That file is not a ComfyUI workflow (expected a JSON object).');
  }

  const obj = input as Record<string, unknown>;

  if (Array.isArray(obj.nodes) && ('links' in obj || 'last_node_id' in obj)) {
    throw new WorkflowFormatError(
      'This is a UI-format workflow. In ComfyUI use "Workflow → Export (API)" ' +
        '(older builds: enable Dev Mode, then "Save (API Format)") and import that file instead.',
    );
  }

  // Some exports wrap the graph, e.g. `{ "prompt": { ... } }`.
  const unwrapped =
    'prompt' in obj && obj.prompt && typeof obj.prompt === 'object' && !Array.isArray(obj.prompt)
      ? (obj.prompt as Record<string, unknown>)
      : obj;

  const entries = Object.entries(unwrapped);
  if (entries.length === 0) {
    throw new WorkflowFormatError('That workflow is empty.');
  }

  for (const [nodeId, node] of entries) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      throw new WorkflowFormatError(`Node "${nodeId}" is malformed.`);
    }
    const n = node as Record<string, unknown>;
    if (typeof n.class_type !== 'string') {
      throw new WorkflowFormatError(
        `Node "${nodeId}" has no class_type — this does not look like an API-format workflow.`,
      );
    }
    if (n.inputs !== undefined && (typeof n.inputs !== 'object' || n.inputs === null)) {
      throw new WorkflowFormatError(`Node "${nodeId}" has malformed inputs.`);
    }
  }

  return unwrapped as unknown as ApiWorkflow;
}

/* ------------------------------------------------------------------ */
/* Role detection                                                      */
/* ------------------------------------------------------------------ */

const SEED_INPUTS = new Set(['seed', 'noise_seed', 'rand_seed']);
const MODEL_INPUTS = new Set([
  'ckpt_name',
  'unet_name',
  'model_name',
  'model',
  'diffusion_model',
  'gguf_name',
]);
const LORA_INPUTS = new Set(['lora_name', 'lora_1', 'lora_2']);
const VAE_INPUTS = new Set(['vae_name']);

/**
 * How long the clip is, however the node chose to say it.
 *
 * Every video model names this differently — LTX and Wan call it `length`,
 * Hunyuan `num_frames`, VideoHelperSuite `frames` — and all of them mean the
 * same decision, which is the one you change most often in a video workflow.
 */
const LENGTH_INPUTS = new Set(['length', 'num_frames', 'video_frames', 'frames', 'frame_count']);
/** And how fast those frames are played back. */
const FRAME_RATE_INPUTS = new Set(['frame_rate', 'fps', 'framerate']);
/**
 * How long a generated sound runs.
 *
 * The audio models name it every way there is: `seconds` in ComfyUI's own
 * `EmptyLatentAudio`, `duration` and `length_seconds` around the music models,
 * `audio_length` in some TTS packs.
 */
const SECONDS_INPUTS = new Set([
  'seconds',
  'duration',
  'duration_seconds',
  'length_seconds',
  'audio_length',
  'audio_seconds',
]);

/** Nodes whose text inputs are prompt candidates even without a positive/negative link. */
function isTextEncodeClass(classType: string): boolean {
  return /CLIPTextEncode|TextEncode|PromptEncode/i.test(classType);
}

/** The stock classes whose `image` widget is a file picker over the input folder. */
const IMAGE_UPLOAD_CLASSES = new Set(['loadimage', 'loadimagemask', 'imageonlycheckpointloader']);

/**
 * An `image` widget that means "a picture uploaded to ComfyUI's input folder".
 *
 * Matched exactly, not by prefix. `LoadImage` is a prefix of
 * `LoadImageFromFolder`, whose `image` holds `output/monday/render.png` — a
 * path into a folder, not a filename in the input directory. Classifying that
 * as an upload gave it the ordinary picker, which then wrote a bare filename
 * into it and the node refused the prompt.
 *
 * Anything else that really is an upload says so itself: ComfyUI marks those
 * widgets `image_upload: true`, which is the check above and the reliable one.
 */
function isImageLoaderInput(classType: string, inputName: string, options: InputOptions): boolean {
  if (options.image_upload === true) return true;
  return IMAGE_UPLOAD_CLASSES.has(classType.toLowerCase()) && inputName === 'image';
}

/**
 * comfyllama's fields that hold `root/relative/path.ext` rather than a value.
 *
 * `LoadImageFromFolder` has one; the reference picker has fifteen, of three
 * different kinds. Without this they are STRING inputs like any other and
 * Latent draws them as text boxes — a path somebody would have to type from
 * memory, which is no way to choose a picture.
 */
const FOLDER_IMAGE_CLASS = 'LoadImageFromFolder';
/** The reference picker, and the prompt writer with the same slots. */
export const REFERENCE_PICKER_CLASSES = new Set([
  'MiniMaxH3ReferencePicker',
  'ReferencePromptWriter',
]);

/** Which kind of file a browsed slot takes, from the name of the slot. */
export function browseKindOf(field: {
  classType: string;
  inputName: string;
}): 'image' | 'video' | 'audio' {
  if (!REFERENCE_PICKER_CLASSES.has(field.classType)) return 'image';
  if (field.inputName.startsWith('video_')) return 'video';
  if (field.inputName.startsWith('audio_')) return 'audio';
  return 'image';
}

function isFolderImageInput(classType: string, inputName: string): boolean {
  if (classType === FOLDER_IMAGE_CLASS) return inputName === 'image';
  if (!REFERENCE_PICKER_CLASSES.has(classType)) return false;
  return /^(picture|video|audio)_\d+$/.test(inputName);
}

/**
 * Walk backwards from a conditioning input to the text nodes that feed it.
 *
 * A `positive` input rarely points straight at a CLIPTextEncode — it often goes
 * through ConditioningCombine, ControlNetApply, FluxGuidance and friends. We
 * follow links backwards (bounded, cycle-safe) and collect every node with an
 * editable text input we reach.
 */
function findTextSources(
  workflow: ApiWorkflow,
  startNodeId: string,
  polarity: 'positive' | 'negative',
  maxDepth = 6,
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const queue: { id: string; depth: number }[] = [{ id: startNodeId, depth: 0 }];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    if (seen.has(current.id) || current.depth > maxDepth) continue;
    seen.add(current.id);

    const node = workflow[current.id];
    if (!node) continue;

    /*
     * A node that has said what it is does not get guessed about. `Lora Input`
     * sits in the conditioning chain like a prompt node and is not one, and the
     * same goes for a LoRA loader whatever it is titled.
     */
    const claimed = TITLE_ROLES[(node._meta?.title ?? '').trim().toLowerCase()];
    const hasEditableText =
      claimed !== 'lora_text' &&
      !isLoraNodeClass(node.class_type) &&
      Object.entries(node.inputs ?? {}).some(
        ([name, value]) => typeof value === 'string' && (name === 'text' || name === 'prompt'),
      );
    if (hasEditableText) {
      found.push(current.id);
      // Keep walking: ConditioningCombine can merge two prompt nodes.
    }

    /*
     * A node carrying both conditionings is followed on one side only.
     *
     * Video models put one between the sampler and the text — LTXV's own
     * conditioning node takes `positive` and `negative` and hands both back —
     * and so do ControlNet's advanced appliers. Walking every input from there
     * reaches both prompts from both directions, which made the negative prompt
     * indistinguishable from the positive one: a video workflow offered two
     * boxes both labelled Prompt and no way to say what you did *not* want.
     */
    const carriesBoth = isNodeLink(node.inputs?.positive) && isNodeLink(node.inputs?.negative);

    for (const [name, value] of Object.entries(node.inputs ?? {})) {
      if (!isNodeLink(value)) continue;
      if (carriesBoth && (name === 'positive' || name === 'negative') && name !== polarity) {
        continue;
      }
      queue.push({ id: String(value[0]), depth: current.depth + 1 });
    }
  }

  return found;
}

interface PromptClassification {
  positive: Set<string>;
  negative: Set<string>;
}

/**
 * Classify text-producing nodes as positive or negative prompts.
 *
 * Primary signal: which sampler input they feed (`positive` vs `negative`).
 * Fallback for architectures with no negative input (Flux, SD3 in some
 * configurations): a lone text node is the positive prompt; with exactly two,
 * an empty one is the negative.
 */
function classifyPrompts(workflow: ApiWorkflow): PromptClassification {
  const positive = new Set<string>();
  const negative = new Set<string>();

  for (const node of Object.values(workflow)) {
    for (const [inputName, value] of Object.entries(node.inputs ?? {})) {
      if (!isNodeLink(value)) continue;
      const sourceId = String(value[0]);
      if (inputName === 'positive') {
        for (const id of findTextSources(workflow, sourceId, 'positive')) positive.add(id);
      } else if (inputName === 'negative') {
        for (const id of findTextSources(workflow, sourceId, 'negative')) negative.add(id);
      }
    }
  }

  // A node reached from both sides (e.g. one prompt wired to both) is ambiguous;
  // treat it as positive so the user still gets a prompt box.
  for (const id of positive) negative.delete(id);

  if (positive.size === 0) {
    const textNodes = Object.entries(workflow).filter(
      ([, node]) =>
        isTextEncodeClass(node.class_type) &&
        Object.entries(node.inputs ?? {}).some(
          ([name, value]) => typeof value === 'string' && (name === 'text' || name === 'prompt'),
        ),
    );

    if (textNodes.length === 1) {
      positive.add(textNodes[0]![0]);
    } else if (textNodes.length === 2) {
      const empty = textNodes.filter(([, node]) =>
        Object.entries(node.inputs ?? {}).some(
          ([name, value]) =>
            (name === 'text' || name === 'prompt') &&
            typeof value === 'string' &&
            value.trim() === '',
        ),
      );
      if (empty.length === 1) {
        const negId = empty[0]![0];
        negative.add(negId);
        for (const [id] of textNodes) if (id !== negId) positive.add(id);
      } else {
        // Can't tell them apart — offer both as prompts rather than guessing wrong.
        for (const [id] of textNodes) positive.add(id);
      }
    }
  }

  return { positive, negative };
}

/**
 * Titles that say outright what a node is for.
 *
 * Every heuristic in this file is an inference from class names, input names
 * and wiring, and inference has a ceiling: a workflow can always be built in a
 * way none of it anticipates. A title is not an inference. Name the node
 * `Prompt` and that input *is* the prompt, whatever it is wired to and whatever
 * the node is called; name one `Lora Input` and it is the LoRA field. The
 * heuristics still run for every workflow that says nothing.
 */
const TITLE_ROLES: Record<string, ParamRole> = {
  prompt: 'prompt',
  'negative prompt': 'negative_prompt',
  'lora input': 'lora_text',
};

/** Input names that hold a node's own text, as opposed to a wired value. */
const TEXT_INPUTS = new Set(['text', 'prompt', 'string', 'value']);

/** The role a node's title claims, if it claims one. */
export function roleFromTitle(nodeTitle: string, inputName: string): ParamRole | null {
  if (!TEXT_INPUTS.has(inputName)) return null;
  return TITLE_ROLES[nodeTitle.trim().toLowerCase()] ?? null;
}

/**
 * A node whose job is loading LoRAs.
 *
 * It matters because several of them carry a *text* input — trigger words, a
 * tag string, a note about what the LoRA expects — and that text is not the
 * description of the picture. Treating it as the prompt put it under the prompt
 * box and, worse, handed it to the random draw, which would then overwrite a
 * LoRA's trigger words with a landscape.
 */
function isLoraNodeClass(classType: string): boolean {
  return /lora/i.test(classType);
}

/**
 * A text field that carries `<lora:name:0.8>` tags, or is named for LoRAs.
 *
 * These get a structured editor instead of a text box — typing tags by hand on a
 * phone is the single most tedious thing about driving a LoRA-heavy workflow.
 */
function isLoraTextInput(inputName: string, literal: WidgetValue): boolean {
  if (typeof literal !== 'string') return false;
  if (hasLoraTags(literal)) return true;
  return /lora/i.test(inputName);
}

function detectRole(
  classType: string,
  inputName: string,
  options: InputOptions,
  nodeId: string,
  prompts: PromptClassification,
  literal: WidgetValue,
  nodeTitle: string,
): ParamRole {
  // A title that says what the node is beats everything below it.
  const claimed = roleFromTitle(nodeTitle, inputName);
  if (claimed) return claimed;

  // Before either prompt check: a LoRA loader's own text is trigger words or a
  // tag string, not the description of the picture. Deliberately only `text`
  // and `prompt` — `lora_name` is a combo of installed files and stays one.
  if (isLoraNodeClass(classType) && (inputName === 'text' || inputName === 'prompt')) {
    return 'lora_text';
  }

  if ((inputName === 'text' || inputName === 'prompt') && prompts.negative.has(nodeId)) {
    return 'negative_prompt';
  }
  if ((inputName === 'text' || inputName === 'prompt') && prompts.positive.has(nodeId)) {
    return 'prompt';
  }
  if (isFolderImageInput(classType, inputName)) return 'folder_image';
  if (isImageLoaderInput(classType, inputName, options)) return 'image_input';
  if (SEED_INPUTS.has(inputName)) return 'seed';
  if (inputName === 'steps') return 'steps';
  if (inputName === 'cfg' || inputName === 'guidance' || inputName === 'cfg_scale') return 'cfg';
  if (inputName === 'sampler_name') return 'sampler';
  if (inputName === 'scheduler') return 'scheduler';
  if (inputName === 'denoise') return 'denoise';
  if (inputName === 'width') return 'width';
  if (inputName === 'height') return 'height';
  if (inputName === 'aspect_ratio') return 'aspect_ratio';
  if (inputName === 'megapixels') return 'megapixels';
  if (LENGTH_INPUTS.has(inputName)) return 'length';
  if (FRAME_RATE_INPUTS.has(inputName)) return 'frame_rate';
  if (SECONDS_INPUTS.has(inputName)) return 'seconds';
  if (classType === 'ReferencePromptWriter' && inputName === 'segments') return 'segments';
  if (inputName === 'batch_size') return 'batch_size';
  if (LORA_INPUTS.has(inputName)) return 'lora';
  if (VAE_INPUTS.has(inputName)) return 'vae';
  if (MODEL_INPUTS.has(inputName)) return 'model';
  // Checked after the combo-backed LoRA inputs above, so a real `lora_name`
  // dropdown stays a dropdown and only free text falls through to here.
  if (isLoraTextInput(inputName, literal)) return 'lora_text';
  return 'other';
}

/** Roles shown on the main screen, in the order they appear. */
const MAIN_ROLE_ORDER: ParamRole[] = [
  'prompt',
  'negative_prompt',
  'lora_text',
  'image_input',
  'folder_image',
  'model',
  'lora',
  'width',
  'height',
  'aspect_ratio',
  'megapixels',
  'length',
  'frame_rate',
  'seconds',
  'segments',
  'batch_size',
  'steps',
  'cfg',
  'sampler',
  'scheduler',
  'denoise',
  'seed',
];

/* ------------------------------------------------------------------ */
/* Control typing                                                      */
/* ------------------------------------------------------------------ */

interface TypedControl {
  control: ControlKind;
  options?: string[];
  numericOptions?: boolean;
  min?: number;
  max?: number;
  step?: number;
  multiline?: boolean;
}

/** Derive the control from `/object_info`, falling back to the literal's own type. */
function typeControl(
  spec: InputSpec | undefined,
  options: InputOptions,
  literal: WidgetValue,
  role: ParamRole,
): TypedControl {
  const type = specType(spec);

  if (Array.isArray(type)) {
    /*
     * A combo's choices are usually strings, but they are allowed to be
     * numbers — `divisible_by: ([8, 16, 32, 64], …)`. Dropping those left the
     * field with no choices at all, which reads exactly like the dynamic
     * combos some nodes declare empty, so the picker turned into a free-text
     * box. They are shown as text and converted back on the way out.
     */
    const usable = type.filter(
      (value): value is string | number => typeof value === 'string' || typeof value === 'number',
    );
    const numericOptions = usable.length > 0 && usable.every((v) => typeof v === 'number');
    const opts = usable.map(String);
    // An image combo on LoadImage is really a file picker.
    if (role === 'image_input') return { control: 'image', options: opts };
    if (role === 'folder_image') return { control: 'folderImage' };
    return { control: 'combo', options: opts, numericOptions };
  }

  // Before the type switch: this one is a STRING and would otherwise become a
  // plain text box, which is a path somebody has to type from memory.
  if (role === 'folder_image') return { control: 'folderImage' };

  switch (type) {
    case 'INT':
      return {
        control: 'int',
        min: safeNumber(options.min),
        max: safeNumber(options.max),
        step: safeNumber(options.step) ?? 1,
      };
    case 'FLOAT':
      return {
        control: 'float',
        min: safeNumber(options.min),
        max: safeNumber(options.max),
        step: safeNumber(options.step) ?? 0.1,
      };
    case 'BOOLEAN':
      return { control: 'boolean' };
    case 'STRING':
      return options.multiline ? { control: 'textarea', multiline: true } : { control: 'text' };
    default:
      break;
  }

  // Unknown node type (or a custom type): infer from the value we were given.
  // `folder_image` is not checked again here — it was settled above the switch,
  // before STRING could claim it as a text box.
  if (role === 'image_input') return { control: 'image' };
  if (typeof literal === 'boolean') return { control: 'boolean' };
  if (typeof literal === 'number') {
    return Number.isInteger(literal)
      ? { control: 'int', step: 1 }
      : { control: 'float', step: 0.1 };
  }
  if (role === 'prompt' || role === 'negative_prompt') {
    return { control: 'textarea', multiline: true };
  }
  if (typeof literal === 'string' && literal.length > 60) {
    return { control: 'textarea', multiline: true };
  }
  return { control: 'text' };
}

/* ------------------------------------------------------------------ */
/* Practical slider ranges                                             */
/* ------------------------------------------------------------------ */

/**
 * The range each role is actually used in, as opposed to what the node will
 * tolerate.
 *
 * ComfyUI reports `steps: 1..10000` and `cfg: 0..100`. Mapped onto a phone-width
 * slider that is roughly 40 steps per pixel — you cannot select 25. These bounds
 * are what the slider spans; the true `/object_info` limits still apply to typed
 * input and are reachable via the UI's full-range toggle.
 */
const PRACTICAL_RANGES: Partial<Record<ParamRole, [number, number]>> = {
  steps: [1, 60],
  cfg: [1, 20],
  denoise: [0, 1],
  width: [256, 2048],
  height: [256, 2048],
  // 0.26 MP is SD1.5's native size, 1.0 SDXL's and Flux's; past 4 the node is
  // being asked for something no consumer card renders in one pass.
  megapixels: [0.25, 4],
  /*
   * A video model's frame count is quantised — LTX wants 8n+1, Wan 4n+1 — and
   * the node reports that as a step, which the slider already honours. The
   * bounds are what a single pass on one card actually renders: a second or two
   * at the low end, and about ten seconds at the high one.
   */
  length: [1, 257],
  frame_rate: [4, 60],
  batch_size: [1, 8],
};

/** Inputs recognised by name rather than role, mostly on custom nodes. */
const PRACTICAL_RANGES_BY_NAME: Record<string, [number, number]> = {
  strength_model: [-1, 2],
  strength_clip: [-1, 2],
  strength: [-1, 2],
  guidance: [0, 10],
  shift: [1, 12],
  start_at_step: [0, 60],
  end_at_step: [0, 60],
};

interface SoftRange {
  softMin?: number;
  softMax?: number;
}

function deriveSoftRange(
  role: ParamRole,
  inputName: string,
  control: ControlKind,
  hardMin: number | undefined,
  hardMax: number | undefined,
  defaultValue: WidgetValue,
): SoftRange {
  if (control !== 'int' && control !== 'float') return {};
  // A seed has no meaningful "usual range" — it gets a dice button, not a slider.
  if (role === 'seed') return {};

  const preset = PRACTICAL_RANGES[role] ?? PRACTICAL_RANGES_BY_NAME[inputName];
  let softMin: number;
  let softMax: number;

  if (preset) {
    [softMin, softMax] = preset;
  } else {
    const hardSpan = hardMin !== undefined && hardMax !== undefined ? hardMax - hardMin : Infinity;
    // A range that is already tight enough to aim at needs no help.
    if (hardSpan <= 100) return {};

    // Nothing recognised: centre a workable window on the exported default, which
    // is by definition a value that made sense for this workflow.
    const base =
      typeof defaultValue === 'number' && Number.isFinite(defaultValue) ? defaultValue : 1;
    const spread = Math.max(Math.abs(base) * 2, control === 'int' ? 10 : 1);
    softMin = base - spread;
    softMax = base + spread;
  }

  // Never widen past what the node accepts.
  if (hardMin !== undefined) softMin = Math.max(softMin, hardMin);
  if (hardMax !== undefined) softMax = Math.min(softMax, hardMax);
  if (!(softMax > softMin)) return {};

  return { softMin, softMax };
}

/* ------------------------------------------------------------------ */
/* Labels                                                              */
/* ------------------------------------------------------------------ */

const ROLE_LABELS: Partial<Record<ParamRole, string>> = {
  prompt: 'Prompt',
  negative_prompt: 'Negative prompt',
  image_input: 'Input image',
  folder_image: 'Picture from a folder',
  model: 'Model',
  lora: 'LoRA',
  lora_text: 'LoRAs',
  vae: 'VAE',
  width: 'Width',
  height: 'Height',
  aspect_ratio: 'Aspect ratio',
  megapixels: 'Megapixels',
  length: 'Frames',
  frame_rate: 'Frames per second',
  batch_size: 'Batch size',
  steps: 'Steps',
  cfg: 'CFG',
  sampler: 'Sampler',
  scheduler: 'Scheduler',
  denoise: 'Denoise',
  seed: 'Seed',
};

/**
 * What a field is called, most specific answer first.
 *
 * A role label is the right answer nearly always — "Steps" reads better than
 * "steps" and far better than the node's own spelling of it. It is exactly
 * wrong where one node has *several* fields of the same role, because then the
 * role names all of them identically and the form becomes a column of controls
 * with one name between them.
 *
 * That is the reference picker: nine pictures, three videos and three audio
 * clips, every one of them `folder_image`, every one of them labelled "Picture
 * from a folder". You could not tell which slot you were filling, which is bad
 * enough on its own — and worse than it sounds, because the browser behind a
 * video slot offers clips and the one behind a picture slot offers pictures.
 * Fifteen identical labels made that look like a browser that could only ever
 * find pictures.
 *
 * So a field whose name already carries its own number keeps the number. Not
 * scoped to the picker: an input called `video_2` anywhere is the second video
 * of something, and "Video 2" is the right name for it wherever it turns up.
 */
function labelFor(inputName: string, role: ParamRole): string {
  const numbered = NUMBERED_SLOT.exec(inputName);
  if (numbered) {
    const [, kind, index] = numbered;
    return `${SLOT_NAMES[kind as keyof typeof SLOT_NAMES]} ${index}`;
  }
  return ROLE_LABELS[role] ?? humanise(inputName);
}

/** `picture_3`, `video_1`, `audio_2` — a slot and which one it is. */
const NUMBERED_SLOT = /^(picture|image|video|audio)_(\d+)$/;

/**
 * What each kind of slot is called.
 *
 * "Picture" rather than "Image" for the one that holds a still, because the
 * node's own inputs are `picture_1…9` and a label that disagrees with the
 * tooltip beside it is a label you have to translate. `image_N` maps to the
 * same word — it is the stock node's spelling of the same thing.
 */
const SLOT_NAMES = {
  picture: 'Picture',
  image: 'Picture',
  video: 'Video',
  audio: 'Audio',
} as const;

/** A switch panel's controls, ahead of everything else on the main form. */
function switchFields(
  nodeId: string,
  node: ApiWorkflowNode,
  panel: NonNullable<ReturnType<typeof switchPanelOf>>,
  before: number,
): ParamField[] {
  const base = {
    nodeId,
    classType: node.class_type,
    nodeTitle: panelLabel(panel),
    role: 'other' as ParamRole,
    group: 'main' as ParamGroup,
    hidden: false,
    unknownNodeType: false,
  };
  // Below every role's place, so the panel leads the form, in workflow order.
  const order = (index: number) => -1000 + before + index;
  if (panel.exclusive) {
    const value = node.inputs?.[CHOICE_INPUT];
    return [
      {
        ...base,
        id: `${nodeId}.${CHOICE_INPUT}`,
        inputName: CHOICE_INPUT,
        label: panelLabel(panel),
        control: 'combo',
        options: panel.items.map((item) => item.title),
        defaultValue: typeof value === 'string' ? value : (panel.items[0]?.title ?? ''),
        order: order(0),
      },
    ];
  }
  return panel.items.map((item, index) => ({
    ...base,
    id: `${nodeId}.${item.title}`,
    inputName: item.title,
    label: item.title,
    control: 'boolean' as const,
    defaultValue: node.inputs?.[item.title] === true,
    order: order(index),
  }));
}

/**
 * The constant nodes a workflow uses as its control panel.
 *
 * ComfyUI's Primitive Boolean, Float, Int and String nodes, and KJNodes'
 * constants, hold one value and hand it to whatever needs it. Given a title —
 * "Duration in secs", "Normal / Continue", "FrameGen multiplier" — they are
 * the settings the workflow's author put out front for whoever runs it, and
 * the title is the only thing that says what each one is. Left to the role
 * rules they were "Value · Duration in secs" among a few hundred fields in
 * Advanced. Untitled, a constant says nothing about itself and stays there.
 */
const CONSTANT_NODES =
  /^(Primitive(Boolean|Float|Int|String|StringMultiline)|INTConstant|FloatConstant|StringConstant(Multiline)?|AUSBOSS_NODES_(Integer|Float))$/;

function isTitledConstant(
  node: ApiWorkflowNode,
  def: ObjectInfo[string] | undefined,
  inputName: string,
): boolean {
  const constant = CONSTANT_NODES.test(node.class_type) && inputName === 'value';
  if (!constant && node.class_type !== CUSTOM_COMBO_CLASS) return false;
  const title = node._meta?.title?.trim();
  return Boolean(title && title !== node.class_type && title !== def?.display_name?.trim());
}

function humanise(name: string): string {
  // "Use LLM", not "Use llm": an acronym read as a word is a label to puzzle over.
  const spaced = name
    .replace(/[_-]+/g, ' ')
    .replace(/\bllm\b/gi, 'LLM')
    .trim();
  if (!spaced) return name;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function nodeTitleOf(node: ApiWorkflowNode, objectInfo: ObjectInfo): string {
  return (
    node._meta?.title?.trim() ||
    objectInfo[node.class_type]?.display_name?.trim() ||
    node.class_type
  );
}

/* ------------------------------------------------------------------ */
/* Schema construction                                                 */
/* ------------------------------------------------------------------ */

/**
 * Turn an API-format workflow into a mobile form definition.
 *
 * Pure: no I/O, no randomness. Every editable input becomes a field — nothing is
 * ever dropped. Recognised roles go to the main screen in a fixed order,
 * everything else lands in Advanced where the user can promote it.
 */
/**
 * Each "Use this picture" switch moved to straight after its own picture.
 *
 * Its order is its picture's plus a half, which is enough with one picture.
 * With two, both pictures share an order — they have the same role — so both
 * switches sorted after both pictures, and the first switch sat under the
 * second picture as if it were that one's.
 */
function besideTheirPictures(sorted: ParamField[]): ParamField[] {
  const switches = sorted.filter((field) => isImageOffField(field));
  if (switches.length === 0) return sorted;
  const out = sorted.filter((field) => !isImageOffField(field));
  for (const toggle of switches) {
    const picture = out.findIndex(
      (field) =>
        field.nodeId === toggle.nodeId &&
        (field.role === 'image_input' || field.role === 'folder_image'),
    );
    if (picture < 0) out.push(toggle);
    else out.splice(picture + 1, 0, toggle);
  }
  return out;
}

/** Where an App Mode dial's order starts: before anything a role places. */
const PINNED_ORDER = -100_000;

export function buildParamSchema(workflow: ApiWorkflow, objectInfo: ObjectInfo = {}): ParamSchema {
  const prompts = classifyPrompts(workflow);
  const fields: ParamField[] = [];
  const outputNodeIds: string[] = [];
  const missingNodeTypes = new Set<string>();

  // Stable iteration: ComfyUI node ids are numeric strings.
  const nodeIds = Object.keys(workflow).sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return a.localeCompare(b);
  });

  for (const nodeId of nodeIds) {
    const node = workflow[nodeId];
    if (!node) continue;

    /*
     * A workflow's own switch panel, as its author built it: the first thing
     * on the form, a switch per toggle and a choice for a pick-one panel. See
     * `workflowSwitches`.
     */
    const panel = switchPanelOf(node);
    if (panel) {
      fields.push(...switchFields(nodeId, node, panel, fields.length));
      continue;
    }

    const def = objectInfo[node.class_type];
    const unknownNodeType = def === undefined;
    if (unknownNodeType) missingNodeTypes.add(node.class_type);

    if (
      def?.output_node === true ||
      /^(SaveImage|PreviewImage|SaveAnimated)/i.test(node.class_type)
    ) {
      outputNodeIds.push(nodeId);
    }

    const nodeTitle = nodeTitleOf(node, objectInfo);

    for (const [inputName, value] of Object.entries(node.inputs ?? {})) {
      if (isNodeLink(value)) continue; // wired from another node
      if (!isWidgetValue(value)) continue; // object/array payloads aren't form-editable
      if (isCustomComboInternal(node.class_type, inputName)) continue;

      const spec = findInputSpec(objectInfo, node.class_type, inputName);
      // Known node, but the input isn't in its definition — a stale export or a
      // hidden input. Keep it, typed from its literal value.
      const options = specOptions(spec);
      const role = detectRole(
        node.class_type,
        inputName,
        options,
        nodeId,
        prompts,
        value,
        nodeTitle,
      );
      const typed = typeControl(spec, options, value, role);
      // Its choices are on the node, where the author typed them.
      const choices = customComboChoices(node);
      if (choices?.length) Object.assign(typed, { control: 'combo', options: choices });
      const soft = deriveSoftRange(role, inputName, typed.control, typed.min, typed.max, value);

      const mainIndex = MAIN_ROLE_ORDER.indexOf(role);
      /*
       * Inside a subgraph, only what its node puts out front. The author hid
       * the rest in there on purpose — the template a prompt writer fills, the
       * steps of a cleanup pass — and on the main form it read as a second
       * prompt and a third sampler. A picture is still a picture wherever it
       * is loaded.
       */
      const behind =
        nodeId.includes(':') &&
        !(node._meta?.promoted ?? []).includes(inputName) &&
        role !== 'image_input' &&
        role !== 'folder_image';
      const panel = !behind && role === 'other' && isTitledConstant(node, def, inputName);
      /*
       * Chosen in ComfyUI's App Mode: on the main form, first, in the order
       * they were chosen — whatever the role, and even inside a subgraph. The
       * workflow's author said these are the dials that matter.
       */
      const pinned = node._meta?.pinned?.[inputName];
      const isPinned = typeof pinned === 'number' && inputName !== 'control_after_generate';
      const group: ParamGroup =
        isPinned || (!behind && (mainIndex >= 0 || panel)) ? 'main' : 'advanced';

      fields.push({
        id: `${nodeId}.${inputName}`,
        nodeId,
        inputName,
        classType: node.class_type,
        nodeTitle,
        label: panel ? nodeTitle : labelFor(inputName, role),
        role,
        control: typed.control,
        // A switch saved empty takes what its node declares. Sent on as it is,
        // ComfyUI reads it as off, and a reference is gone without a word.
        defaultValue:
          value === null && typed.control === 'boolean' && typeof options.default === 'boolean'
            ? options.default
            : value,
        ...(typed.options ? { options: typed.options } : {}),
        ...(typed.numericOptions ? { numericOptions: true } : {}),
        ...(typed.min !== undefined ? { min: typed.min } : {}),
        ...(typed.max !== undefined ? { max: typed.max } : {}),
        ...(soft.softMin !== undefined ? { softMin: soft.softMin } : {}),
        ...(soft.softMax !== undefined ? { softMax: soft.softMax } : {}),
        ...(typed.step !== undefined ? { step: typed.step } : {}),
        ...(typed.multiline ? { multiline: true } : {}),
        ...(typeof options.tooltip === 'string' ? { tooltip: options.tooltip } : {}),
        group,
        // `control_after_generate` is ComfyUI's own seed-randomiser widget; our
        // seed control replaces it, so hide it rather than showing a duplicate.
        /*
         * Only ComfyUI's own duplicate widget, and nothing else.
         *
         * Four rules used to hide controls that could not affect the result
         * given the state of the node beside them: a chat node's image quality
         * with no picture wired, a reference slot's tag with nothing in it, the
         * aspect ratio of a latent taking its shape from a picture, the sampler
         * fields the intensity slider had taken over. Every one of them was
         * *true*, and together they were unusable — controls appearing and
         * vanishing as you touched the thing next to them, so the form was a
         * different shape every time you looked at it and you could never learn
         * where anything was. A setting that does nothing is a smaller problem
         * than a form you cannot build a habit around.
         *
         * `control_after_generate` stays hidden because it is not an idle
         * control: it is ComfyUI's own seed randomiser, and our seed control
         * replaces it outright. Showing it would be two controls for one thing,
         * which is a different fault from a control that is momentarily inert.
         */
        hidden: inputName === 'control_after_generate',
        // A titled constant goes after the fields the roles place, in the
        // order the workflow has them. A pinned field goes before all of them.
        order: isPinned
          ? PINNED_ORDER + pinned
          : panel
            ? MAIN_ROLE_ORDER.length + fields.length
            : group === 'main'
              ? mainIndex
              : fields.length,
        unknownNodeType,
        ...(node._meta?.section ? { section: node._meta.section } : {}),
        ...(isPinned ? { pinned } : {}),
      });
    }
  }

  /*
   * A switch beside every picture the workflow loads.
   *
   * Invented here rather than read off a node, because no node has one: a
   * loader's filename is a string and every string is a filename, so there is
   * no value meaning "not this time". The switch is what a form can offer
   * instead of dragging the link off in the editor. It sits immediately after
   * the picture it governs — half an order step is enough, the renumbering
   * below turns it back into an integer.
   */
  /*
   * App Mode is the whole main form, not just its top.
   *
   * Choosing inputs in ComfyUI's App Mode is saying "these are the dials", and
   * App Mode itself shows nothing else — so neither does the form: everything
   * not chosen goes to Advanced, where it stays reachable, in the sections
   * the canvas has. The form editor can still bring any of it back.
   */
  const appMode = fields.some((field) => field.pinned !== undefined);
  if (appMode) {
    for (const field of fields) {
      if (field.pinned !== undefined || field.group !== 'main') continue;
      field.group = 'advanced';
      field.order = fields.length + field.order;
    }
  }

  /*
   * A prompt is never behind the scenes. A workflow whose only prompt box is
   * inside a subgraph its author did not put out front still needs one on the
   * form — so with no prompt left there, the ones inside come back. Not in
   * App Mode, where leaving the prompt out was a choice.
   */
  if (!appMode && !fields.some((field) => field.role === 'prompt' && field.group === 'main')) {
    for (const field of fields) {
      if (field.role === 'prompt' || field.role === 'negative_prompt') {
        field.group = 'main';
        field.order = MAIN_ROLE_ORDER.indexOf(field.role);
      }
    }
  }

  for (const nodeId of switchableImageNodes({ version: 1, fields } as ParamSchema, workflow)) {
    const picture = fields.find(
      (field) => field.nodeId === nodeId && !isImageOffField(field) && !field.hidden,
    );
    if (!picture) continue;
    const switchField = imageOffField(nodeId, picture.nodeTitle, picture.order + 0.5);
    fields.push({ ...switchField, classType: picture.classType, group: picture.group });
  }

  /*
   * A Bypass switch on every node that can pass something through.
   *
   * Under the node's own heading in Advanced, first among its settings: it
   * decides whether the rest of them mean anything this run. A node that was
   * bypassed in the editor arrives with it on. See `bypass.ts`.
   */
  for (const nodeId of bypassableNodes(workflow, objectInfo)) {
    const node = workflow[nodeId]!;
    const own = fields.filter((field) => field.nodeId === nodeId && field.group === 'advanced');
    const first =
      own.length > 0 ? Math.min(...own.map((field) => field.order)) - 0.5 : fields.length;
    const title =
      node._meta?.title || objectInfo[node.class_type]?.display_name || node.class_type || nodeId;
    fields.push(bypassField(nodeId, title, node.class_type, node._meta?.bypassed === true, first));
  }

  // Renumber so main fields follow MAIN_ROLE_ORDER and advanced keeps graph order.
  const main = besideTheirPictures(
    fields.filter((f) => f.group === 'main').sort((a, b) => a.order - b.order),
  );
  /*
   * Advanced, as the canvas reads, where the canvas says: section by section,
   * then by where each node sits — so a group's settings come out in the
   * order its nodes are laid out in it. A workflow imported before positions
   * were kept has none, and keeps the order it always had.
   */
  const place = (field: ParamField) => workflow[field.nodeId]?._meta?.position;
  const advanced = besideTheirPictures(
    fields
      .filter((f) => f.group === 'advanced')
      .sort((a, b) => {
        const [pa, pb] = [place(a), place(b)];
        if (pa && pb && a.nodeId !== b.nodeId) {
          const sa = a.section?.order ?? Number.MAX_SAFE_INTEGER;
          const sb = b.section?.order ?? Number.MAX_SAFE_INTEGER;
          if (sa !== sb) return sa - sb;
          if (pa[1] !== pb[1]) return pa[1] - pb[1];
          if (pa[0] !== pb[0]) return pa[0] - pb[0];
        }
        return a.order - b.order;
      }),
  );
  main.forEach((f, i) => (f.order = i));
  advanced.forEach((f, i) => (f.order = i));

  // Disambiguate duplicate labels (two KSamplers both offering "Steps").
  labelDuplicates(main);
  labelDuplicates(advanced);

  return {
    version: 1,
    fields: [...main, ...advanced],
    outputNodeIds,
    capabilities: {
      img2img: fields.some((f) => f.role === 'image_input' && !f.hidden),
      seeded: fields.some((f) => f.role === 'seed' && !f.hidden),
      video: producesVideo(workflow),
      audio: producesAudio(workflow),
    },
    missingNodeTypes: [...missingNodeTypes].sort(),
  };
}

/** Two fields with the same label get their node title appended. */
function labelDuplicates(fields: ParamField[]): void {
  const counts = new Map<string, number>();
  for (const f of fields) counts.set(f.label, (counts.get(f.label) ?? 0) + 1);
  for (const f of fields) {
    if ((counts.get(f.label) ?? 0) > 1) f.label = `${f.label} · ${f.nodeTitle}`;
  }
}

/* ------------------------------------------------------------------ */
/* Overrides                                                           */
/* ------------------------------------------------------------------ */

/**
 * Apply the user's form customisations on top of a freshly derived schema.
 *
 * Kept separate from `buildParamSchema` so we can re-scan a workflow (after the
 * ComfyUI server's model lists change, say) without losing hand-tuned labels.
 */
export function applyOverrides(schema: ParamSchema, overrides: FieldOverrides = {}): ParamSchema {
  const sectionNamed = sectionsByTitle(schema.fields, overrides);
  const fields = schema.fields.map((field) => {
    // A Bypass switch is set from the workflow view and never shown on the
    // form, whatever an older form editor once stored for it.
    if (isBypassField(field)) return { ...field, hidden: true };
    const o = overrides[field.id];
    if (!o) return { ...field };
    return {
      ...field,
      ...(o.label !== undefined ? { label: o.label } : {}),
      ...(o.group !== undefined ? { group: o.group } : {}),
      ...(o.hidden !== undefined ? { hidden: o.hidden } : {}),
      ...(o.order !== undefined ? { order: o.order } : {}),
      ...(o.inputMode !== undefined ? { inputMode: o.inputMode } : {}),
      ...(o.points !== undefined ? { points: o.points } : {}),
      ...(o.width !== undefined ? { width: o.width } : {}),
      ...(o.section !== undefined ? { section: sectionNamed.get(o.section.trim()) } : {}),
    };
  });

  fields.sort((a, b) => {
    if (a.group !== b.group) return a.group === 'main' ? -1 : 1;
    return a.order - b.order;
  });

  return {
    ...schema,
    fields,
    capabilities: {
      img2img: fields.some((f) => f.role === 'image_input' && !f.hidden),
      seeded: fields.some((f) => f.role === 'seed' && !f.hidden),
      // Hiding a field cannot turn a video workflow into a still one: this is a
      // fact about the graph, not about the form.
      video: schema.capabilities?.video === true,
      audio: schema.capabilities?.audio === true,
    },
  };
}

/**
 * The sections a form editor's overrides can name, by title.
 *
 * A title the canvas already has means that group — so moving a dial "to
 * Prompts" puts it beside the prompts, colour and all. A title it does not
 * have is a section made up in Latent, placed after the canvas's own in the
 * order the overrides first name them. The empty title maps to no section.
 */
function sectionsByTitle(
  fields: ParamField[],
  overrides: FieldOverrides,
): Map<string, FormSection | undefined> {
  const named = new Map<string, FormSection | undefined>([['', undefined]]);
  let last = -1;
  for (const field of fields) {
    if (!field.section) continue;
    if (!named.has(field.section.title)) named.set(field.section.title, field.section);
    last = Math.max(last, field.section.order);
  }
  for (const override of Object.values(overrides)) {
    const title = override?.section?.trim();
    if (title === undefined || named.has(title)) continue;
    last += 1;
    named.set(title, { id: `own-${title.toLowerCase().replace(/\s+/g, '-')}`, title, order: last });
  }
  return named;
}

/** Every field's default, i.e. the values the workflow was exported with. */
export function defaultValues(schema: ParamSchema): ParamValues {
  const values: ParamValues = {};
  for (const field of schema.fields) values[field.id] = field.defaultValue;
  return values;
}

/* ------------------------------------------------------------------ */
/* Applying values back onto the graph                                 */
/* ------------------------------------------------------------------ */

export interface ApplyParamsOptions {
  /** Replace every unlocked seed field with a fresh random value. */
  randomizeSeeds?: boolean;
  /** Field ids whose seed must be kept exactly as given. */
  lockedSeedFields?: string[];
  /** Injectable for deterministic tests. */
  random?: () => number;
}

export interface ApplyParamsResult {
  workflow: ApiWorkflow;
  /** Seeds actually submitted, so the gallery can record what produced an image. */
  seeds: Record<string, number>;
}

/** Coerce a form value to the type the graph expects for that field. */
function coerce(field: ParamField, value: WidgetValue): WidgetValue {
  switch (field.control) {
    case 'int': {
      const n = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(n)) return field.defaultValue;
      let rounded = Math.round(n);
      if (field.min !== undefined) rounded = Math.max(field.min, rounded);
      if (field.max !== undefined) rounded = Math.min(field.max, rounded);
      return rounded;
    }
    case 'float': {
      const n = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(n)) return field.defaultValue;
      let clamped = n;
      if (field.min !== undefined) clamped = Math.max(field.min, clamped);
      if (field.max !== undefined) clamped = Math.min(field.max, clamped);
      return clamped;
    }
    case 'boolean':
      if (typeof value === 'boolean') return value;
      if (value === null || value === undefined || value === '') return field.defaultValue === true;
      return value === 'true' || value === 1;
    case 'combo': {
      if (value === null || value === undefined) return field.defaultValue;
      // A combo of numbers is shown as text and has to go back as a number:
      // the node compares against its own list, where `8` is not `"8"`.
      if (field.numericOptions) {
        const n = Number(value);
        return Number.isFinite(n) ? n : field.defaultValue;
      }
      return String(value);
    }
    case 'image':
    case 'text':
    case 'textarea':
    default:
      return value === null || value === undefined ? field.defaultValue : String(value);
  }
}

/** A random seed within the field's range, capped to JS-safe integers. */
function randomSeed(field: ParamField, random: () => number): number {
  const min = field.min !== undefined ? Math.max(0, field.min) : 0;
  const max = field.max !== undefined ? Math.min(field.max, Number.MAX_SAFE_INTEGER) : 0xffffffff;
  const span = Math.max(1, Math.min(max - min, Number.MAX_SAFE_INTEGER));
  return min + Math.floor(random() * span);
}

/**
 * Produce the graph to submit: the stored workflow with the user's values
 * written back into it. The stored workflow is never mutated.
 */
export function applyParams(
  workflow: ApiWorkflow,
  schema: ParamSchema,
  values: ParamValues,
  options: ApplyParamsOptions = {},
): ApplyParamsResult {
  const { randomizeSeeds = false, lockedSeedFields = [], random = Math.random } = options;
  const locked = new Set(lockedSeedFields);

  const next: ApiWorkflow = structuredClone(workflow);
  const seeds: Record<string, number> = {};

  for (const field of schema.fields) {
    // A switch panel's state is read by `applySwitchValues`, below.
    if (isSwitchNode(next[field.nodeId])) continue;
    // Latent's own switch, not one of the node's inputs — writing it would put
    // a `__image` key into the prompt that ComfyUI would rightly reject.
    if (isImageOffField(field) || isBypassField(field)) continue;
    const node = next[field.nodeId];
    if (!node?.inputs) continue;
    // Never overwrite an input that is wired from another node.
    if (isNodeLink(node.inputs[field.inputName])) continue;

    if (field.role === 'seed') {
      const provided = values[field.id];
      const useRandom = randomizeSeeds && !locked.has(field.id);
      const seed = useRandom
        ? randomSeed(field, random)
        : (coerce(field, provided ?? field.defaultValue) as number);
      node.inputs[field.inputName] = seed;
      seeds[field.id] = seed;
      continue;
    }

    // Untouched, it stays as it was — unless it is a switch saved empty.
    const lost = field.control === 'boolean' && node.inputs[field.inputName] === null;
    if (!(field.id in values) && !lost) continue;
    node.inputs[field.inputName] = coerce(field, values[field.id] ?? field.defaultValue);
  }

  // The workflow's own switches last: what one does wins over a field it sets.
  applySwitchValues(next, values, workflow);
  placeCustomCombos(next);
  return { workflow: next, seeds };
}

/** Convenience lookup used by the img2img / upscale flows. */
export function findFieldByRole(schema: ParamSchema, role: ParamRole): ParamField | undefined {
  return schema.fields.find((f) => f.role === role && !f.hidden);
}
