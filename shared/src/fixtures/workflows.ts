import type { ApiWorkflow } from '../comfyTypes.js';

/** Stock SD1.5 text-to-image — the "default" ComfyUI graph, API format. */
export const sd15Txt2Img: ApiWorkflow = {
  '3': {
    class_type: 'KSampler',
    inputs: {
      seed: 156680208700286,
      steps: 20,
      cfg: 8,
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1,
      model: ['4', 0],
      positive: ['6', 0],
      negative: ['7', 0],
      latent_image: ['5', 0],
    },
  },
  '4': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'v1-5-pruned-emaonly.safetensors' },
  },
  '5': {
    class_type: 'EmptyLatentImage',
    inputs: { width: 512, height: 512, batch_size: 1 },
  },
  '6': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'beautiful scenery nature glass bottle landscape', clip: ['4', 1] },
    _meta: { title: 'CLIP Text Encode (Prompt)' },
  },
  '7': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'text, watermark', clip: ['4', 1] },
    _meta: { title: 'CLIP Text Encode (Prompt)' },
  },
  '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
  '9': {
    class_type: 'SaveImage',
    inputs: { filename_prefix: 'ComfyUI', images: ['8', 0] },
  },
};

/** SDXL base + refiner: two samplers, so several fields share a label. */
export const sdxlBaseRefiner: ApiWorkflow = {
  '4': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' },
    _meta: { title: 'Base checkpoint' },
  },
  '5': {
    class_type: 'EmptyLatentImage',
    inputs: { width: 1024, height: 1024, batch_size: 1 },
  },
  '6': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'a photograph of an astronaut riding a horse', clip: ['4', 1] },
  },
  '7': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, low quality', clip: ['4', 1] } },
  '10': {
    class_type: 'KSamplerAdvanced',
    inputs: {
      add_noise: 'enable',
      noise_seed: 721897303308196,
      steps: 25,
      cfg: 8,
      sampler_name: 'euler',
      scheduler: 'normal',
      start_at_step: 0,
      end_at_step: 20,
      return_with_leftover_noise: 'enable',
      model: ['4', 0],
      positive: ['6', 0],
      negative: ['7', 0],
      latent_image: ['5', 0],
    },
    _meta: { title: 'Base sampler' },
  },
  '12': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'sd_xl_refiner_1.0.safetensors' },
    _meta: { title: 'Refiner checkpoint' },
  },
  '15': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'a photograph of an astronaut riding a horse', clip: ['12', 1] },
  },
  '16': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, low quality', clip: ['12', 1] } },
  '11': {
    class_type: 'KSamplerAdvanced',
    inputs: {
      add_noise: 'disable',
      noise_seed: 0,
      steps: 25,
      cfg: 8,
      sampler_name: 'euler',
      scheduler: 'normal',
      start_at_step: 20,
      end_at_step: 10000,
      return_with_leftover_noise: 'disable',
      model: ['12', 0],
      positive: ['15', 0],
      negative: ['16', 0],
      latent_image: ['10', 0],
    },
    _meta: { title: 'Refiner sampler' },
  },
  '17': { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['12', 2] } },
  '19': { class_type: 'SaveImage', inputs: { filename_prefix: 'SDXL', images: ['17', 0] } },
};

/** Image-to-image: has a LoadImage, so `capabilities.img2img` must be true. */
export const img2img: ApiWorkflow = {
  '1': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
  '2': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'v1-5-pruned-emaonly.safetensors' },
  },
  '3': { class_type: 'VAEEncode', inputs: { pixels: ['1', 0], vae: ['2', 2] } },
  '4': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'oil painting, thick brush strokes', clip: ['2', 1] },
  },
  '5': { class_type: 'CLIPTextEncode', inputs: { text: 'photo, realistic', clip: ['2', 1] } },
  '6': {
    class_type: 'KSampler',
    inputs: {
      seed: 42,
      steps: 20,
      cfg: 7.5,
      sampler_name: 'dpmpp_2m',
      scheduler: 'karras',
      denoise: 0.65,
      model: ['2', 0],
      positive: ['4', 0],
      negative: ['5', 0],
      latent_image: ['3', 0],
    },
  },
  '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['2', 2] } },
  '8': { class_type: 'SaveImage', inputs: { filename_prefix: 'img2img', images: ['7', 0] } },
};

/** Model-based upscale of an existing image — no sampler, no prompt. */
export const upscale: ApiWorkflow = {
  '1': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
  '2': { class_type: 'UpscaleModelLoader', inputs: { model_name: 'RealESRGAN_x4plus.pth' } },
  '3': {
    class_type: 'ImageUpscaleWithModel',
    inputs: { upscale_model: ['2', 0], image: ['1', 0] },
  },
  '4': { class_type: 'SaveImage', inputs: { filename_prefix: 'upscaled', images: ['3', 0] } },
};

/** Prompts routed through ConditioningCombine, so detection must walk backwards. */
export const combinedConditioning: ApiWorkflow = {
  '1': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' },
  },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'a castle', clip: ['1', 1] } },
  '3': { class_type: 'CLIPTextEncode', inputs: { text: 'at sunset', clip: ['1', 1] } },
  '4': {
    class_type: 'ConditioningCombine',
    inputs: { conditioning_1: ['2', 0], conditioning_2: ['3', 0] },
  },
  '5': { class_type: 'CLIPTextEncode', inputs: { text: 'ugly', clip: ['1', 1] } },
  '6': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
  '7': {
    class_type: 'KSampler',
    inputs: {
      seed: 1,
      steps: 20,
      cfg: 8,
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1,
      model: ['1', 0],
      positive: ['4', 0],
      negative: ['5', 0],
      latent_image: ['6', 0],
    },
  },
  '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['1', 2] } },
  '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'combined', images: ['8', 0] } },
};

