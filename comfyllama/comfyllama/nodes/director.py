"""The Media Director: references, the prompt and the size, in one node.

A MiniMax H3 workflow used to start with three nodes and a tangle of wires
between them: the Reference Picker for the pictures, clips and sounds; the
llama-server all-in-one to write the prompt from them; and the aspect-ratio
latent for the size. This is the three as one node, with a short row of
outputs instead of twenty-odd:

- ``prompt`` — the prompt the LLM wrote from your idea and the references, or
  your text as it is when the LLM is switched off.
- ``thinking`` — the model's reasoning, when it gave any.
- ``references`` — every switched-on slot on one wire, for the Slots node's
  ``references`` input (or a chat node of your own).
- ``starting_image`` — picture 1, or the first frame of the first video when
  picture 1 is empty. Nothing when there is neither.
- ``latent``, ``width``, ``height``, ``length``, ``seconds`` — the size.

The node is built from ordinary inputs, not ComfyUI's newer dynamic ones, so
it runs on any ComfyUI, exports to API format like any other node, and Latent
reads it without learning anything new. The editor hides what is not in use:
empty slots past the next one, and the LLM's settings while it is off.

**The LLM is asked once per change.** ComfyUI reruns a node whenever any of
its inputs changes, and this node has a size and a prompt in it — so changing
the megapixels would otherwise ask the model for a new prompt as well. The
answer is kept, keyed by everything the model is shown, and asked again only
when one of those changes or ``llm_seed`` is -1.
"""

from __future__ import annotations

import hashlib
import json
import math
from collections import OrderedDict
from typing import Any, Dict, List, NamedTuple, Optional, Tuple

from ..server import AUTH_MODES, LlamaServer
from .common import thinking_input
from .latent import (DEFAULT_FORMAT, FROM_IMAGE_OFF, FROM_IMAGE_RATIO,
                     FROM_IMAGE_RESOLUTION, LATENT_FORMATS, RATIO_LABELS,
                     image_size, plan_dimensions)
from .refpicker import (MAX_AUDIOS, MAX_PICTURES, MAX_VIDEO_SECONDS, MAX_VIDEOS,
                        REFERENCES_TYPE, TARGET_FPS, MiniMaxH3ReferencePicker,
                        _slot, _switch, h3_length)

CATEGORY_DIRECTOR = "comfyllama/minimax"

#: Where the size comes from.
SIZE_FROM_RATIO = "aspect ratio"
SIZE_FROM_PICTURE_SHAPE = "picture 1's shape"
SIZE_FROM_PICTURE_SIZE = "picture 1's size"
SIZE_FROM = [SIZE_FROM_RATIO, SIZE_FROM_PICTURE_SHAPE, SIZE_FROM_PICTURE_SIZE]
_SIZE_MODES = {
    SIZE_FROM_RATIO: FROM_IMAGE_OFF,
    SIZE_FROM_PICTURE_SHAPE: FROM_IMAGE_RATIO,
    SIZE_FROM_PICTURE_SIZE: FROM_IMAGE_RESOLUTION,
}

#: Where the length comes from.
LENGTH_AS_SET = "as set"
LENGTH_FROM_VIDEO = "first video's length"
LENGTH_FROM = [LENGTH_AS_SET, LENGTH_FROM_VIDEO]

DEFAULT_SYSTEM = (
    "You write the prompt for a video model that is given reference material. "
    "Turn the user's idea into one clear paragraph describing the shot: who and "
    "what is in it, what happens, the camera, the light and the sound. Refer to "
    "each reference by its label exactly as given — <Picture 1>, <Video 1>, "
    "<Audio 1> — and only to references you were shown. Answer with the prompt "
    "alone, no preamble."
)

#: Every input that only matters while the LLM is on. Read by the web extension
#: and by Latent to hide them while it is off, so keep the three in step.
LLM_INPUTS = [
    "system", "base_url", "model", "thinking", "max_tokens", "temperature",
    "top_p", "llm_seed", "video_mode", "video_frames", "image_max_size",
    "timeout", "auth", "api_key", "username", "password",
]

