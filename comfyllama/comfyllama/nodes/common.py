"""Input definitions shared by the node classes."""

from __future__ import annotations

from typing import Any, Dict, List, Tuple

CATEGORY = "llama.cpp"
CATEGORY_SERVER = "llama.cpp/server"
CATEGORY_ADVANCED = "llama.cpp/advanced"
CATEGORY_UTILS = "llama.cpp/utils"
# General-purpose nodes that have nothing to do with llama.cpp.
CATEGORY_LATENT = "comfyllama/latent"

MAX_SEED = 0xFFFFFFFFFFFFFFFF

# Chat templates that ship with llama-cpp-python.  The list is merged with
# whatever the installed version registers, so newer templates show up
# automatically.
FALLBACK_CHAT_FORMATS: List[str] = [
    "chatml", "llama-2", "llama-3", "mistral-instruct", "mistrallite", "gemma",
    "zephyr", "vicuna", "alpaca", "qwen", "phi-3", "openchat", "chatglm3",
    "openbuddy", "redpajama-incite", "snoozy", "intel", "oasst_llama",
    "baichuan-2", "saiga",
]


def chat_formats() -> List[str]:
    """``auto`` plus every chat template known to the installed binding.

    ``auto`` means "use the template stored in the GGUF metadata", which is the
    right answer for practically every modern model.
    """
    names = set(FALLBACK_CHAT_FORMATS)
    try:
        from llama_cpp.llama_chat_format import LlamaChatCompletionHandlerRegistry

        registry = LlamaChatCompletionHandlerRegistry()
        handlers = getattr(registry, "_chat_handlers", None)
        if isinstance(handlers, dict):
            names.update(str(name) for name in handlers)
    except Exception:
        pass
    return ["auto"] + sorted(names)


def seed_input(tooltip: str = "Sampling seed. -1 draws a new random seed on every run.") -> Any:
    return ("INT", {
        "default": -1,
        "min": -1,
        "max": MAX_SEED,
        "control_after_generate": True,
        "tooltip": tooltip,
    })


def thinking_input() -> Any:
    """The reasoning switch shown on the chat nodes."""
    from ..reasoning import THINKING_MODES

    return (THINKING_MODES, {
        "default": "auto",
        "tooltip": "Reasoning models only. 'auto' leaves the model's default "
                   "alone; 'on'/'off' request thinking explicitly. The chain of "
                   "thought is always returned on the separate 'thinking' "
                   "output and kept out of 'text' and the chat history.",
    })


#: How a clip is sent to a llama-server. See ``media_inputs``.
VIDEO_MODES = ["auto", "frames", "native"]

#: How many picture inputs a chat node can grow to.
MAX_IMAGES = 8


def image_input_name(index: int) -> str:
    """``image`` for the first picture, ``image_2`` onwards for the rest."""
    return "image" if index == 1 else f"image_{index}"