/** Custom nodes that are not in `/object_info` — must degrade, not explode. */
export const unknownCustomNodes: ApiWorkflow = {
  '1': {
    class_type: 'SuperSecretSamplerXL',
    inputs: {
      magic_strength: 0.75,
      iterations: 12,
      mode: 'turbo',
      enabled: true,
      seed: 99,
      model: ['2', 0],
    },
    _meta: { title: 'Secret Sampler' },
  },
  '2': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'dreamshaperXL_v21.safetensors' },
  },
  '3': { class_type: 'SaveImage', inputs: { filename_prefix: 'custom', images: ['1', 0] } },
};

/**
 * A graph that reports as well as renders.
 *
 * "Preview as text" nodes are how a workflow tells you what it decided — the
 * prompt after a wildcard expanded, a caption a vision model wrote. They produce
 * an output with no images in it, which is exactly the case a client that only
 * looks for pictures gets wrong.
 */
export const withTextPreview: ApiWorkflow = {
  ...sd15Txt2Img,
  '10': {
    class_type: 'PreviewAny',
    inputs: { source: ['3', 0] },
    _meta: { title: 'What ran' },
  },
};

/** The wrong export format — used to test the error message. */
export const uiFormatWorkflow = {
  last_node_id: 9,
  last_link_id: 9,
  nodes: [{ id: 3, type: 'KSampler', pos: [863, 186] }],
  links: [[1, 4, 0, 3, 0, 'MODEL']],
  version: 0.4,
};

/**
 * A workflow that names its nodes by the convention.
 *
 * `Prompt` is the description of the picture and `Lora Input` is the field that
 * holds `<lora:…>` tags — stated outright rather than left to be inferred from
 * class names and wiring, which is what the convention is for.
 */
export const sd15WithLoraInput = {
  ...sd15Txt2Img,
  '6': {
    ...sd15Txt2Img['6'],
    _meta: { title: 'Prompt' },
  },
  '11': {
    class_type: 'CLIPTextEncode',
    inputs: {
      text: '<lora:pixel_art_xl.safetensors:0.8>',
      clip: ['4', 1],
    },
    _meta: { title: 'Lora Input' },
  },
};

/**
 * A workflow that asks a `llama-server` for something on the way through.
 *
 * The [comfyllama](https://github.com/alexrutz/comfyllama) nodes hold the
 * server's address as a widget, which is what Latent fills in from the
 * connection it is already using for the chat.
 */
export const withLlamaServer: ApiWorkflow = {
  ...sd15Txt2Img,
  '20': {
    class_type: 'LlamaServerConnect',
    inputs: {
      base_url: 'http://127.0.0.1:8080',
      timeout: 300,
      check_connection: true,
      model: 'auto',
      auth: 'auto',
      api_key: '',
      username: '',
      password: '',
    },
    _meta: { title: 'Connect to llama-server' },
  },
  '21': {
    class_type: 'LlamaServerChat',
    inputs: {
      server: ['20', 0],
      system: 'Rewrite the prompt.',
      prompt: 'a lighthouse',
    },
    _meta: { title: 'Rewrite' },
  },
};

/**
 * The two nodes comfyllama grew most recently, in one graph.
 *
 * The preset-chat node with its slots renamed and only three of six in use, and
 * the aspect-ratio latent whose `divisible_by` is a combo of numbers. Both are
 * cases where the form cannot be read off `/object_info` alone.
 */