#: The slot inputs, in the order the picker reads them.
SLOT_NAMES = (
    [f"picture_{index}" for index in range(1, MAX_PICTURES + 1)]
    + [f"video_{index}" for index in range(1, MAX_VIDEOS + 1)]
    + [f"audio_{index}" for index in range(1, MAX_AUDIOS + 1)]
)


def _slot_inputs() -> Dict[str, Any]:
    """Each slot's path with its switch beside it."""
    inputs: Dict[str, Any] = {}
    for name in SLOT_NAMES:
        kind, index = name.rsplit("_", 1)
        browse = {"picture": "image"}.get(kind, kind)
        label = {"picture": "Reference picture", "video": "Reference video",
                 "audio": "Reference audio"}[kind]
        inputs[name] = _slot(browse, int(index), label)
        inputs[f"use_{name}"] = _switch(browse, int(index), label)
    return inputs


def _slot_values(kwargs: Dict[str, Any]) -> Dict[str, Any]:
    """The picker's own inputs out of this node's: slots, switches, first frame."""
    wanted = set(SLOT_NAMES) | {f"use_{name}" for name in SLOT_NAMES}
    wanted.add("first_frame_as_picture")
    return {name: value for name, value in kwargs.items() if name in wanted}


# --- remembering the LLM's answer ------------------------------------------

_ANSWERS: "OrderedDict[str, Tuple[List[str], str]]" = OrderedDict()
_ANSWERS_KEPT = 32


