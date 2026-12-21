import type { ObjectInfo } from '../comfyTypes.js';

/*
 * A trimmed but faithful `/object_info` response.
 *
 * Shapes and option lists are copied from a real ComfyUI server so the schema
 * engine and the mock server are exercised against genuine data, not a
 * simplified idea of it.
 */

/**
 * ComfyUI advertises seeds up to 2^64-1. `JSON.parse` cannot represent that
 * exactly and rounds it to 2^64, so this is literally the number a client
 * receives — and it is still far beyond `Number.MAX_SAFE_INTEGER`, which is
 * what the schema engine has to clamp it to.
 */
export const SEED_MAX = 2 ** 64;

export const SAMPLERS = [
  'euler',
  'euler_ancestral',
  'heun',
  'dpm_2',
  'dpm_2_ancestral',
  'lms',
  'dpm_fast',
  'dpm_adaptive',
  'dpmpp_2s_ancestral',
  'dpmpp_sde',
  'dpmpp_2m',
  'dpmpp_2m_sde',
  'dpmpp_3m_sde',
  'ddim',
  'uni_pc',
];

export const SCHEDULERS = [
  'normal',
  'karras',
  'exponential',
  'sgm_uniform',
  'simple',
  'ddim_uniform',
  'beta',
];

export const CHECKPOINTS = [
  'sd_xl_base_1.0.safetensors',
  'sd_xl_refiner_1.0.safetensors',
  'v1-5-pruned-emaonly.safetensors',
  'dreamshaperXL_v21.safetensors',
];

export const LORAS = ['detail_tweaker_xl.safetensors', 'pixel_art_xl.safetensors'];

export const UPSCALE_MODELS = ['RealESRGAN_x4plus.pth', '4x-UltraSharp.pth'];

export const INPUT_IMAGES = ['example.png', 'photo.jpg'];

/**
 * Quantised weights, as they actually appear on a machine that runs video
 * models on one consumer card.
 *
 * The published checkpoints for LTX-2.5 and MiniMax-H3 are tens of gigabytes of
 * bf16 safetensors that nobody loads on a 24 GB card; what people run is a GGUF
 * or fp8 repack of them, loaded by a different node than a checkpoint. The
 * fixture says so, because a workflow this app cannot describe is a workflow it
 * cannot offer.
 */
export const GGUF_MODELS = [
  'ltx-2.5-video-Q4_K_M.gguf',
  'ltx-2.5-video-Q6_K.gguf',
  'minimax-h3-Q4_K_M.gguf',
];

export const GGUF_CLIPS = ['t5xxl_encoderonly-Q5_K_M.gguf', 'umt5-xxl-Q4_K_M.gguf'];

export const VAES = ['ltx-2.5-vae.safetensors', 'ae.safetensors'];

/** The ratios comfyllama's aspect-ratio latent offers, in its own order. */
export const ASPECT_RATIOS = [
  '1:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '9:16',
  '16:9',
  '9:21',
  '21:9',
  '1:2',
  '2:1',
];