export const withPresetChat: ApiWorkflow = {
  ...sd15Txt2Img,
  // Replaces the plain empty latent, so the picture's size comes from the ratio.
  '5': {
    class_type: 'EmptyLatentByAspectRatio',
    inputs: {
      aspect_ratio: '3:2',
      megapixels: 1,
      divisible_by: 64,
      batch_size: 1,
      latent_format: 'SD1.5 / SDXL (4 channels)',
    },
    _meta: { title: 'Empty Latent (Aspect Ratio)' },
  },
  '20': {
    class_type: 'LlamaServerConnect',
    inputs: {
      base_url: 'http://127.0.0.1:8080',
      timeout: 300,
      check_connection: true,
      model: 'auto',
      auth: 'auto',
      api_key: '',
      username: '',
      password: '',
    },
    _meta: { title: 'Connect to llama-server' },
  },
  '22': {
    class_type: 'LlamaServerPresetChat',
    inputs: {
      server: ['20', 0],
      prompt: 'a lighthouse',
      active: 'Rewrite',
      slot_count: 3,
      max_tokens: 512,
      seed: 0,
      name_1: 'Rewrite',
      model_1: '',
      system_1: 'Rewrite the idea as one vivid prompt.',
      name_2: 'Caption',
      model_2: '',
      system_2: 'Describe the picture in one sentence.',
      name_3: 'Preset 3',
      model_3: '',
      system_3: '',
      name_4: 'Preset 4',
      model_4: '',
      system_4: '',
      name_5: 'Preset 5',
      model_5: '',
      system_5: '',
      name_6: 'Preset 6',
      model_6: '',
      system_6: '',
      extra_separator: '\\n\\n',
      // Exported with nothing wired to `image`, which is how a text-only chat
      // node comes out of ComfyUI now that every one of them can take pictures.
      image_max_size: 1024,
      image_quality: 90,
      use_image: true,
      // Exported with the model on and a preset chosen, which is the ordinary
      // state; `active` says which one and the switch says whether to run it.
      use_model: true,
    },
    _meta: { title: 'Chat with Prompt Presets' },
  },
  /*
   * Advanced sampling, wired into the preset chat above.
   *
   * Exported with the intensity slider off, which is how the node comes out of
   * ComfyUI untouched: the three values are set one at a time, and the slider
   * and its six range bounds are inert. `idleSamplingControl` is what decides
   * which of the two halves the form shows.
   */
  '23': {
    class_type: 'LlamaCppSampling',
    inputs: {
      use_top_k: false,
      top_k: 40,
      use_min_p: false,
      min_p: 0.05,
      use_typical_p: false,
      typical_p: 1,
      use_repeat_penalty: false,
      repeat_penalty: 1.1,
      use_presence_penalty: false,
      presence_penalty: 0,
      use_frequency_penalty: false,
      frequency_penalty: 0,
      use_mirostat: false,
      mirostat_mode: 2,
      mirostat_tau: 5,
      mirostat_eta: 0.1,
      use_stop_sequences: false,
      stop_sequences: '',
      use_temperature: false,
      temperature: 0.7,
      use_top_p: false,
      top_p: 0.95,
      use_intensity: false,
      intensity: 0.5,
      temperature_min: 0.1,
      temperature_max: 1.4,
      top_p_min: 0.5,
      top_p_max: 1,
      top_k_min: 10,
      top_k_max: 100,
    },
    _meta: { title: 'Sampler Settings' },
  },
};

/**
 * Text-to-video on a quantised model, the way it is actually run.
 *
 * Modelled on the published LTX-2.5 graphs, with the weights swapped for the
 * GGUF repacks people load on one card — a `UnetLoaderGGUF` where a checkpoint
 * loader would be, a video latent with a frame count, a frame rate on the
 * conditioning, and a saver that writes a `.webm` rather than a picture.
 */
export const ltxVideoGguf: ApiWorkflow = {
  '1': {
    class_type: 'UnetLoaderGGUF',
    inputs: { unet_name: 'ltx-2.5-video-Q4_K_M.gguf' },
  },
  '2': {
    class_type: 'CLIPLoaderGGUF',
    inputs: { clip_name: 't5xxl_encoderonly-Q5_K_M.gguf', type: 'ltxv' },
  },
  '3': { class_type: 'VAELoader', inputs: { vae_name: 'ltx-2.5-vae.safetensors' } },
  '4': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'a paper boat drifting down a rain gutter', clip: ['2', 0] },
    _meta: { title: 'CLIP Text Encode (Prompt)' },
  },
  '5': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'still, jitter, watermark', clip: ['2', 0] },
    _meta: { title: 'CLIP Text Encode (Negative)' },
  },
  '6': {
    class_type: 'EmptyLTXVLatentVideo',
    inputs: { width: 768, height: 512, length: 97, batch_size: 1 },
  },
  '7': {
    class_type: 'LTXVConditioning',
    inputs: { positive: ['4', 0], negative: ['5', 0], frame_rate: 25 },
  },
  '8': {
    class_type: 'KSampler',
    inputs: {
      seed: 4242,
      steps: 20,
      cfg: 3,
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1,
      model: ['1', 0],
      positive: ['7', 0],
      negative: ['7', 1],
      latent_image: ['6', 0],
    },
  },
  '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
  '10': {
    class_type: 'SaveWEBM',
    inputs: { images: ['9', 0], filename_prefix: 'LTXV', codec: 'vp9', fps: 25, crf: 32 },
  },
};

/** The same thing ending in VideoHelperSuite's combiner, which reports `gifs`. */
export const videoCombine: ApiWorkflow = {
  ...ltxVideoGguf,
  '10': {
    class_type: 'VHS_VideoCombine',
    inputs: {
      images: ['9', 0],
      frame_rate: 8,
      loop_count: 0,
      filename_prefix: 'LTXV',
      format: 'image/gif',
      pingpong: false,
      save_output: true,
    },
  },
};

/**
 * A music workflow, of the shape the audio models actually ship with.
 *
 * MiniMax-Music3 and its neighbours are a checkpoint, a text encoder for the
 * style prompt, an empty audio latent whose one interesting number is a length
 * in *seconds*, a sampler, a decoder and a save node that writes flac. Nothing
 * about the middle differs from a picture graph — which is the point: the parts
 * that differ are the length in seconds and the file at the end.
 */