def answer_key(settings: Dict[str, Any], references: List[Dict[str, Any]]) -> str:
    """Everything the model is shown, as one key.

    The references by their labels and file names plus a fingerprint of the
    pixels, so a file replaced under the same name is a new question.
    """
    shown: List[Any] = []
    for reference in references or []:
        shown.append([reference.get("label"), reference.get("name"),
                      _fingerprint(reference.get("value")),
                      _fingerprint(reference.get("audio"))])
    blob = json.dumps({"settings": settings, "references": shown},
                      sort_keys=True, default=str)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _fingerprint(value: Any) -> Optional[str]:
    """A cheap, stable mark for a tensor or a ComfyUI audio dict."""
    if value is None:
        return None
    if isinstance(value, dict):
        waveform = value.get("waveform")
        return f"audio:{value.get('sample_rate')}:{_fingerprint(waveform)}"
    shape = tuple(getattr(value, "shape", ()) or ())
    try:
        flat = value.reshape(-1)
        count = int(flat.shape[0])
        step = max(1, count // 4096)
        sample = flat[::step][:4096].float().cpu().numpy().tobytes()
        digest = hashlib.sha1(sample).hexdigest()
    except Exception:  # Not a tensor: its text is the best mark there is.
        digest = hashlib.sha1(repr(value).encode("utf-8")).hexdigest()
    return f"{shape}:{digest}"


def remembered(key: str) -> Optional[Tuple[List[str], str]]:
    found = _ANSWERS.get(key)
    if found is not None:
        _ANSWERS.move_to_end(key)
    return found


def remember(key: str, answer: Tuple[List[str], str]) -> None:
    _ANSWERS[key] = answer
    _ANSWERS.move_to_end(key)
    while len(_ANSWERS) > _ANSWERS_KEPT:
        _ANSWERS.popitem(last=False)


def forget_answers() -> None:
    _ANSWERS.clear()


#: How many segments a long-sequence workflow can be made of.
MAX_SEGMENTS = 4

SEGMENT_RULES = (
    "The video is one continuous take made of several segments, played one "
    "after another. Write one prompt per segment. Each segment's prompt stands "
    "on its own: repeat the subject, the setting and the camera, then say what "
    "happens in that segment, carrying on from the one before. Answer with JSON "
    'only: {"segments": ["first segment", "second segment", ...]}, one string '
    "per segment, in order."
)


def segment_count(kwargs: Dict[str, Any]) -> int:
    try:
        count = int(kwargs.get("segments", 1) or 1)
    except (TypeError, ValueError):
        count = 1
    return max(1, min(MAX_SEGMENTS, count))


#: H3 runs at 24 frames a second, on a grid of 17 from 5.
H3_FPS = 24


def h3_frames(frames: float) -> int:
    """Frames snapped up to H3's grid of 17 from 5, as the workflows do it."""
    whole = max(5, int(round(frames)))
    return whole + (5 - whole % 17) % 17


def take_frames(count: int, window: int) -> int:
    """How long a take of `count` segments of `window` frames comes out.

    The long-sequence workflow's own sums, copied: each segment is at least 22
    frames, neighbouring segments share 39 of them (fewer for very short
    ones), and the shared frames are counted once. One segment is simply its
    own length.
    """
    if count <= 1:
        return window
    window = max(22, window)
    extra = count - 1
    overlap = 22 if window == 56 and extra == 3 else min(39, window - 17)
    return window + extra * (window - overlap)


class TakePlan(NamedTuple):
    count: int
    window: int  # frames per segment
    total: int   # frames in the whole take

    @property
    def segment_seconds(self) -> float:
        return self.window / H3_FPS

    @property
    def seconds(self) -> float:
        return self.total / H3_FPS


def plan_take(duration: float, max_segment_seconds: float) -> TakePlan:
    """The fewest segments, each no longer than the maximum, for a take this long.

    Then the segment length whose take comes closest to the duration. A take
    longer than four segments of the maximum is four of the maximum, and the
    log says so.
    """
    target = max(0.0, float(duration)) * H3_FPS
    longest = h3_frames(max(1.0, float(max_segment_seconds)) * H3_FPS)
    windows = list(range(5, longest + 1, 17))
    for count in range(1, MAX_SEGMENTS + 1):
        usable = [w for w in windows if count == 1 or w >= 22]
        # Within half a grid step of the duration counts as long enough.
        if take_frames(count, longest) + 8 < target and count < MAX_SEGMENTS:
            continue
        window = min(usable, key=lambda w: (abs(take_frames(count, w) - target), w))
        plan = TakePlan(count, window, take_frames(count, window))
        # Short only because even four of the longest segments are too few;
        # a take a little off the duration is just H3's frame grid.
        if count == MAX_SEGMENTS and window == longest and plan.total + 8 < target:
            print(f"[comfyllama] Media Director: {duration:g} s is longer than "
                  f"{MAX_SEGMENTS} segments of {max_segment_seconds:g} s; making "
                  f"{plan.seconds:.1f} s.")
        return plan
    raise AssertionError("unreachable")


def plan_from(kwargs: Dict[str, Any]) -> Optional[TakePlan]:
    """The plan for the 'duration' setting, or None while it is 0 (off)."""
    try:
        duration = float(kwargs.get("duration", 0) or 0)
    except (TypeError, ValueError):
        duration = 0.0
    if duration <= 0:
        return None
    return plan_take(duration, float(kwargs.get("max_segment_seconds", 15) or 15))


def segment_schema(count: int) -> Dict[str, Any]:
    """The JSON the LLM is held to: exactly `count` prompts."""
    return {
        "type": "object",
        "properties": {"segments": {
            "type": "array", "items": {"type": "string"},
            "minItems": count, "maxItems": count,
        }},
        "required": ["segments"],
    }


def segment_question(prompt: str, count: int, notes: Dict[int, str],
                     plan: Optional[TakePlan] = None) -> str:
    """The idea, the number of segments, their timing, and any segment described."""
    lines = [prompt.strip(), "", f"Write {count} segments."]
    if plan is not None:
        lines.append(f"The take lasts about {plan.seconds:.0f} seconds: {count} "
                     f"segments of about {plan.segment_seconds:.0f} seconds each, "
                     "so give each segment about that much action.")
    for index, note in sorted(notes.items()):
        if note:
            lines.append(f"Segment {index} should show: {note}")
    return "\n".join(lines).strip()


def read_segments(answer: str, count: int) -> List[str]:
    """The prompts out of the LLM's JSON answer, one per segment."""
    text = (answer or "").strip()
    # A model that wraps JSON in a code fence despite the grammar.
    if text.startswith("```"):
        text = text.strip("`")
        text = text[text.find("{"):] if "{" in text else text
    try:
        data = json.loads(text)
    except json.JSONDecodeError as error:
        raise ValueError(
            "The LLM was asked for the segment prompts as JSON and answered "
            f"with something else ({error}). Try again, or raise max_tokens if "
            "the answer was cut off."
        ) from error
    items = data.get("segments") if isinstance(data, dict) else data
    if not isinstance(items, list):
        raise ValueError("The LLM's answer has no list of segments in it.")
    texts = [str(item).strip() for item in items[:count]]
    # A short list leaves the rest blank, which the workflow reads as
    # "reuse segment 1".
    return texts + [""] * (count - len(texts))


class MediaDirector:
    """References, the prompt and the size of a video, in one node."""

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        return {
            "required": {
                "prompt": ("STRING", {
                    "default": "",
                    "multiline": True,
                    "dynamicPrompts": True,
                    "tooltip": "Your idea for the shot. With the LLM on, it "
                               "writes the prompt from this and the references; "
                               "off, this is the prompt.",
                }),
                "use_llm": ("BOOLEAN", {
                    "default": True,
                    "label_on": "LLM writes the prompt",
                    "label_off": "prompt goes as written",
                    "tooltip": "Off sends your text as the prompt and asks no "
                               "model anything.",
                }),
                **_slot_inputs(),
                "first_frame_as_picture": ("BOOLEAN", {
                    "default": True,
                    "label_on": "video's first frame fills picture 1",
                    "label_off": "picture 1 stays empty",
                    "tooltip": "When picture_1 is empty and a video is chosen, "
                               "picture 1 is the first frame of the first "
                               "switched-on video.",
                }),
                "video_fps": ("INT", {
                    "default": TARGET_FPS, "min": 1, "max": 120,
                    "tooltip": "Reference videos are resampled to this. H3 "
                               "expects 24.",
                }),
                "video_seconds": ("INT", {
                    "default": MAX_VIDEO_SECONDS, "min": 1, "max": 60,
                    "tooltip": "Longer reference clips are trimmed to this.",
                }),
                "size_from": (SIZE_FROM, {
                    "default": SIZE_FROM_RATIO,
                    "tooltip": "'aspect ratio' uses the two settings below. "
                               "'picture 1's shape' keeps the megapixels and "
                               "takes the shape of picture 1. 'picture 1's size' "
                               "is picture 1's own size. Both picture choices "
                               "fall back to the aspect ratio without a picture.",
                }),
                "aspect_ratio": (RATIO_LABELS, {"default": "16:9"}),
                "megapixels": ("FLOAT", {
                    "default": 1.0, "min": 0.01, "max": 64.0, "step": 0.01,
                    "tooltip": "Target area, where 1.0 MP = 1024x1024.",
                }),
                "divisible_by": ([8, 16, 32, 64], {
                    "default": 32,
                    "tooltip": "Both edges are rounded to a multiple of this. "
                               "MiniMax H3 wants 32.",
                }),
                "latent_format": (list(LATENT_FORMATS), {"default": DEFAULT_FORMAT}),
                "length_from": (LENGTH_FROM, {
                    "default": LENGTH_AS_SET,
                    "tooltip": "'first video's length' makes the video as long "
                               "as the first switched-on reference video (at 24 fps, on H3's "
                               "frame grid). Without a video, 'length' is used.",
                }),
                "length": ("INT", {
                    "default": 124, "min": 1, "max": 16384,
                    "tooltip": "Frames. For H3: 24 per second, on a grid of "
                               "17 from 5 — 124 is about five seconds.",
                }),
                "frame_rate": ("FLOAT", {
                    "default": 24.0, "min": 0.1, "max": 240.0, "step": 0.1,
                    "tooltip": "Only used to turn frames into 'seconds'.",
                }),
                "system": ("STRING", {
                    "default": DEFAULT_SYSTEM,
                    "multiline": True,
                    "tooltip": "What the LLM is told to do with your idea and "
                               "the references.",
                }),
                "base_url": ("STRING", {
                    "default": "http://127.0.0.1:8080",
                    "tooltip": "Where llama-server listens. Ignored when a "
                               "'server' is connected.",
                }),
                "model": ("STRING", {
                    "default": "auto",
                    "tooltip": "The model to ask for. 'auto' takes the first "
                               "one the server reports.",
                }),
                "thinking": thinking_input(),
                "max_tokens": ("INT", {"default": 1024, "min": 0, "max": 1 << 20}),
                "temperature": ("FLOAT", {
                    "default": 0.7, "min": 0.0, "max": 5.0, "step": 0.01,
                }),
                "top_p": ("FLOAT", {"default": 0.95, "min": 0.0, "max": 1.0, "step": 0.01}),
                "llm_seed": ("INT", {
                    "default": 0, "min": -1, "max": 0xFFFFFFFF,
                    "tooltip": "The LLM's seed. The prompt it wrote is kept "
                               "until the idea, the references or a setting "
                               "changes; change this for a new one, or set -1 "
                               "for a new prompt on every run.",
                }),
                "video_mode": (["auto", "frames", "native"], {
                    "default": "auto",
                    "tooltip": "How reference clips reach the LLM: as some of "
                               "their frames, or as the clip itself.",
                }),
                "video_frames": ("INT", {
                    "default": 8, "min": 1, "max": 64,
                    "tooltip": "Frames of each clip shown to the LLM, in "
                               "'frames' mode.",
                }),
                "image_max_size": ("INT", {
                    "default": 1024, "min": 0, "max": 4096, "step": 64,
                    "tooltip": "Longest edge of what the LLM is shown.",
                }),
                "timeout": ("INT", {"default": 300, "min": 1, "max": 3600}),
                "auth": (AUTH_MODES, {"default": "auto"}),
                "api_key": ("STRING", {
                    "default": "",
                    "tooltip": "Bearer token. Accepts 'env:NAME'.",
                }),
                "username": ("STRING", {"default": ""}),
                "password": ("STRING", {"default": ""}),
                # Appended after everything above: ComfyUI saves widget values
                # by position, so anything inserted earlier would shift the
                # values of a workflow saved before these existed.
                "segments": ("INT", {
                    "default": 1, "min": 1, "max": MAX_SEGMENTS,
                    "tooltip": "How many segments the video is made of, for a "
                               "long-sequence workflow. With the LLM on it writes "
                               "one prompt per segment; the 'segments' output "
                               "tells the workflow how many.",
                }),
                **{f"prompt_{index}": ("STRING", {
                    "default": "",
                    "multiline": True,
                    "dynamicPrompts": True,
                    "tooltip": f"Segment {index}. With the LLM on: what should "
                               "happen in it, if you want to say (blank leaves it "
                               "to the LLM). Off: its prompt as written; blank "
                               "lets the workflow reuse segment 1's.",
                }) for index in range(2, MAX_SEGMENTS + 1)},
                # After everything above, for the same reason.
                "duration": ("FLOAT", {
                    "default": 0.0, "min": 0.0, "max": 600.0, "step": 0.5,
                    "tooltip": "How long the whole video should be, in seconds. "
                               "0 leaves it to 'segments' and the workflow's own "
                               "duration. Set, it works out how many segments "
                               "are needed and how long each is ('segments' and "
                               "'segment_seconds' outputs), and the LLM writes a "
                               "prompt for each part of the story.",
                }),
                "max_segment_seconds": ("FLOAT", {
                    "default": 15.0, "min": 1.0, "max": 30.0, "step": 0.5,
                    "tooltip": "The longest a segment may be when 'duration' "
                               "decides. H3 is made for 2 to 15 seconds.",
                }),
            },
            "optional": {
                "server": ("LLAMA_SERVER", {
                    "tooltip": "Optional: a 'Connect to llama-server' node. "
                               "Replaces base_url and the credentials.",
                }),
            },
        }

    # The segment outputs last, so links saved to the ones before keep their place.
    RETURN_TYPES = ("STRING", "STRING", REFERENCES_TYPE, "IMAGE",
                    "LATENT", "INT", "INT", "INT", "FLOAT",
                    "STRING", "STRING", "STRING", "INT", "FLOAT")
    RETURN_NAMES = ("prompt", "thinking", "references", "starting_image",
                    "latent", "width", "height", "length", "seconds",
                    "prompt_2", "prompt_3", "prompt_4", "segments",
                    "segment_seconds")
    FUNCTION = "direct"
    CATEGORY = CATEGORY_DIRECTOR
    DESCRIPTION = (
        "References, the prompt and the size of a video in one node: pick "
        "pictures, clips and sounds from folders, let an LLM write the prompt "
        "from your idea and them, and get the latent, width, height and length."
    )

    @classmethod
    def IS_CHANGED(cls, use_llm: bool = True, llm_seed: int = 0, **kwargs) -> Any:
        if use_llm and llm_seed is not None and int(llm_seed) < 0:
            return float("nan")
        return MiniMaxH3ReferencePicker.IS_CHANGED(**_slot_values(kwargs))

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs) -> Any:
        # Only the slots: `video_mode` starts like a slot and is not a path.
        return MiniMaxH3ReferencePicker.VALIDATE_INPUTS(**_slot_values(kwargs))

    def direct(self, prompt: str = "", use_llm: bool = True, **kwargs):
        picked = MiniMaxH3ReferencePicker().pick(
            video_fps=kwargs.get("video_fps", TARGET_FPS),
            video_seconds=kwargs.get("video_seconds", MAX_VIDEO_SECONDS),
            **_slot_values(kwargs),
        )
        pictures = picked[:MAX_PICTURES]
        videos = picked[MAX_PICTURES:MAX_PICTURES + MAX_VIDEOS]
        references = picked[-1]
        starting = pictures[0]

        plan = plan_from(kwargs)
        if plan is not None:
            # The duration decides the count; the 'segments' setting stands aside.
            kwargs = {**kwargs, "segments": plan.count}
        count = segment_count(kwargs)
        if use_llm:
            texts, thought = self._ask(prompt, references, kwargs, plan)
        else:
            texts = [prompt] + [str(kwargs.get(f"prompt_{index}", "") or "")
                                for index in range(2, count + 1)]
            thought = ""
        # Segments past the count hand out nothing; the workflow ignores them.
        texts = (list(texts) + [""] * MAX_SEGMENTS)[:MAX_SEGMENTS]

        latent, width, height = self._latent(starting, kwargs)
        if plan is not None:
            length, seconds, each = plan.total, plan.seconds, plan.segment_seconds
        else:
            length = self._length(videos, kwargs)
            seconds = length / max(0.1, float(kwargs.get("frame_rate", 24.0)))
            each = seconds
        return (texts[0], thought, references, starting, latent, width, height,
                length, seconds, texts[1], texts[2], texts[3], count, each)

    # ------------------------------------------------------------------

    @staticmethod
    def _ask(prompt: str, references: List[Dict[str, Any]],
             kwargs: Dict[str, Any],
             plan: Optional[TakePlan] = None) -> Tuple[List[str], str]:
        """The prompt for each segment the LLM was asked for, and its thinking."""
        from .remote import media_chat, output_grammar

        if not (prompt or "").strip() and not references:
            raise ValueError(
                "The LLM has nothing to work from: write an idea in 'prompt', "
                "choose a reference, or switch the LLM off."
            )
        settings = {name: kwargs.get(name) for name in LLM_INPUTS
                    if name not in ("api_key", "username", "password")}
        settings["prompt"] = prompt
        count = segment_count(kwargs)
        notes = {index: str(kwargs.get(f"prompt_{index}", "") or "").strip()
                 for index in range(2, count + 1)}
        if count > 1:
            settings["segments"] = count
            settings["notes"] = notes
        if plan is not None:
            settings["take"] = [plan.count, plan.window, plan.total]
        server = kwargs.get("server")
        if server is not None:
            settings["server"] = getattr(server, "base_url", repr(server))
        seed = int(kwargs.get("llm_seed", 0) or 0)
        key = answer_key(settings, references)
        if seed >= 0:
            found = remembered(key)
            if found is not None:
                print("[comfyllama] Media Director: the prompt is unchanged, "
                      "reusing the LLM's answer")
                return found

        model = str(kwargs.get("model", "auto") or "auto")
        connection = server or LlamaServer(
            str(kwargs.get("base_url", "http://127.0.0.1:8080")),
            api_key=str(kwargs.get("api_key", "") or ""),
            username=str(kwargs.get("username", "") or ""),
            password=str(kwargs.get("password", "") or ""),
            auth=str(kwargs.get("auth", "auto") or "auto"),
            timeout=int(kwargs.get("timeout", 300) or 300),
            model=model,
        )
        system = str(kwargs.get("system", DEFAULT_SYSTEM) or "")
        question = prompt
        grammar = None
        if count > 1:
            system = (system + "\n\n" + SEGMENT_RULES).strip()
            question = segment_question(prompt, count, notes, plan)
            grammar = output_grammar("json_schema", json.dumps(segment_schema(count)))
        elif plan is not None:
            question = (f"{prompt.strip()}\n\nThe shot lasts about "
                        f"{plan.seconds:.0f} seconds.").strip()
        text, thought, _ = media_chat(
            connection, system, question, None,
            references=references or None,
            video_mode=str(kwargs.get("video_mode", "auto")),
            video_frames=int(kwargs.get("video_frames", 8)),
            max_size=int(kwargs.get("image_max_size", 1024)),
            thinking=kwargs.get("thinking", "auto"),
            max_tokens=int(kwargs.get("max_tokens", 1024)),
            temperature=float(kwargs.get("temperature", 0.7)),
            top_p=float(kwargs.get("top_p", 0.95)),
            seed=seed,
            grammar=grammar,
            model=model if server is not None else "",
        )
        texts = read_segments(text, count) if count > 1 else [(text or "").strip()]
        if not texts[0]:
            raise ValueError("The LLM answered with an empty prompt. Try again, "
                             "or raise max_tokens if it spent them thinking.")
        if seed >= 0:
            remember(key, (texts, thought or ""))
        return texts, thought or ""

    @staticmethod
    def _latent(starting, kwargs: Dict[str, Any]):
        import torch

        spec = LATENT_FORMATS.get(kwargs.get("latent_format", DEFAULT_FORMAT),
                                  LATENT_FORMATS[DEFAULT_FORMAT])
        mode = _SIZE_MODES.get(kwargs.get("size_from", SIZE_FROM_RATIO), FROM_IMAGE_OFF)
        if starting is None:
            # No picture to take a size from: the ratio is the honest fallback.
            mode = FROM_IMAGE_OFF
        width, height = plan_dimensions(
            kwargs.get("aspect_ratio", "16:9"), float(kwargs.get("megapixels", 1.0)),
            int(kwargs.get("divisible_by", 32)), spec.minimum_multiple, mode,
            image_size(starting) if starting is not None else None,
        )
        device = None
        try:
            import comfy.model_management as model_management

            device = model_management.intermediate_device()
        except Exception:
            device = None
        samples = torch.zeros(
            [1, spec.channels, height // spec.downscale, width // spec.downscale],
            device=device,
        )
        return {"samples": samples}, width, height

    @staticmethod
    def _length(videos, kwargs: Dict[str, Any]) -> int:
        length = max(1, int(kwargs.get("length", 124)))
        if kwargs.get("length_from", LENGTH_AS_SET) != LENGTH_FROM_VIDEO:
            return length
        clip = next((video for video in videos if video is not None), None)
        if clip is None:
            return length
        rate = float(getattr(clip, "comfyllama_fps", None) or kwargs.get("video_fps", TARGET_FPS))
        seconds = int(clip.shape[0]) / rate if rate > 0 else 0.0
        return h3_length(max(seconds, 0.0)) if not math.isnan(seconds) else length


#: Settings the one-output-per-media version leaves out: segments and the empty latent.
_NOT_IN_SPLIT = {"segments", "prompt_2", "prompt_3", "prompt_4", "max_segment_seconds",
                 "latent_format", "length", "frame_rate"}


class MediaDirectorSplit(MediaDirector):
    """The Media Director with every media item on its own output.

    Put the pictures, clips and sounds in, and the LLM is shown them and writes
    the prompt from your idea. Out come the prompt, the width, the height and
    the length, and then each media item separately — picture_1 to picture_9,
    video_1 to video_3 with each clip's soundtrack, audio_1 to audio_3 — to wire
    into the stock MiniMax H3 node or anything else that takes them.

    An empty or switched-off slot hands out nothing, which the stock H3 node
    skips, so a slot can be emptied without unwiring it.
    """

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        base = MediaDirector.INPUT_TYPES()
        required: Dict[str, Any] = {}
        for name, spec in base["required"].items():
            if name in _NOT_IN_SPLIT:
                continue
            if name == "duration":
                spec = ("FLOAT", {**spec[1], "default": 5.0, "min": 0.25, "max": 60.0,
                                  "tooltip": "How long the video is, in seconds: the 'length' "
                                             "output, in frames on H3's grid. 'first video's "
                                             "length' in length_from takes the first reference "
                                             "video's length instead."})
            required[name] = spec
        return {"required": required, "optional": base.get("optional", {})}

    RETURN_TYPES = (
        "STRING", "INT", "INT", "INT",
        *(["IMAGE"] * MAX_PICTURES),
        *(["IMAGE"] * MAX_VIDEOS),
        *(["AUDIO"] * MAX_VIDEOS),
        *(["AUDIO"] * MAX_AUDIOS),
        "STRING",
    )
    RETURN_NAMES = (
        "prompt", "width", "height", "length",
        *[f"picture_{i}" for i in range(1, MAX_PICTURES + 1)],
        *[f"video_{i}" for i in range(1, MAX_VIDEOS + 1)],
        *[f"video_{i}_audio" for i in range(1, MAX_VIDEOS + 1)],
        *[f"audio_{i}" for i in range(1, MAX_AUDIOS + 1)],
        "thinking",
    )
    FUNCTION = "direct_split"
    DESCRIPTION = (
        "Put in pictures, clips and sounds; the LLM sees them and writes the prompt. "
        "Out come the prompt, width, height, length and every media item on its own "
        "output, for the stock MiniMax H3 node or anything else."
    )

    def direct_split(self, prompt: str = "", use_llm: bool = True, **kwargs):
        picked = MiniMaxH3ReferencePicker().pick(
            video_fps=kwargs.get("video_fps", TARGET_FPS),
            video_seconds=kwargs.get("video_seconds", MAX_VIDEO_SECONDS),
            **_slot_values(kwargs),
        )
        media = picked[:-1]  # every slot, in the picker's order
        pictures = picked[:MAX_PICTURES]
        videos = picked[MAX_PICTURES:MAX_PICTURES + MAX_VIDEOS]
        references = picked[-1]

        frames = h3_frames(max(0.25, float(kwargs.get("duration", 5.0) or 5.0)) * H3_FPS)
        if kwargs.get("length_from", LENGTH_AS_SET) == LENGTH_FROM_VIDEO:
            frames = self._length(videos, {**kwargs, "length": frames})

        if use_llm:
            texts, thought = self._ask(prompt, references, {**kwargs, "segments": 1},
                                       TakePlan(1, frames, frames))
            text = texts[0]
        else:
            text, thought = prompt, ""

        _, width, height = self._latent(pictures[0], kwargs)
        return (text, width, height, frames, *media, thought)


__all__ = ["MediaDirector", "MediaDirectorSplit", "LLM_INPUTS", "SIZE_FROM", "LENGTH_FROM",
           "MAX_SEGMENTS", "plan_take", "take_frames", "h3_frames"]