export const objectInfoFixture: ObjectInfo = {
  KSampler: {
    display_name: 'KSampler',
    category: 'sampling',
    output: ['LATENT'],
    input: {
      required: {
        model: ['MODEL'],
        seed: ['INT', { default: 0, min: 0, max: SEED_MAX, control_after_generate: true }],
        steps: ['INT', { default: 20, min: 1, max: 10000, tooltip: 'Number of denoising steps.' }],
        cfg: ['FLOAT', { default: 8.0, min: 0.0, max: 100.0, step: 0.1, round: 0.01 }],
        sampler_name: [SAMPLERS, { default: 'euler' }],
        scheduler: [SCHEDULERS, { default: 'normal' }],
        positive: ['CONDITIONING'],
        negative: ['CONDITIONING'],
        latent_image: ['LATENT'],
        denoise: ['FLOAT', { default: 1.0, min: 0.0, max: 1.0, step: 0.01 }],
      },
    },
  },
  KSamplerAdvanced: {
    display_name: 'KSampler (Advanced)',
    output: ['LATENT'],
    input: {
      required: {
        model: ['MODEL'],
        add_noise: [['enable', 'disable'], { default: 'enable' }],
        noise_seed: ['INT', { default: 0, min: 0, max: SEED_MAX }],
        steps: ['INT', { default: 20, min: 1, max: 10000 }],
        cfg: ['FLOAT', { default: 8.0, min: 0.0, max: 100.0, step: 0.1 }],
        sampler_name: [SAMPLERS, { default: 'euler' }],
        scheduler: [SCHEDULERS, { default: 'normal' }],
        positive: ['CONDITIONING'],
        negative: ['CONDITIONING'],
        latent_image: ['LATENT'],
        start_at_step: ['INT', { default: 0, min: 0, max: 10000 }],
        end_at_step: ['INT', { default: 10000, min: 0, max: 10000 }],
        return_with_leftover_noise: [['disable', 'enable'], { default: 'disable' }],
      },
    },
  },
  CheckpointLoaderSimple: {
    display_name: 'Load Checkpoint',
    output: ['MODEL', 'CLIP', 'VAE'],
    input: {
      required: {
        ckpt_name: [CHECKPOINTS, { tooltip: 'The diffusion model checkpoint to load.' }],
      },
    },
  },
  LoraLoader: {
    display_name: 'Load LoRA',
    output: ['MODEL', 'CLIP'],
    input: {
      required: {
        model: ['MODEL'],
        clip: ['CLIP'],
        lora_name: [LORAS],
        strength_model: ['FLOAT', { default: 1.0, min: -100.0, max: 100.0, step: 0.01 }],
        strength_clip: ['FLOAT', { default: 1.0, min: -100.0, max: 100.0, step: 0.01 }],
      },
    },
  },
  CLIPTextEncode: {
    display_name: 'CLIP Text Encode (Prompt)',
    output: ['CONDITIONING'],
    input: {
      required: {
        text: ['STRING', { multiline: true, dynamicPrompts: true }],
        clip: ['CLIP'],
      },
    },
  },
  EmptyLatentImage: {
    display_name: 'Empty Latent Image',
    output: ['LATENT'],
    input: {
      required: {
        width: ['INT', { default: 512, min: 16, max: 16384, step: 8 }],
        height: ['INT', { default: 512, min: 16, max: 16384, step: 8 }],
        batch_size: ['INT', { default: 1, min: 1, max: 4096 }],
      },
    },
  },
  VAEDecode: {
    display_name: 'VAE Decode',
    output: ['IMAGE'],
    input: { required: { samples: ['LATENT'], vae: ['VAE'] } },
  },
  VAEEncode: {
    display_name: 'VAE Encode',
    output: ['LATENT'],
    input: { required: { pixels: ['IMAGE'], vae: ['VAE'] } },
  },
  SaveImage: {
    display_name: 'Save Image',
    output: [],
    output_node: true,
    input: {
      required: {
        images: ['IMAGE'],
        filename_prefix: ['STRING', { default: 'ComfyUI' }],
      },
    },
  },
  PreviewImage: {
    display_name: 'Preview Image',
    output: [],
    output_node: true,
    input: { required: { images: ['IMAGE'] } },
  },
  /** Reports a value as words rather than pixels — the diagnostic node. */
  PreviewAny: {
    display_name: 'Preview Any',
    output: [],
    output_node: true,
    input: { required: { source: ['*'] } },
  },
  LoadImage: {
    display_name: 'Load Image',
    output: ['IMAGE', 'MASK'],
    input: {
      required: {
        image: [INPUT_IMAGES, { image_upload: true }],
      },
    },
  },
  ImageScale: {
    display_name: 'Upscale Image',
    output: ['IMAGE'],
    input: {
      required: {
        image: ['IMAGE'],
        upscale_method: [['nearest-exact', 'bilinear', 'area', 'bicubic', 'lanczos']],
        width: ['INT', { default: 512, min: 0, max: 16384, step: 1 }],
        height: ['INT', { default: 512, min: 0, max: 16384, step: 1 }],
        crop: [['disabled', 'center']],
      },
    },
  },
  UpscaleModelLoader: {
    display_name: 'Load Upscale Model',
    output: ['UPSCALE_MODEL'],
    input: { required: { model_name: [UPSCALE_MODELS] } },
  },
  ImageUpscaleWithModel: {
    display_name: 'Upscale Image (using Model)',
    output: ['IMAGE'],
    input: { required: { upscale_model: ['UPSCALE_MODEL'], image: ['IMAGE'] } },
  },
  ConditioningCombine: {
    display_name: 'Conditioning (Combine)',
    output: ['CONDITIONING'],
    input: { required: { conditioning_1: ['CONDITIONING'], conditioning_2: ['CONDITIONING'] } },
  },
  /**
   * The comfyllama node that points the rest at a `llama-server`.
   *
   * Here because Latent fills its address in from the connection in use, which
   * is only testable against a node that declares the widgets it fills.
   */
  LlamaServerConnect: {
    display_name: 'Connect to llama-server',
    output: ['LLAMA_SERVER', 'STRING'],
    input: {
      required: {
        base_url: ['STRING', { default: 'http://127.0.0.1:8080', multiline: false }],
        timeout: ['INT', { default: 300, min: 1, max: 3600 }],
        check_connection: ['BOOLEAN', { default: true }],
      },
      optional: {
        model: ['STRING', { default: 'auto' }],
        auth: [['auto', 'bearer', 'basic', 'none'], { default: 'auto' }],
        api_key: ['STRING', { default: '' }],
        username: ['STRING', { default: '' }],
        password: ['STRING', { default: '' }],
      },
    },
  },
  /**
   * Advanced sampling, and the one node with two ways to reach the same values.
   *
   * Temperature, top_p and top_k are settable one at a time, each on its own
   * switch, or all three at once from the `intensity` slider across the six
   * range bounds below it. Latent shows whichever half is deciding — see
   * `idleSamplingControl` — which is only testable against a node that declares
   * both halves.
   *
   * Copied in the node's own order, which is not the order it reads in: the
   * newer widgets are appended because ComfyUI stores widget values
   * positionally.
   */
  LlamaCppSampling: {
    display_name: 'Sampler Settings (llama.cpp)',
    output: ['LLAMA_SAMPLING'],
    input: {
      required: {
        use_top_k: ['BOOLEAN', { default: false }],
        top_k: ['INT', { default: 40, min: 0, max: 1000 }],
        use_min_p: ['BOOLEAN', { default: false }],
        min_p: ['FLOAT', { default: 0.05, min: 0.0, max: 1.0, step: 0.01 }],
        use_typical_p: ['BOOLEAN', { default: false }],
        typical_p: ['FLOAT', { default: 1.0, min: 0.0, max: 1.0, step: 0.01 }],
        use_repeat_penalty: ['BOOLEAN', { default: false }],
        repeat_penalty: ['FLOAT', { default: 1.1, min: 0.0, max: 2.0, step: 0.01 }],
        use_presence_penalty: ['BOOLEAN', { default: false }],
        presence_penalty: ['FLOAT', { default: 0.0, min: -2.0, max: 2.0, step: 0.01 }],
        use_frequency_penalty: ['BOOLEAN', { default: false }],
        frequency_penalty: ['FLOAT', { default: 0.0, min: -2.0, max: 2.0, step: 0.01 }],
        use_mirostat: ['BOOLEAN', { default: false }],
        mirostat_mode: ['INT', { default: 2, min: 0, max: 2 }],
        mirostat_tau: ['FLOAT', { default: 5.0, min: 0.0, max: 20.0, step: 0.1 }],
        mirostat_eta: ['FLOAT', { default: 0.1, min: 0.0, max: 1.0, step: 0.01 }],
        use_stop_sequences: ['BOOLEAN', { default: false }],
        stop_sequences: ['STRING', { default: '', multiline: true }],
        use_temperature: ['BOOLEAN', { default: false }],
        temperature: ['FLOAT', { default: 0.7, min: 0.0, max: 5.0, step: 0.01 }],
        use_top_p: ['BOOLEAN', { default: false }],
        top_p: ['FLOAT', { default: 0.95, min: 0.0, max: 1.0, step: 0.01 }],
        use_intensity: ['BOOLEAN', { default: false }],
        intensity: ['FLOAT', { default: 0.5, min: 0.0, max: 1.0, step: 0.01 }],
        temperature_min: ['FLOAT', { default: 0.1, min: 0, max: 5.0, step: 0.01 }],
        temperature_max: ['FLOAT', { default: 1.4, min: 0, max: 5.0, step: 0.01 }],
        top_p_min: ['FLOAT', { default: 0.5, min: 0, max: 1.0, step: 0.01 }],
        top_p_max: ['FLOAT', { default: 1.0, min: 0, max: 1.0, step: 0.01 }],
        top_k_min: ['INT', { default: 10, min: 0, max: 1000 }],
        top_k_max: ['INT', { default: 100, min: 0, max: 1000 }],
      },
    },
  },
  LlamaServerChat: {
    display_name: 'Chat (llama-server)',
    output: ['STRING', 'STRING', 'LLAMA_MESSAGES'],
    input: {
      required: {
        server: ['LLAMA_SERVER'],
        system: ['STRING', { default: 'You are a helpful assistant.', multiline: true }],
        prompt: ['STRING', { default: '', multiline: true, dynamicPrompts: true }],
      },
      /*
       * The image and its three controls, in the node's own order.
       *
       * `use_image` comes last because comfyllama appends it there: ComfyUI
       * stores widget values positionally, so a switch inserted above the two
       * encoding controls would have shifted them in every already-saved
       * workflow.
       */
      optional: {
        image: ['IMAGE'],
        image_max_size: ['INT', { default: 1024, min: 0, max: 4096, step: 64 }],
        image_quality: ['INT', { default: 90, min: 30, max: 100 }],
        use_image: ['BOOLEAN', { default: true }],
      },
    },
  },
  /**
   * Six system prompts in one node, switched by `active`.
   *
   * The slots are declared as `Preset 1…6` and renamed in the graph, which is
   * the whole reason `applyPresetChat` exists — a form built from this
   * definition alone offers names nobody uses.
   */
  LlamaServerPresetChat: {
    display_name: 'Chat with Prompt Presets (llama-server)',
    output: ['STRING', 'STRING', 'STRING'],
    input: {
      required: {
        server: ['LLAMA_SERVER'],
        prompt: ['STRING', { default: '', multiline: true, dynamicPrompts: true }],
        active: [
          ['passthrough', 'Preset 1', 'Preset 2', 'Preset 3', 'Preset 4', 'Preset 5', 'Preset 6'],
          { default: 'passthrough' },
        ],
        slot_count: ['INT', { default: 3, min: 1, max: 6 }],
        max_tokens: ['INT', { default: 512, min: 1, max: 32768 }],
        seed: ['INT', { default: 0, min: 0, max: SEED_MAX }],
      },
      /*
       * Optional, exactly as the node has them. The web extension hides the
       * slots above `slot_count`, and a hidden widget does not survive an
       * "export (API)" — so declaring these required made such a workflow fail
       * validation before any request was made.
       */
      optional: {
        name_1: ['STRING', { default: 'Preset 1' }],
        system_1: ['STRING', { default: '', multiline: true }],
        model_1: ['STRING', { default: '' }],
        name_2: ['STRING', { default: 'Preset 2' }],
        system_2: ['STRING', { default: '', multiline: true }],
        model_2: ['STRING', { default: '' }],
        name_3: ['STRING', { default: 'Preset 3' }],
        system_3: ['STRING', { default: '', multiline: true }],
        model_3: ['STRING', { default: '' }],
        name_4: ['STRING', { default: 'Preset 4' }],
        system_4: ['STRING', { default: '', multiline: true }],
        model_4: ['STRING', { default: '' }],
        name_5: ['STRING', { default: 'Preset 5' }],
        system_5: ['STRING', { default: '', multiline: true }],
        model_5: ['STRING', { default: '' }],
        name_6: ['STRING', { default: 'Preset 6' }],
        system_6: ['STRING', { default: '', multiline: true }],
        model_6: ['STRING', { default: '' }],
        extra_separator: ['STRING', { default: '\\n\\n' }],
        /*
         * Every chat node can take an image now, not just the vision ones. The
         * two encoding controls are widgets, so they are exported whether or
         * not anything is wired to `image` — see `idleImageControl`.
         */
        image: ['IMAGE'],
        image_max_size: ['INT', { default: 1024, min: 0, max: 4096, step: 64 }],
        image_quality: ['INT', { default: 90, min: 30, max: 100 }],
        /* The switch that ignores a connected image; in the node's own order. */
        use_image: ['BOOLEAN', { default: true }],
        /*
         * Run the chosen preset, or hand the prompt straight through.
         *
         * The switch that replaced picking `passthrough` out of a dropdown of
         * system prompts. Latent hides the picker while it is off — see
         * `applyPresetChat` — which is only testable against a node that
         * declares it.
         */
        use_model: ['BOOLEAN', { default: true }],
      },
    },
  },
  /**
   * An empty latent sized by ratio rather than by width and height.
   *
   * `divisible_by` is the numeric combo in the suite: its choices arrive as
   * numbers, and the node compares against numbers.
   */
  /* ---------------------------------------------------------------- */
  /* Video: quantised loaders, a video latent, and the savers           */
  /* ---------------------------------------------------------------- */

  /** ComfyUI-GGUF's loader — how a quantised video model is actually loaded. */
  UnetLoaderGGUF: {
    display_name: 'Unet Loader (GGUF)',
    output: ['MODEL'],
    input: { required: { unet_name: [GGUF_MODELS] } },
  },
  CLIPLoaderGGUF: {
    display_name: 'CLIP Loader (GGUF)',
    output: ['CLIP'],
    input: {
      required: {
        clip_name: [GGUF_CLIPS],
        type: [['ltxv', 'stable_diffusion', 'flux', 'hunyuan_video', 'wan']],
      },
    },
  },
  VAELoader: {
    display_name: 'Load VAE',
    output: ['VAE'],
    input: { required: { vae_name: [VAES] } },
  },
  EmptyLTXVLatentVideo: {
    display_name: 'Empty LTXV Latent Video',
    output: ['LATENT'],
    input: {
      required: {
        width: ['INT', { default: 768, min: 64, max: 16384, step: 32 }],
        height: ['INT', { default: 512, min: 64, max: 16384, step: 32 }],
        // Quantised to 8n+1 by the model, which is what the step is for.
        length: ['INT', { default: 97, min: 9, max: 257, step: 8 }],
        batch_size: ['INT', { default: 1, min: 1, max: 4096 }],
      },
    },
  },
  LTXVConditioning: {
    display_name: 'LTXV Conditioning',
    output: ['CONDITIONING', 'CONDITIONING'],
    input: {
      required: {
        positive: ['CONDITIONING'],
        negative: ['CONDITIONING'],
        frame_rate: ['FLOAT', { default: 25, min: 0, max: 1000, step: 1 }],
      },
    },
  },
  /** Core ComfyUI's own video saver: files its result under `images`. */
  SaveWEBM: {
    display_name: 'Save WEBM',
    output: [],
    output_node: true,
    input: {
      required: {
        images: ['IMAGE'],
        filename_prefix: ['STRING', { default: 'ComfyUI' }],
        codec: [['vp9', 'av1']],
        fps: ['FLOAT', { default: 24, min: 1, max: 120, step: 1 }],
        crf: ['FLOAT', { default: 32, min: 0, max: 63, step: 1 }],
      },
    },
  },
  /*
   * Core ComfyUI's video nodes, which the script writer joins shots with.
   *
   * `ConcatenateVideo` declares its clips as one growing input: `videos`, a
   * template whose slots are named from a prefix and counted from zero.
   */
  LoadVideo: {
    display_name: 'Load Video',
    output: ['VIDEO'],
    input: { required: { file: [['a-clip.webm'], { video_upload: true }] } },
  },
  /** Core's trim: its id has a space in it, and its display name is "Trim Video". */
  'Video Slice': {
    display_name: 'Trim Video',
    output: ['VIDEO'],
    input: {
      required: {
        video: ['VIDEO'],
        start_time: ['FLOAT', { default: 0, min: -100000, max: 100000, step: 0.001 }],
        duration: ['FLOAT', { default: 0, min: 0, step: 0.001 }],
        strict_duration: ['BOOLEAN', { default: false }],
      },
    },
  },
  /** comfyllama's frame-by-frame scaler: what the cut uses to make a clip smaller. */
  ComfyllamaScaleVideo: {
    display_name: 'Scale Video (frame by frame)',
    output: ['VIDEO'],
    input: {
      required: {
        video: ['VIDEO'],
        width: ['INT', { default: 0, min: 0, max: 8192, step: 2 }],
        height: ['INT', { default: 720, min: 0, max: 8192, step: 2 }],
        crf: ['INT', { default: 20, min: 0, max: 51 }],
      },
    },
  },
  ConcatenateVideo: {
    display_name: 'Concatenate Video',
    output: ['VIDEO'],
    input: {
      required: {
        videos: [
          'COMFY_AUTOGROW_V3',
          {
            template: {
              input: { required: { video: ['VIDEO', {}] } },
              prefix: 'video',
              min: 1,
              max: 100,
            },
          },
        ],
        codec: [['auto', 'h264'], { default: 'auto' }],
      },
      optional: { complete_audio: ['AUDIO'] },
    },
  },
  SaveVideo: {
    display_name: 'Save Video',
    output: [],
    output_node: true,
    input: {
      required: {
        video: ['VIDEO'],
        filename_prefix: ['STRING', { default: 'video/ComfyUI' }],
        format: [['auto', 'mp4', 'mkv', 'webm', 'mov'], { default: 'auto' }],
      },
    },
  },
  /** VideoHelperSuite's, which files its result under `gifs` whatever it made. */
  VHS_VideoCombine: {
    display_name: 'Video Combine 🎥🅥🅗🅢',
    output: [],
    output_node: true,
    input: {
      required: {
        images: ['IMAGE'],
        frame_rate: ['FLOAT', { default: 8, min: 1, max: 120, step: 1 }],
        loop_count: ['INT', { default: 0, min: 0, max: 100 }],
        filename_prefix: ['STRING', { default: 'AnimateDiff' }],
        format: [['image/gif', 'video/h264-mp4', 'video/webm']],
        pingpong: ['BOOLEAN', { default: false }],
        save_output: ['BOOLEAN', { default: true }],
      },
    },
  },

  /* -------------------------------------------------------------- */
  /* Audio                                                            */
  /* -------------------------------------------------------------- */

  EmptyLatentAudio: {
    display_name: 'Empty Latent Audio',
    output: ['LATENT'],
    input: {
      required: {
        // Seconds, not frames: the one number that decides what you get, and
        // most of the time spent making it.
        seconds: ['FLOAT', { default: 47.6, min: 1, max: 1000, step: 0.1 }],
        batch_size: ['INT', { default: 1, min: 1, max: 4096 }],
      },
    },
  },
  VAEDecodeAudio: {
    display_name: 'VAE Decode (Audio)',
    output: ['AUDIO'],
    input: { required: { samples: ['LATENT'], vae: ['VAE'] } },
  },
  /** Core ComfyUI's own audio saver: files its result under `audio`, as flac. */
  SaveAudio: {
    display_name: 'Save Audio (FLAC)',
    output: [],
    output_node: true,
    input: {
      required: { audio: ['AUDIO'], filename_prefix: ['STRING', { default: 'audio/ComfyUI' }] },
    },
  },
  SaveAudioMP3: {
    display_name: 'Save Audio (MP3)',
    output: [],
    output_node: true,
    input: {
      required: {
        audio: ['AUDIO'],
        filename_prefix: ['STRING', { default: 'audio/ComfyUI' }],
        quality: [['V0', '128k', '320k'], { default: 'V0' }],
      },
    },
  },

  EmptyLatentByAspectRatio: {
    display_name: 'Empty Latent (Aspect Ratio)',
    output: ['LATENT', 'INT', 'INT', 'INT', 'FLOAT'],
    input: {
      required: {
        aspect_ratio: [ASPECT_RATIOS, { default: '1:1' }],
        megapixels: ['FLOAT', { default: 1.0, min: 0.01, max: 64.0, step: 0.01 }],
        divisible_by: [[8, 16, 32, 64], { default: 8 }],
        batch_size: ['INT', { default: 1, min: 1, max: 4096 }],
      },
      optional: {
        latent_format: [
          ['SD1.5 / SDXL (4 channels)', 'SD3 / Flux (16 channels)', 'Krea 2 (16 channels)'],
          { default: 'SD1.5 / SDXL (4 channels)' },
        ],
        /*
         * The size can come from a connected picture instead of the widgets.
         *
         * Appended after `latent_format` rather than put beside `aspect_ratio`,
         * for the same positional reason as every other switch in this pack —
         * and the order is what the parity test against the real node checks.
         */
        from_image: [['off', 'aspect ratio', 'resolution'], { default: 'off' }],
        image: ['IMAGE'],
        /*
         * A clip carries a third thing besides its shape and its size.
         *
         * A video in ComfyUI is an IMAGE batch, so its length is the first axis
         * of the very tensor the width and height come from — which makes
         * fetching a duration the same gesture as fetching a resolution, and
         * wanted at the same moment. Appended after `image` for the usual
         * positional reason, and the order is what the parity test checks.
         */
        length: ['INT', { default: 1, min: 1, max: 16384 }],
        frame_rate: ['FLOAT', { default: 24.0, min: 0.1, max: 240.0, step: 0.1 }],
      },
    },
  },

  /**
   * MiniMax H3 reference-to-video, one fixed slot per reference.
   *
   * Nine picture slots, three video slots (each with a soundtrack) and three
   * audio slots, every one with a switch and a tag. Forty-eight optional inputs,
   * of which a normal shot uses three — `idleReferenceSlot` is what keeps the
   * form readable, and the order here is what the parity test checks.
   */
  /**
   * comfyllama's folder loader, as its `/object_info` declares it.
   *
   * Missing here until now, which meant every test of the folder browser was a
   * test of an *unknown* node — typed by inspecting its literal value rather
   * than by what the node says, and refused outright by the mock's executor.
   * So the browser could be opened in a test and the workflow behind it could
   * never be run, which is exactly the gap a batch of pictures walks through.
   */
  PrimitiveFloat: {
    display_name: 'Float',
    output: ['FLOAT'],
    input: { required: { value: ['FLOAT', { default: 0 }] } },
  },
  /** cicalooo's H3 Power LoRA Stack: rows arrive as `lora_N` objects. */
  H3PowerLoraStack: {
    display_name: 'H3 Power LoRA Stack',
    output: ['MODEL', 'STRING'],
    input: {
      required: {},
      optional: {
        model: ['MODEL'],
        quantized_layers: [['auto', 'branch', 'merge']],
        adaln_port: [['auto', 'strip', 'off']],
      },
    },
  },
  /**
   * NVIDIA's RTX nodes, declared through ComfyUI's V3 API: a dynamic combo
   * whose chosen option brings its own inputs, and combos written as
   * `["COMBO", { options }]` rather than a bare list.
   */
  RTXVideoSuperResolution: {
    display_name: 'RTX Video Super Resolution',
    output: ['IMAGE'],
    input: {
      required: {
        images: ['IMAGE'],
        resize_type: [
          'COMFY_DYNAMICCOMBO_V3',
          {
            options: [
              {
                key: 'scale by multiplier',
                inputs: {
                  required: { scale: ['FLOAT', { default: 2, min: 1, max: 4, step: 0.01 }] },
                },
              },
              {
                key: 'target dimensions',
                inputs: {
                  required: {
                    width: ['INT', { default: 1920, min: 64, max: 8192, step: 8 }],
                    height: ['INT', { default: 1080, min: 64, max: 8192, step: 8 }],
                  },
                },
              },
            ],
          },
        ],
        quality: ['COMBO', { options: ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'], default: 'ULTRA' }],
        strength: ['FLOAT', { default: 1, min: 0, max: 1, step: 0.01 }],
        image_encoding: [
          'COMBO',
          { options: ['8-bit RGB', '10-bit RGB (RGB10A2)'], default: '8-bit RGB' },
        ],
      },
    },
  },
  RTXVideoFrameGeneration: {
    display_name: 'RTX Video Frame Generation',
    output: ['IMAGE'],
    input: {
      required: {
        images: ['IMAGE'],
        generation_type: [
          'COMFY_DYNAMICCOMBO_V3',
          {
            options: [
              {
                key: 'frame rate multiplier',
                inputs: { required: { multiplier: ['INT', { default: 2, min: 2, max: 16 }] } },
              },
              {
                key: 'specific timestep',
                inputs: {
                  required: { timestep: ['FLOAT', { default: 0.5, min: 0.01, max: 0.99 }] },
                },
              },
            ],
          },
        ],
        mode: ['COMBO', { options: ['LOW', 'MEDIUM', 'HIGH'], default: 'MEDIUM' }],
        automatic_shot_change_detection: ['BOOLEAN', { default: true }],
        shot_change: ['BOOLEAN', { default: false }],
        image_encoding: [
          'COMBO',
          { options: ['8-bit RGB', '10-bit RGB (RGB10A2)'], default: '8-bit RGB' },
        ],
      },
    },
  },
  INTConstant: {
    display_name: 'INT Constant',
    output: ['INT'],
    input: { required: { value: ['INT', { default: 0 }] } },
  },
  /** KJNodes' Model Preview Override: previews a video model's frames itself. */
  ModelPreviewOverrideKJ: {
    display_name: 'Model Preview Override KJ',
    output: ['MODEL'],
    input: {
      required: {
        model: ['MODEL'],
        max_resolution: ['INT', { default: 1024, min: 0, max: 4096 }],
        jpeg_quality: ['INT', { default: 80, min: 1, max: 100 }],
        suppress_default_preview: ['BOOLEAN', { default: true }],
        preview_frames: ['INT', { default: 1, min: 1, max: 1024 }],
        preview_fps: ['INT', { default: 12, min: 1, max: 60 }],
      },
      optional: { vae: ['VAE'], tiny_vae: [['none', 'taeh3_2d_kijai.safetensors']] },
    },
  },
  /**
   * AusBoss's editor furniture: registered so the editor can draw them, with
   * no outputs and never run. The switch panel is read for what it does (see
   * `workflowSwitches`); the callout is only words.
   */
  AUSBOSS_NODES_WorkflowSwitches: {
    display_name: 'Workflow Switches',
    output: [],
    input: { required: {} },
  },
  AUSBOSS_NODES_Callout: {
    display_name: 'Callout',
    output: [],
    input: { required: { text: ['STRING', { multiline: true, default: '' }] } },
  },
  LoadImageFromFolder: {
    display_name: 'Load Image (Folder Browser)',
    output: ['IMAGE', 'MASK', 'STRING'],
    input: {
      required: {
        image: ['STRING', { default: '' }],
      },
    },
  },
  /**
   * The fifteen-slot reference picker, likewise.
   *
   * Declared with every slot it really has — nine pictures, three videos, three
   * audio clips, and the `use_…` switch in front of each — because the thing
   * worth testing is that a video slot is offered clips and an audio slot is
   * offered sound, and that cannot be tested against a node whose slots are
   * guessed from whatever literals a fixture happened to set.
   */
  MiniMaxH3ReferencePicker: {
    display_name: 'MiniMax H3 Reference Picker',
    output: [
      ...Array.from({ length: 9 }, () => 'IMAGE'),
      ...Array.from({ length: 3 }, () => 'IMAGE'),
      ...Array.from({ length: 3 }, () => 'AUDIO'),
      ...Array.from({ length: 3 }, () => 'AUDIO'),
      // Everything switched on, as one bundle for a chat node.
      'LLAMA_REFERENCES',
    ],
    input: {
      required: {
        video_fps: ['INT', { default: 24, min: 1, max: 120 }],
        video_seconds: ['INT', { default: 15, min: 1, max: 60 }],
      },
      optional: {
        ...Object.fromEntries(
          Array.from({ length: 9 }, (_, at) => [
            `picture_${at + 1}`,
            ['STRING', { default: '', comfyllama_browse: 'image' }],
          ]),
        ),
        ...Object.fromEntries(
          Array.from({ length: 3 }, (_, at) => [
            `video_${at + 1}`,
            ['STRING', { default: '', comfyllama_browse: 'video' }],
          ]),
        ),
        ...Object.fromEntries(
          Array.from({ length: 3 }, (_, at) => [
            `audio_${at + 1}`,
            ['STRING', { default: '', comfyllama_browse: 'audio' }],
          ]),
        ),
        ...Object.fromEntries(
          Array.from({ length: 9 }, (_, at) => [
            `use_picture_${at + 1}`,
            ['BOOLEAN', { default: true }],
          ]),
        ),
        ...Object.fromEntries(
          Array.from({ length: 3 }, (_, at) => [
            `use_video_${at + 1}`,
            ['BOOLEAN', { default: true }],
          ]),
        ),
        ...Object.fromEntries(
          Array.from({ length: 3 }, (_, at) => [
            `use_audio_${at + 1}`,
            ['BOOLEAN', { default: true }],
          ]),
        ),
      },
    },
  },
  /**
   * comfyllama's Media Director: the picker's slots, an LLM's settings and the
   * aspect-ratio latent's, in one node. Generated from the node's own
   * INPUT_TYPES (tooltips left out), so the slots and switches are the real ones.
   */
  MediaDirector: {
    display_name: 'Media Director (references, prompt and size)',
    output: [
      'STRING',
      'STRING',
      'LLAMA_REFERENCES',
      'IMAGE',
      'LATENT',
      'INT',
      'INT',
      'INT',
      'FLOAT',
      'STRING',
      'STRING',
      'STRING',
      'INT',
      'FLOAT',
    ],
    output_name: [
      'prompt',
      'thinking',
      'references',
      'starting_image',
      'latent',
      'width',
      'height',
      'length',
      'seconds',
      'prompt_2',
      'prompt_3',
      'prompt_4',
      'segments',
      'segment_seconds',
    ],
    input: {
      required: {
        prompt: ['STRING', { default: '', multiline: true, dynamicPrompts: true }],
        use_llm: [
          'BOOLEAN',
          { default: true, label_on: 'LLM writes the prompt', label_off: 'prompt goes as written' },
        ],
        picture_1: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_1: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_2: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_2: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_3: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_3: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_4: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_4: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_5: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_5: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_6: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_6: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_7: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_7: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_8: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_8: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_9: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_9: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        video_1: ['STRING', { default: '', comfyllama_browse: 'video' }],
        use_video_1: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        video_2: ['STRING', { default: '', comfyllama_browse: 'video' }],
        use_video_2: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        video_3: ['STRING', { default: '', comfyllama_browse: 'video' }],
        use_video_3: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        audio_1: ['STRING', { default: '', comfyllama_browse: 'audio' }],
        use_audio_1: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        audio_2: ['STRING', { default: '', comfyllama_browse: 'audio' }],
        use_audio_2: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        audio_3: ['STRING', { default: '', comfyllama_browse: 'audio' }],
        use_audio_3: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        first_frame_as_picture: [
          'BOOLEAN',
          {
            default: true,
            label_on: "video's first frame fills picture 1",
            label_off: 'picture 1 stays empty',
          },
        ],
        video_fps: ['INT', { default: 24, min: 1, max: 120 }],
        video_seconds: ['INT', { default: 15, min: 1, max: 60 }],
        size_from: [
          ['aspect ratio', "picture 1's shape", "picture 1's size"],
          { default: 'aspect ratio' },
        ],
        aspect_ratio: [
          [
            '1:1',
            '2:3',
            '3:2',
            '3:4',
            '4:3',
            '4:5',
            '5:4',
            '9:16',
            '16:9',
            '9:21',
            '21:9',
            '1:2',
            '2:1',
          ],
          { default: '16:9' },
        ],
        megapixels: ['FLOAT', { default: 1.0, min: 0.01, max: 64.0, step: 0.01 }],
        divisible_by: [[8, 16, 32, 64], { default: 32 }],
        latent_format: [
          ['SD1.5 / SDXL (4 channels)', 'SD3 / Flux (16 channels)', 'Krea 2 (16 channels)'],
          { default: 'SD1.5 / SDXL (4 channels)' },
        ],
        length_from: [['as set', "first video's length"], { default: 'as set' }],
        length: ['INT', { default: 124, min: 1, max: 16384 }],
        frame_rate: ['FLOAT', { default: 24.0, min: 0.1, max: 240.0, step: 0.1 }],
        system: [
          'STRING',
          {
            default: 'You write the prompt for a video model that is given referen',
            multiline: true,
          },
        ],
        base_url: ['STRING', { default: 'http://127.0.0.1:8080' }],
        model: ['STRING', { default: 'auto' }],
        thinking: [['auto', 'on', 'off'], { default: 'auto' }],
        max_tokens: ['INT', { default: 1024, min: 0, max: 1048576 }],
        temperature: ['FLOAT', { default: 0.7, min: 0.0, max: 5.0, step: 0.01 }],
        top_p: ['FLOAT', { default: 0.95, min: 0.0, max: 1.0, step: 0.01 }],
        llm_seed: ['INT', { default: 0, min: -1, max: 4294967295 }],
        video_mode: [['auto', 'frames', 'native'], { default: 'auto' }],
        video_frames: ['INT', { default: 8, min: 1, max: 64 }],
        image_max_size: ['INT', { default: 1024, min: 0, max: 4096, step: 64 }],
        timeout: ['INT', { default: 300, min: 1, max: 3600 }],
        auth: [['auto', 'bearer', 'basic', 'none'], { default: 'auto' }],
        api_key: ['STRING', { default: '' }],
        username: ['STRING', { default: '' }],
        password: ['STRING', { default: '' }],
        segments: ['INT', { default: 1, min: 1, max: 4 }],
        prompt_2: ['STRING', { default: '', multiline: true, dynamicPrompts: true }],
        prompt_3: ['STRING', { default: '', multiline: true, dynamicPrompts: true }],
        prompt_4: ['STRING', { default: '', multiline: true, dynamicPrompts: true }],
        duration: ['FLOAT', { default: 0.0, min: 0.0, max: 600.0, step: 0.5 }],
        max_segment_seconds: ['FLOAT', { default: 15.0, min: 1.0, max: 30.0, step: 0.5 }],
      },
      optional: { server: ['LLAMA_SERVER', {}] },
    },
  },
  /** The Director with every media item on its own output. Generated from the node. */
  MediaDirectorSplit: {
    display_name: 'Media Director (one output per media)',
    output: [
      'STRING',
      'INT',
      'INT',
      'INT',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'AUDIO',
      'AUDIO',
      'AUDIO',
      'AUDIO',
      'AUDIO',
      'AUDIO',
      'STRING',
    ],
    output_name: [
      'prompt',
      'width',
      'height',
      'length',
      'picture_1',
      'picture_2',
      'picture_3',
      'picture_4',
      'picture_5',
      'picture_6',
      'picture_7',
      'picture_8',
      'picture_9',
      'video_1',
      'video_2',
      'video_3',
      'video_1_audio',
      'video_2_audio',
      'video_3_audio',
      'audio_1',
      'audio_2',
      'audio_3',
      'thinking',
    ],
    input: {
      required: {
        prompt: ['STRING', { default: '', multiline: true, dynamicPrompts: true }],
        use_llm: [
          'BOOLEAN',
          { default: true, label_on: 'LLM writes the prompt', label_off: 'prompt goes as written' },
        ],
        picture_1: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_1: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_2: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_2: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_3: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_3: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_4: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_4: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_5: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_5: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_6: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_6: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_7: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_7: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_8: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_8: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        picture_9: ['STRING', { default: '', comfyllama_browse: 'image' }],
        use_picture_9: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        video_1: ['STRING', { default: '', comfyllama_browse: 'video' }],
        use_video_1: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        video_2: ['STRING', { default: '', comfyllama_browse: 'video' }],
        use_video_2: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        video_3: ['STRING', { default: '', comfyllama_browse: 'video' }],
        use_video_3: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        audio_1: ['STRING', { default: '', comfyllama_browse: 'audio' }],
        use_audio_1: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        audio_2: ['STRING', { default: '', comfyllama_browse: 'audio' }],
        use_audio_2: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        audio_3: ['STRING', { default: '', comfyllama_browse: 'audio' }],
        use_audio_3: ['BOOLEAN', { default: true, label_on: 'on', label_off: 'off' }],
        first_frame_as_picture: [
          'BOOLEAN',
          {
            default: true,
            label_on: "video's first frame fills picture 1",
            label_off: 'picture 1 stays empty',
          },
        ],
        video_fps: ['INT', { default: 24, min: 1, max: 120 }],
        video_seconds: ['INT', { default: 15, min: 1, max: 60 }],
        size_from: [
          ['aspect ratio', "picture 1's shape", "picture 1's size"],
          { default: 'aspect ratio' },
        ],
        aspect_ratio: [
          [
            '1:1',
            '2:3',
            '3:2',
            '3:4',
            '4:3',
            '4:5',
            '5:4',
            '9:16',
            '16:9',
            '9:21',
            '21:9',
            '1:2',
            '2:1',
          ],
          { default: '16:9' },
        ],
        megapixels: ['FLOAT', { default: 1.0, min: 0.01, max: 64.0, step: 0.01 }],
        divisible_by: [[8, 16, 32, 64], { default: 32 }],
        length_from: [['as set', "first video's length"], { default: 'as set' }],
        system: [
          'STRING',
          {
            default: 'You write the prompt for a video model that is given referen',
            multiline: true,
          },
        ],
        base_url: ['STRING', { default: 'http://127.0.0.1:8080' }],
        model: ['STRING', { default: 'auto' }],
        thinking: [['auto', 'on', 'off'], { default: 'auto' }],
        max_tokens: ['INT', { default: 1024, min: 0, max: 1048576 }],
        temperature: ['FLOAT', { default: 0.7, min: 0.0, max: 5.0, step: 0.01 }],
        top_p: ['FLOAT', { default: 0.95, min: 0.0, max: 1.0, step: 0.01 }],
        llm_seed: ['INT', { default: 0, min: -1, max: 4294967295 }],
        video_mode: [['auto', 'frames', 'native'], { default: 'auto' }],
        video_frames: ['INT', { default: 8, min: 1, max: 64 }],
        image_max_size: ['INT', { default: 1024, min: 0, max: 4096, step: 64 }],
        timeout: ['INT', { default: 300, min: 1, max: 3600 }],
        auth: [['auto', 'bearer', 'basic', 'none'], { default: 'auto' }],
        api_key: ['STRING', { default: '' }],
        username: ['STRING', { default: '' }],
        password: ['STRING', { default: '' }],
        duration: ['FLOAT', { default: 5.0, min: 0.25, max: 60.0, step: 0.5 }],
      },
      optional: { server: ['LLAMA_SERVER', {}] },
    },
  },
  MiniMaxH3ReferencesFlat: {
    input: {
      required: {
        clip: ['CLIP'],
        vae: ['VAE'],
        audio_vae: ['VAE'],
        prompt: ['STRING', { multiline: true }],
        width: ['INT', { default: 1344, min: 32, max: 16384, step: 32 }],
        height: ['INT', { default: 768, min: 32, max: 16384, step: 32 }],
        length: ['INT', { default: 124, min: 5, max: 3600, step: 17 }],
        ref_image_size: [['match', 'max'], { default: 'match' }],
      },
      optional: {
        image_1: ['IMAGE', { lazy: true }],
        image_1_on: ['BOOLEAN', { default: true }],
        image_1_tag: ['STRING', { default: '' }],
        image_2: ['IMAGE', { lazy: true }],
        image_2_on: ['BOOLEAN', { default: true }],
        image_2_tag: ['STRING', { default: '' }],
        image_3: ['IMAGE', { lazy: true }],
        image_3_on: ['BOOLEAN', { default: true }],
        image_3_tag: ['STRING', { default: '' }],
        image_4: ['IMAGE', { lazy: true }],
        image_4_on: ['BOOLEAN', { default: true }],
        image_4_tag: ['STRING', { default: '' }],
        image_5: ['IMAGE', { lazy: true }],
        image_5_on: ['BOOLEAN', { default: true }],
        image_5_tag: ['STRING', { default: '' }],
        image_6: ['IMAGE', { lazy: true }],
        image_6_on: ['BOOLEAN', { default: true }],
        image_6_tag: ['STRING', { default: '' }],
        image_7: ['IMAGE', { lazy: true }],
        image_7_on: ['BOOLEAN', { default: true }],
        image_7_tag: ['STRING', { default: '' }],
        image_8: ['IMAGE', { lazy: true }],
        image_8_on: ['BOOLEAN', { default: true }],
        image_8_tag: ['STRING', { default: '' }],
        image_9: ['IMAGE', { lazy: true }],
        image_9_on: ['BOOLEAN', { default: true }],
        image_9_tag: ['STRING', { default: '' }],
        video_1: ['IMAGE', { lazy: true }],
        video_1_audio: ['AUDIO', { lazy: true }],
        video_1_on: ['BOOLEAN', { default: true }],
        video_1_tag: ['STRING', { default: '' }],
        video_2: ['IMAGE', { lazy: true }],
        video_2_audio: ['AUDIO', { lazy: true }],
        video_2_on: ['BOOLEAN', { default: true }],
        video_2_tag: ['STRING', { default: '' }],
        video_3: ['IMAGE', { lazy: true }],
        video_3_audio: ['AUDIO', { lazy: true }],
        video_3_on: ['BOOLEAN', { default: true }],
        video_3_tag: ['STRING', { default: '' }],
        audio_1: ['AUDIO', { lazy: true }],
        audio_1_on: ['BOOLEAN', { default: true }],
        audio_1_tag: ['STRING', { default: '' }],
        audio_2: ['AUDIO', { lazy: true }],
        audio_2_on: ['BOOLEAN', { default: true }],
        audio_2_tag: ['STRING', { default: '' }],
        audio_3: ['AUDIO', { lazy: true }],
        audio_3_on: ['BOOLEAN', { default: true }],
        audio_3_tag: ['STRING', { default: '' }],
      },
    },
    output: ['CONDITIONING', 'LATENT', 'STRING'],
    output_name: ['positive', 'latent', 'prompt'],
  },
};

/** The picker with only the bundle and picture 1 coming out: the same slots. */
objectInfoFixture.MiniMaxH3ReferencePickerCompact = {
  ...objectInfoFixture.MiniMaxH3ReferencePicker!,
  display_name: 'MiniMax H3 Reference Picker (compact)',
  output: ['LLAMA_REFERENCES', 'IMAGE'],
  output_name: ['references', 'starting_image'],
};