export const minimaxMusic: ApiWorkflow = {
  '1': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'minimax-music3-Q6_K.gguf' },
  },
  '2': {
    class_type: 'CLIPTextEncode',
    inputs: {
      text: 'slow shoegaze instrumental, tape hiss, distant guitars',
      clip: ['1', 1],
    },
    _meta: { title: 'CLIP Text Encode (Prompt)' },
  },
  '3': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'spoken word, applause', clip: ['1', 1] },
    _meta: { title: 'CLIP Text Encode (Negative)' },
  },
  '4': {
    class_type: 'EmptyLatentAudio',
    inputs: { seconds: 30, batch_size: 1 },
  },
  '5': {
    class_type: 'KSampler',
    inputs: {
      seed: 909,
      steps: 24,
      cfg: 4.5,
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1,
      model: ['1', 0],
      positive: ['2', 0],
      negative: ['3', 0],
      latent_image: ['4', 0],
    },
  },
  '6': { class_type: 'VAEDecodeAudio', inputs: { samples: ['5', 0], vae: ['1', 2] } },
  '7': {
    class_type: 'SaveAudio',
    inputs: { audio: ['6', 0], filename_prefix: 'audio/Latent' },
  },
};

/** A speech workflow: the same shape, with words to say rather than a style. */
export const qwenSpeech: ApiWorkflow = {
  ...minimaxMusic,
  '2': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'Good evening. The harbour is closed until Thursday.', clip: ['1', 1] },
    _meta: { title: 'CLIP Text Encode (Prompt)' },
  },
  '7': {
    class_type: 'SaveAudioMP3',
    inputs: { audio: ['6', 0], filename_prefix: 'speech/Latent', quality: 'V0' },
  },
};

/**
 * An edit workflow that says which of its two pictures is the origin.
 *
 * Both are `LoadImage` nodes feeding the same sampler, and from the graph alone
 * there is no telling them apart — which is exactly why the titles carry a tag.
 * `[Reference]` is the picture being edited, the one a result is worth
 * comparing against; `[Context]` is the other kind, here a pose to follow.
 */
export const editWithReference: ApiWorkflow = {
  // Named out of `INPUT_IMAGES`, so this graph asks for a picture that is
  // actually in the input directory `/object_info` describes — which is what
  // lets the comparison have something to fetch.
  '1': {
    class_type: 'LoadImage',
    inputs: { image: 'example.png' },
    _meta: { title: 'Input Image [Reference]' },
  },
  '2': {
    class_type: 'LoadImage',
    inputs: { image: 'poses/standing.png' },
    _meta: { title: 'Input Image [Context]' },
  },
  '3': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'v1-5-pruned-emaonly.safetensors' },
  },
  '4': { class_type: 'VAEEncode', inputs: { pixels: ['1', 0], vae: ['3', 2] } },
  '5': { class_type: 'CLIPTextEncode', inputs: { text: 'give him a red coat', clip: ['3', 1] } },
  '6': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry', clip: ['3', 1] } },
  '7': {
    class_type: 'KSampler',
    inputs: {
      seed: 7,
      steps: 24,
      cfg: 6,
      sampler_name: 'dpmpp_2m',
      scheduler: 'karras',
      denoise: 0.6,
      model: ['3', 0],
      positive: ['5', 0],
      negative: ['6', 0],
      latent_image: ['4', 0],
    },
  },
  '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 2] } },
  '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'edit', images: ['8', 0] } },
};

/**
 * MiniMax H3 reference-to-video, with three of its nine picture slots wired.
 *
 * Slot 1 holds a picture and is on, slot 2 holds one and is switched off, slot 3
 * has nothing wired at all — the three states `idleReferenceSlot` has to tell
 * apart. The video and audio slots are left empty, which is the ordinary case.
 */
export const minimaxReferences: ApiWorkflow = {
  '1': { class_type: 'LoadImage', inputs: { image: 'woman.png' } },
  '2': { class_type: 'LoadImage', inputs: { image: 'jacket.png' } },
  '3': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'minimax-h3-Q4_K_M.gguf' } },
  '4': {
    class_type: 'MiniMaxH3ReferencesFlat',
    inputs: {
      clip: ['3', 1],
      vae: ['3', 2],
      audio_vae: ['3', 2],
      prompt: '@woman walks past the camera',
      width: 1344,
      height: 768,
      length: 124,
      ref_image_size: 'match',
      image_1: ['1', 0],
      image_1_on: true,
      image_1_tag: 'woman',
      image_2: ['2', 0],
      image_2_on: false,
      image_2_tag: 'jacket',
      image_3_on: true,
      image_3_tag: '',
    },
  },
  '5': {
    class_type: 'KSampler',
    inputs: {
      seed: 7,
      steps: 20,
      cfg: 5,
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1,
      model: ['3', 0],
      positive: ['4', 0],
      negative: ['4', 0],
      latent_image: ['4', 1],
    },
  },
  '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['3', 2] } },
  '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'minimax', images: ['6', 0] } },
};

/**
 * comfyllama's folder browser feeding an img2img graph.
 *
 * Its `image` holds `output/monday/render.png` — a path into a folder on the
 * ComfyUI machine, not a filename in the input directory. The class name starts
 * with `LoadImage`, which is what made Latent mistake it for an upload.
 */
export const loadImageFromFolder: ApiWorkflow = {
  '1': {
    class_type: 'LoadImageFromFolder',
    inputs: { image: 'output/monday/render_0007.png' },
  },
  '2': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'v1-5-pruned-emaonly.safetensors' },
  },
  '3': { class_type: 'VAEEncode', inputs: { pixels: ['1', 0], vae: ['2', 2] } },
  '4': { class_type: 'SaveImage', inputs: { filename_prefix: 'from-folder', images: ['1', 0] } },
};