def image_inputs(lazy: bool = True) -> Dict[str, Any]:
    """Optional image input, its switch, and its encoding controls.

    Any chat node accepts images; whether they are understood depends on the
    model behind it having a multimodal projector.

    ``use_image`` is the switch in front of it. A graph is a fixed set of
    links, so a workflow that captions an image and a workflow that only writes
    text were otherwise two separate graphs, or one graph edited by hand each
    time — dragging the link off, and dragging it back on when the picture was
    wanted again. Off, the image is not sent; and because ``image`` is lazy, the
    branch that produced it is not executed either, so switching it off costs
    nothing rather than costing a load and an encode whose result is discarded.

    ``lazy`` is on by default and only worth turning off for a node that cannot
    implement ``check_lazy_status`` — a lazy input that nobody ever asks for
    stays ``None`` forever.
    """
    image: Dict[str, Any] = {
        "tooltip": "Optional. Sends the image (or the whole batch) with the "
                   "prompt. Needs a multimodal model: the vision loader "
                   "in-process, or llama-server started with --mmproj. "
                   "Switched off by 'use_image' without unplugging it.",
    }
    if lazy:
        image["lazy"] = True
    # More pictures than one batch can hold: a batch is one size, and pictures
    # to compare or combine rarely are. The web extension shows these one at a
    # time — connecting one makes the next appear — so a node with one picture
    # still has one empty slot, not seven. Sockets, not widgets, so adding them
    # moves no saved widget value.
    more: Dict[str, Any] = {}
    for index in range(2, MAX_IMAGES + 1):
        extra: Dict[str, Any] = {
            "tooltip": f"Optional. Picture {index}, sent after the ones before "
                       "it. Pictures of different sizes each need their own "
                       "input; 'use_image' switches them all off.",
        }
        if lazy:
            extra["lazy"] = True
        more[image_input_name(index)] = ("IMAGE", extra)
    return {
        "image": ("IMAGE", image),
        **more,
        "image_max_size": ("INT", {
            "default": 1024, "min": 0, "max": 4096, "step": 64,
            "tooltip": "Longest edge the image is scaled to before it is sent. "
                       "0 disables resizing. Ignored without an image.",
        }),
        "image_quality": ("INT", {
            "default": 90, "min": 30, "max": 100,
            "tooltip": "JPEG quality; 100 sends lossless PNG.",
        }),
        # Last, though it governs the two above it.
        #
        # ComfyUI's graph format stores widget values as a positional list, so
        # a widget inserted in the middle shifts every value after it in an
        # already-saved workflow — a size becomes a quality, silently. Appended,
        # an older workflow simply has no value for it and takes the default,
        # which is the behaviour it already had. The web extension greys out the
        # two encoding controls while this is off, so the order reads correctly
        # on the node even though it does not in this dict.
        "use_image": ("BOOLEAN", {
            "default": True,
            "label_on": "send image",
            "label_off": "no image",
            "tooltip": "Off ignores whatever is wired to 'image' and sends a "
                       "text-only prompt. The nodes feeding the image are not "
                       "run at all, so this is the cheap way to use one "
                       "workflow both with and without a picture.",
        }),
    }


def media_inputs(lazy: bool = True) -> Dict[str, Any]:
    """A clip and a sound beside the picture, for a model that takes all three.

    The models worth running through these nodes are fully multimodal now — they
    watch and listen as readily as they look — and a chat node that only ever
    took a still was the narrowest part of the pack. Two more optional inputs
    rather than one general "media" socket, because ComfyUI's types are the
    thing that stops a clip being wired where a sound belongs, and because they
    are genuinely encoded differently on the way out: frames as pictures, sound
    as a WAV file.

    A clip arrives as an ``IMAGE`` batch — that is what ComfyUI's own *Get Video
    Components* hands out, and what this pack's reference picker hands out — so
    the difference between this and ``image`` is not the type but the count.
    ``video_frames`` decides how many of them are actually sent; see
    ``sample_frames`` for why sending all of them is not an option.

    Appended after the image controls wherever these are used, never
    interleaved: ComfyUI stores widget values positionally, so a widget inserted
    in the middle shifts every value after it in a workflow somebody already
    saved.
    """
    video: Dict[str, Any] = {
        "tooltip": "Optional. A clip, as the IMAGE batch that 'Get Video "
                   "Components' or this pack's reference picker produces. Some "
                   "of its frames are sent with the prompt — see 'video_frames'.",
    }
    audio: Dict[str, Any] = {
        "tooltip": "Optional. A sound, sent with the prompt as a WAV. Needs a "
                   "model that takes audio, and llama-server started with the "
                   "matching --mmproj.",
    }
    references: Dict[str, Any] = {
        "tooltip": "Optional. Everything switched on in the MiniMax H3 reference "
                   "picker, on one wire: every picture, every clip (frames and "
                   "soundtrack) and every sound, each introduced to the model "
                   "by the label H3 will use — <Picture 1>, <Video 1>, <Audio 2> "
                   "— so the prompt it writes refers to them correctly.",
    }
    if lazy:
        video["lazy"] = True
        audio["lazy"] = True
        references["lazy"] = True

    return {
        "video": ("IMAGE", video),
        "audio": ("AUDIO", audio),
        "video_frames": ("INT", {
            "default": 8, "min": 1, "max": 64,
            "tooltip": "How many frames of the clip to send, spread evenly "
                       "across it. Fifteen seconds at 24fps is 360 frames; a "
                       "model asked to look at all of them will either refuse "
                       "or spend a minute of context on a shot that barely moves.",
        }),
        "use_video": ("BOOLEAN", {
            "default": True,
            "label_on": "send video",
            "label_off": "no video",
            "tooltip": "Off ignores whatever is wired to 'video'. The nodes "
                       "feeding it are not run at all.",
        }),
        "use_audio": ("BOOLEAN", {
            "default": True,
            "label_on": "send audio",
            "label_off": "no audio",
            "tooltip": "Off ignores whatever is wired to 'audio'. The nodes "
                       "feeding it are not run at all.",
        }),
        # Last, after every widget above, so a saved workflow's values keep
        # their places. See ``comfyllama.references``.
        "references": ("LLAMA_REFERENCES", references),
        "use_references": ("BOOLEAN", {
            "default": True,
            "label_on": "send references",
            "label_off": "no references",
            "tooltip": "Off ignores whatever is wired to 'references'.",
        }),
        "video_mode": (VIDEO_MODES, {
            "default": "auto",
            "tooltip": "How a clip reaches a llama-server. frames: some of its "
                       "frames, as pictures — works with any vision model. "
                       "native: the clip itself, which the server decodes and "
                       "timestamps (needs a recent llama-server with ffmpeg and "
                       "a model that takes video). auto: native when the server "
                       "says the model takes video, frames otherwise. Native "
                       "falls back to frames if the server refuses it. In "
                       "native mode the server's --video-fps (or the model's own "
                       "rate) decides how many frames it looks at, not "
                       "'video_frames'.",
        }),
    }