/**
 * The fifteen-slot reference picker, feeding the stock MiniMax H3 node.
 *
 * Carries one of each kind of slot with a path in it, which is the arrangement
 * that matters: what a video slot offers has to differ from what a picture slot
 * offers, and until this existed there was no workflow in the suite where that
 * question could even be asked.
 */
export const minimaxReferencePicker: ApiWorkflow = {
  '1': {
    class_type: 'MiniMaxH3ReferencePicker',
    inputs: {
      video_fps: 24,
      video_seconds: 15,
      picture_1: 'output/monday/render_0007.png',
      picture_2: '',
      video_1: 'output/monday/clip.mp4',
      audio_1: 'output/monday/song.flac',
      use_picture_1: true,
      use_video_1: true,
      use_audio_1: true,
    },
  },
  '2': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'v1-5-pruned-emaonly.safetensors' },
  },
  '3': {
    class_type: 'SaveImage',
    inputs: { filename_prefix: 'h3-refs', images: ['1', 0] },
  },
};

/**
 * comfyllama's Media Director feeding an SD1.5 graph: its prompt into the text
 * encoder and its latent into the sampler, every slot empty and the LLM off.
 */
export const mediaDirector: ApiWorkflow = {
  '1': {
    class_type: 'MediaDirector',
    inputs: {
      prompt: 'a fox at dawn',
      use_llm: false,
      picture_1: '',
      use_picture_1: true,
      picture_2: '',
      use_picture_2: true,
      picture_3: '',
      use_picture_3: true,
      picture_4: '',
      use_picture_4: true,
      picture_5: '',
      use_picture_5: true,
      picture_6: '',
      use_picture_6: true,
      picture_7: '',
      use_picture_7: true,
      picture_8: '',
      use_picture_8: true,
      picture_9: '',
      use_picture_9: true,
      video_1: '',
      use_video_1: true,
      video_2: '',
      use_video_2: true,
      video_3: '',
      use_video_3: true,
      audio_1: '',
      use_audio_1: true,
      audio_2: '',
      use_audio_2: true,
      audio_3: '',
      use_audio_3: true,
      first_frame_as_picture: true,
      video_fps: 24,
      video_seconds: 15,
      size_from: 'aspect ratio',
      aspect_ratio: '16:9',
      megapixels: 1.0,
      divisible_by: 32,
      latent_format: 'SD1.5 / SDXL (4 channels)',
      length_from: 'as set',
      length: 124,
      frame_rate: 24.0,
      system: 'Write the prompt.',
      base_url: 'http://127.0.0.1:8080',
      model: 'auto',
      thinking: 'auto',
      max_tokens: 1024,
      temperature: 0.7,
      top_p: 0.95,
      llm_seed: 0,
      video_mode: 'auto',
      video_frames: 8,
      image_max_size: 1024,
      timeout: 300,
      auth: 'auto',
      api_key: '',
      username: '',
      password: '',
    },
  },
  '3': {
    class_type: 'KSampler',
    inputs: {
      seed: 42,
      steps: 20,
      cfg: 7,
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1,
      model: ['4', 0],
      positive: ['6', 0],
      negative: ['7', 0],
      latent_image: ['1', 4],
    },
  },
  '4': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'v1-5-pruned-emaonly.safetensors' },
  },
  '6': { class_type: 'CLIPTextEncode', inputs: { text: ['1', 0], clip: ['4', 1] } },
  '7': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry', clip: ['4', 1] } },
  '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
  '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'director', images: ['8', 0] } },
};

export const workflowFixtures = {
  mediaDirector,
  sd15Txt2Img,
  sdxlBaseRefiner,
  img2img,
  editWithReference,
  upscale,
  combinedConditioning,
  unknownCustomNodes,
  withTextPreview,
  withLlamaServer,
  withPresetChat,
  ltxVideoGguf,
  videoCombine,
  minimaxMusic,
  qwenSpeech,
  minimaxReferences,
  loadImageFromFolder,
  minimaxReferencePicker,
};

/**
 * The same default graph as ComfyUI's own editor saves it.
 *
 * Not an "Export (API)" file: this is what actually sits in
 * `user/default/workflows`, with positional widget values, a link table, and a
 * seed that contributes two entries because of its "after generate" control.
 */
export const sd15Txt2ImgUi = {
  last_node_id: 9,
  last_link_id: 9,
  nodes: [
    {
      id: 4,
      type: 'CheckpointLoaderSimple',
      pos: [26, 474],
      mode: 0,
      inputs: [],
      outputs: [
        { name: 'MODEL', type: 'MODEL', links: [1] },
        { name: 'CLIP', type: 'CLIP', links: [3, 5] },
        { name: 'VAE', type: 'VAE', links: [8] },
      ],
      widgets_values: ['v1-5-pruned-emaonly.safetensors'],
    },
    {
      id: 6,
      type: 'CLIPTextEncode',
      title: 'CLIP Text Encode (Prompt)',
      pos: [415, 186],
      mode: 0,
      inputs: [{ name: 'clip', type: 'CLIP', link: 3 }],
      outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [4] }],
      widgets_values: ['beautiful scenery nature glass bottle landscape'],
    },
    {
      id: 7,
      type: 'CLIPTextEncode',
      title: 'CLIP Text Encode (Prompt)',
      pos: [413, 389],
      mode: 0,
      inputs: [{ name: 'clip', type: 'CLIP', link: 5 }],
      outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [6] }],
      widgets_values: ['text, watermark'],
    },
    {
      id: 5,
      type: 'EmptyLatentImage',
      pos: [473, 609],
      mode: 0,
      inputs: [],
      outputs: [{ name: 'LATENT', type: 'LATENT', links: [2] }],
      widgets_values: [512, 512, 1],
    },
    {
      id: 3,
      type: 'KSampler',
      pos: [863, 186],
      mode: 0,
      inputs: [
        { name: 'model', type: 'MODEL', link: 1 },
        { name: 'positive', type: 'CONDITIONING', link: 4 },
        { name: 'negative', type: 'CONDITIONING', link: 6 },
        { name: 'latent_image', type: 'LATENT', link: 2 },
      ],
      outputs: [{ name: 'LATENT', type: 'LATENT', links: [7] }],
      // seed, its control, steps, cfg, sampler, scheduler, denoise.
      widgets_values: [156680208700286, 'randomize', 20, 8, 'euler', 'normal', 1],
    },
    {
      id: 8,
      type: 'VAEDecode',
      pos: [1209, 188],
      mode: 0,
      inputs: [
        { name: 'samples', type: 'LATENT', link: 7 },
        { name: 'vae', type: 'VAE', link: 8 },
      ],
      outputs: [{ name: 'IMAGE', type: 'IMAGE', links: [9] }],
      widgets_values: [],
    },
    {
      id: 9,
      type: 'SaveImage',
      pos: [1451, 189],
      mode: 0,
      inputs: [{ name: 'images', type: 'IMAGE', link: 9 }],
      outputs: [],
      widgets_values: ['ComfyUI'],
    },
  ],
  links: [
    [1, 4, 0, 3, 0, 'MODEL'],
    [2, 5, 0, 3, 3, 'LATENT'],
    [3, 4, 1, 6, 0, 'CLIP'],
    [4, 6, 0, 3, 1, 'CONDITIONING'],
    [5, 4, 1, 7, 0, 'CLIP'],
    [6, 7, 0, 3, 2, 'CONDITIONING'],
    [7, 3, 0, 8, 0, 'LATENT'],
    [8, 4, 2, 8, 1, 'VAE'],
    [9, 8, 0, 9, 0, 'IMAGE'],
  ],
  version: 0.4,
};

/**
 * An editor-format workflow built the way current ComfyUI builds them.
 *
 * A subgraph with another inside it, a prompt typed into the subgraph node's
 * own widget, a titled Primitive Float wired in as the denoise, a starting
 * picture that rgthree's Relay takes its crop along with, and a Power LoRA
 * stack keeping its rows as objects. Modelled on a MiniMax H3 video workflow,
 * cut down to what each rule needs and run on SD 1.5 nodes.
 */