def active_media(kwargs: Dict[str, Any]) -> Dict[str, Any]:
    """The clip and the sound to send, honouring their switches.

    The same shape as ``active_image`` and for the same reason: "is there a clip
    on this turn" is asked in more than one place, and two of those answering
    differently is how a node sends a picture it has already decided not to.
    """
    return {
        "video": kwargs.get("video") if kwargs.get("use_video", True) else None,
        "audio": kwargs.get("audio") if kwargs.get("use_audio", True) else None,
        "references": (kwargs.get("references")
                       if kwargs.get("use_references", True) else None),
    }


def active_image(image, use_image=True, extra=None):
    """The picture or pictures to send, or ``None`` while the switch is off.

    One place, because "is there a picture on this turn" is asked by every
    chat node and by the vision check in front of them, and two of those
    answering differently is how a node ends up demanding a projector for an
    image it is not going to send.

    ``extra`` is the node's other keyword arguments, where ``image_2`` onwards
    arrive. One picture comes back as itself, as it always did; several come
    back as a list, in input order, for ``user_content`` to send one by one.
    """
    if not use_image:
        return None
    pictures = [image] + [
        (extra or {}).get(image_input_name(index)) for index in range(2, MAX_IMAGES + 1)
    ]
    pictures = [picture for picture in pictures if picture is not None]
    if not pictures:
        return None
    return pictures[0] if len(pictures) == 1 else pictures


def wants_image(kwargs: Dict[str, Any]) -> List[str]:
    """The lazy media inputs, named only when they are switched on.

    ComfyUI evaluates a lazy input when ``check_lazy_status`` asks for it by
    name, and not before. Returning nothing here is what keeps the upstream
    branch from running while the switch is off — which is the whole value of
    the switches: off costs nothing rather than costing a decode whose result is
    thrown away.

    Named for the image because that is all it used to cover; it answers for the
    clip and the sound too now, and the three are asked in exactly the same way.
    """
    wanted: List[str] = []
    for name, switch in media_switches():
        if not kwargs.get(switch, True):
            continue
        if name in kwargs and kwargs.get(name) is None:
            wanted.append(name)
    return wanted


def media_switches() -> List[Tuple[str, str]]:
    """Every lazy media input, with the switch that governs it."""
    pictures = [(image_input_name(index), "use_image") for index in range(1, MAX_IMAGES + 1)]
    return pictures + [("video", "use_video"), ("audio", "use_audio"),
                       ("references", "use_references")]


def generation_inputs() -> Dict[str, Any]:
    """The handful of sampling controls that belong on every generation node."""
    return {
        "max_tokens": ("INT", {
            "default": 512, "min": 0, "max": 1 << 20,
            "tooltip": "Maximum number of tokens to generate. 0 = until the "
                       "context window is full or a stop sequence is hit.",
        }),
        "temperature": ("FLOAT", {
            "default": 0.7, "min": 0.0, "max": 5.0, "step": 0.01,
            "tooltip": "0 makes sampling greedy/deterministic.",
        }),
        "top_p": ("FLOAT", {"default": 0.95, "min": 0.0, "max": 1.0, "step": 0.01}),
        "seed": seed_input(),
    }


def is_changed_for_seed(seed: int) -> Any:
    """Force a re-run when the seed is random, keep caching otherwise."""
    if seed is not None and int(seed) < 0:
        return float("nan")
    return seed