export const subgraphVideoUi = {
  nodes: [
    { id: 1, type: 'CheckpointLoaderSimple', widgets_values: ['v1-5-pruned-emaonly.safetensors'] },
    { id: 2, type: 'PrimitiveFloat', title: 'Denoise strength', widgets_values: [0.6] },
    {
      id: 3,
      type: 'LoadImage',
      title: 'Starting image',
      mode: 4,
      widgets_values: ['example.png', 'image'],
    },
    {
      id: 4,
      type: 'ImageScale',
      title: 'Crop starting image',
      mode: 4,
      inputs: [{ name: 'image', type: 'IMAGE', link: 7 }],
      widgets_values: ['lanczos', 512, 512, 'center'],
    },
    {
      id: 5,
      type: 'Mute / Bypass Relay (rgthree)',
      inputs: [{ name: 'Starting image', type: '*', link: 8 }],
      properties: { on_bypassed_inputs: 'BYPASS', on_any_active_inputs: 'ACTIVE' },
    },
    {
      id: 6,
      type: 'Mute / Bypass Repeater (rgthree)',
      inputs: [
        { name: 'Relay', type: '*', link: 9 },
        { name: 'Crop starting image', type: '*', link: 10 },
      ],
    },
    { id: 7, type: 'MarkdownNote', widgets_values: ['How to use this'] },
    {
      id: 10,
      type: 'sg-sample',
      inputs: [
        { name: 'model', type: 'MODEL', link: 1 },
        { name: 'positive_text', type: 'STRING', link: null, widget: { name: 'positive_text' } },
        { name: 'denoise', type: 'FLOAT', link: 2, widget: { name: 'denoise' } },
        { name: 'image', type: 'IMAGE', link: 3 },
        { name: 'vae', type: 'VAE', link: 4 },
        { name: 'clip', type: 'CLIP', link: 5 },
      ],
      widgets_values: ['a lighthouse at dusk', 0.5],
    },
    {
      id: 20,
      type: 'SaveImage',
      inputs: [{ name: 'images', type: 'IMAGE', link: 6 }],
      widgets_values: ['ComfyUI'],
    },
    {
      id: 21,
      type: 'H3PowerLoraStack',
      inputs: [{ name: 'model', type: 'MODEL', link: 11 }],
      widgets_values: [
        'auto',
        'merge',
        { on: true, lora: 'motion_booster.safetensors', strength: 1 },
        { on: false, lora: 'vibrant_slider.safetensors', strength: -1.5 },
      ],
    },
  ],
  links: [
    [1, 1, 0, 10, 0, 'MODEL'],
    [2, 2, 0, 10, 2, 'FLOAT'],
    [3, 4, 0, 10, 3, 'IMAGE'],
    [4, 1, 2, 10, 4, 'VAE'],
    [5, 1, 1, 10, 5, 'CLIP'],
    [6, 10, 0, 20, 0, 'IMAGE'],
    [7, 3, 0, 4, 0, 'IMAGE'],
    [8, 3, 0, 5, 0, '*'],
    [9, 5, 0, 6, 0, '_NODE_REPEATER_'],
    [10, 4, 0, 6, 1, '*'],
    [11, 1, 0, 21, 0, 'MODEL'],
  ],
  definitions: {
    subgraphs: [
      {
        id: 'sg-sample',
        name: 'Sample from a picture',
        inputs: [
          { name: 'model', type: 'MODEL' },
          { name: 'positive_text', type: 'STRING' },
          { name: 'denoise', type: 'FLOAT' },
          { name: 'image', type: 'IMAGE' },
          { name: 'vae', type: 'VAE' },
          { name: 'clip', type: 'CLIP' },
        ],
        outputs: [{ name: 'IMAGE', type: 'IMAGE' }],
        nodes: [
          {
            id: 100,
            type: 'sg-encode',
            inputs: [
              { name: 'clip', type: 'CLIP', link: 511 },
              { name: 'text', type: 'STRING', link: 510, widget: { name: 'text' } },
            ],
            widgets_values: ['not this one'],
          },
          {
            id: 101,
            type: 'KSampler',
            inputs: [
              { name: 'model', type: 'MODEL', link: 501 },
              { name: 'positive', type: 'CONDITIONING', link: 502 },
              { name: 'negative', type: 'CONDITIONING', link: 503 },
              { name: 'latent_image', type: 'LATENT', link: 504 },
              { name: 'denoise', type: 'FLOAT', link: 505, widget: { name: 'denoise' } },
            ],
            widgets_values: [7, 'randomize', 20, 8, 'euler', 'normal', 1],
          },
          {
            id: 102,
            type: 'VAEEncode',
            inputs: [
              { name: 'pixels', type: 'IMAGE', link: 506 },
              { name: 'vae', type: 'VAE', link: 512 },
            ],
          },
          {
            id: 103,
            type: 'VAEDecode',
            inputs: [
              { name: 'samples', type: 'LATENT', link: 507 },
              { name: 'vae', type: 'VAE', link: 508 },
            ],
          },
        ],
        links: [
          {
            id: 501,
            origin_id: -10,
            origin_slot: 0,
            target_id: 101,
            target_slot: 0,
            type: 'MODEL',
          },
          {
            id: 502,
            origin_id: 100,
            origin_slot: 0,
            target_id: 101,
            target_slot: 1,
            type: 'CONDITIONING',
          },
          {
            id: 503,
            origin_id: 100,
            origin_slot: 0,
            target_id: 101,
            target_slot: 2,
            type: 'CONDITIONING',
          },
          {
            id: 504,
            origin_id: 102,
            origin_slot: 0,
            target_id: 101,
            target_slot: 3,
            type: 'LATENT',
          },
          {
            id: 505,
            origin_id: -10,
            origin_slot: 2,
            target_id: 101,
            target_slot: 4,
            type: 'FLOAT',
          },
          {
            id: 506,
            origin_id: -10,
            origin_slot: 3,
            target_id: 102,
            target_slot: 0,
            type: 'IMAGE',
          },
          {
            id: 507,
            origin_id: 101,
            origin_slot: 0,
            target_id: 103,
            target_slot: 0,
            type: 'LATENT',
          },
          { id: 508, origin_id: -10, origin_slot: 4, target_id: 103, target_slot: 1, type: 'VAE' },
          {
            id: 509,
            origin_id: 103,
            origin_slot: 0,
            target_id: -20,
            target_slot: 0,
            type: 'IMAGE',
          },
          {
            id: 510,
            origin_id: -10,
            origin_slot: 1,
            target_id: 100,
            target_slot: 1,
            type: 'STRING',
          },
          { id: 511, origin_id: -10, origin_slot: 5, target_id: 100, target_slot: 0, type: 'CLIP' },
          { id: 512, origin_id: -10, origin_slot: 4, target_id: 102, target_slot: 1, type: 'VAE' },
        ],
      },
      {
        id: 'sg-encode',
        name: 'Encode a prompt',
        inputs: [
          { name: 'clip', type: 'CLIP' },
          { name: 'text', type: 'STRING' },
        ],
        outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING' }],
        nodes: [
          {
            id: 200,
            type: 'CLIPTextEncode',
            inputs: [
              { name: 'clip', type: 'CLIP', link: 600 },
              { name: 'text', type: 'STRING', link: 601, widget: { name: 'text' } },
            ],
            widgets_values: ['stale text'],
          },
        ],
        links: [
          { id: 600, origin_id: -10, origin_slot: 0, target_id: 200, target_slot: 0, type: 'CLIP' },
          {
            id: 601,
            origin_id: -10,
            origin_slot: 1,
            target_id: 200,
            target_slot: 1,
            type: 'STRING',
          },
          {
            id: 602,
            origin_id: 200,
            origin_slot: 0,
            target_id: -20,
            target_slot: 0,
            type: 'CONDITIONING',
          },
        ],
      },
    ],
  },
} as const;

/**
 * The subgraph workflow with AusBoss's Workflow Switches on it: a panel of
 * toggles and a choice, the way the MiniMax H3 Image workflow builds its
 * "What to run" and "Size", and a callout that is only words. A toggle brings
 * the starting picture back and writes the subgraph node's prompt; the choice
 * writes the denoise constant.
 */
export const subgraphSwitchesUi = {
  ...subgraphVideoUi,
  nodes: [
    ...subgraphVideoUi.nodes,
    {
      id: 30,
      type: 'AUSBOSS_NODES_WorkflowSwitches',
      title: 'Workflow Switches - What to run',
      properties: {
        ausboss_workflow_switches: {
          exclusive: false,
          switches: [
            {
              id: 1,
              title: 'Edit a picture',
              nodes: [3],
              on: { 10: { positive_text: 'make it snow' } },
              off: { 10: { positive_text: 'a lighthouse at dusk' } },
            },
            {
              id: 2,
              title: 'Fast',
              nodes: [],
              on: { 21: { adaln_port: 'strip' } },
              off: { 21: { adaln_port: 'merge' } },
            },
          ],
        },
      },
    },
    {
      id: 31,
      type: 'AUSBOSS_NODES_WorkflowSwitches',
      title: 'Workflow Switches - Strength',
      properties: {
        ausboss_workflow_switches: {
          exclusive: true,
          switches: [
            { id: 1, title: 'Light', nodes: [], on: { 2: { value: 0.3 } } },
            { id: 2, title: 'Strong', nodes: [], on: { 2: { value: 0.6 } } },
          ],
        },
      },
    },
    { id: 32, type: 'AUSBOSS_NODES_Callout', widgets_values: ['Write your prompt above.'] },
  ],
};

export const GROUPED_CANVAS_ROOT = '6b5f0c1e-0000-4000-8000-000000000001';

/**
 * A canvas organised in ComfyUI: groups drawn around nodes — two side by side
 * at the top, one below with a smaller one inside it — and three dials chosen
 * in App Mode, the second by its widget id. See `formSections.test.ts`.
 */
export const groupedCanvasUi = {
  id: GROUPED_CANVAS_ROOT,
  nodes: [
    {
      id: 1,
      type: 'CheckpointLoaderSimple',
      pos: [0, 0],
      size: [300, 100],
      widgets_values: ['v1-5-pruned-emaonly.safetensors'],
    },
    {
      id: 2,
      type: 'CLIPTextEncode',
      pos: [0, 420],
      size: [300, 150],
      inputs: [{ name: 'clip', type: 'CLIP', link: 1 }],
      widgets_values: ['a lighthouse'],
    },
    {
      id: 3,
      type: 'CLIPTextEncode',
      pos: [0, 600],
      size: [300, 150],
      inputs: [{ name: 'clip', type: 'CLIP', link: 2 }],
      widgets_values: ['blurry'],
    },
    {
      id: 4,
      type: 'EmptyLatentImage',
      pos: [700, 30],
      size: [300, 100],
      widgets_values: [512, 768, 1],
    },
    {
      id: 5,
      type: 'KSampler',
      pos: [700, 420],
      size: [300, 260],
      inputs: [
        { name: 'model', type: 'MODEL', link: 3 },
        { name: 'positive', type: 'CONDITIONING', link: 4 },
        { name: 'negative', type: 'CONDITIONING', link: 5 },
        { name: 'latent_image', type: 'LATENT', link: 6 },
      ],
      widgets_values: [7, 'randomize', 20, 8, 'euler', 'normal', 1],
    },
    {
      id: 6,
      type: 'VAEDecode',
      pos: [1100, 420],
      size: [200, 50],
      inputs: [
        { name: 'samples', type: 'LATENT', link: 7 },
        { name: 'vae', type: 'VAE', link: 8 },
      ],
    },
    {
      id: 7,
      type: 'SaveImage',
      pos: [1400, 420],
      size: [300, 300],
      inputs: [{ name: 'images', type: 'IMAGE', link: 9 }],
      widgets_values: ['ComfyUI'],
    },
  ],
  links: [
    [1, 1, 1, 2, 0, 'CLIP'],
    [2, 1, 1, 3, 0, 'CLIP'],
    [3, 1, 0, 5, 0, 'MODEL'],
    [4, 2, 0, 5, 1, 'CONDITIONING'],
    [5, 3, 0, 5, 2, 'CONDITIONING'],
    [6, 4, 0, 5, 3, 'LATENT'],
    [7, 5, 0, 6, 0, 'LATENT'],
    [8, 1, 2, 6, 1, 'VAE'],
    [9, 6, 0, 7, 0, 'IMAGE'],
  ],
  groups: [
    // Drawn last but highest on the right of the top row: read second.
    { id: 3, title: 'Size', bounding: [680, -40, 360, 220], color: '#335' },
    { id: 1, title: 'Models', bounding: [-20, -40, 360, 200], color: '#353' },
    { id: 2, title: 'Prompts', bounding: [-20, 380, 360, 420] },
    // A box inside "Prompts" around the negative only: the smaller wins.
    { id: 4, title: 'Negative', bounding: [-10, 580, 340, 200] },
  ],
  extra: {
    linearData: {
      inputs: [
        [5, 'cfg'],
        [`${GROUPED_CANVAS_ROOT}:4:width`, 'width'],
        ['5', 'steps', { height: 40 }],
      ],
      outputs: [7],
    },
  },
};
