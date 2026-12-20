"""Picking the reference material for MiniMax H3, in one node.

The stock `MiniMax H3 Reference to Video` takes up to nine pictures, three
videos with their soundtracks, and three standalone audio clips. Feeding it by
hand means a loader node per reference — fifteen nodes trailing wires across the
canvas before any of the interesting settings are reached.

This is one node that holds all of them. Each slot is a path you pick with the
folder browser, and each slot has an output. Wire the ones you filled into the
stock node's reference sockets and leave the rest alone.

It does not condition anything and it does not replace the stock node. It loads
files and hands them over, which is the whole job.

**Empty slots output nothing at all** — literally `None` — and the stock node
skips those, so a slot can be emptied without unwiring it and without renumbering
anything you have already connected. Which is also the reason the outputs are one
per slot rather than a list: the connection order into an autogrow socket is
fixed by the wire, so a slot that clears itself has to leave a hole the far end
knows to drop.

Decoding is PyAV for video and audio, which is what ComfyUI itself uses for
both — not a second decoder with its own opinions about frame rates and sample
formats.

**No Get Video Components in between.** That node exists to take ComfyUI's
``VIDEO`` object apart into frames, a soundtrack and a frame rate, because the
stock MiniMax H3 node's video sockets are ``IMAGE`` and its audio sockets are
``AUDIO`` — neither of them a ``VIDEO``. This node already hands out exactly
those: ``video_N`` is the frame batch and ``video_N_audio`` is the soundtrack
beside it, both decoded here. So the wire goes straight from a slot to the
socket, and putting a Get Video Components between them would be asking it to
split something that was never joined.

What it does that Get Video Components does not is resample. H3 was trained at
24fps, and the stock node trims frame counts but cannot know that a 60fps clip
is playing at two and a half times speed — so ``video_fps`` is applied on the
way out, which is the one reason a clip does not arrive here frame for frame.
"""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional, Tuple

from ..browse import BrowseError, resolve_reference
from ..references import REFERENCES_TYPE, bundle
from .browser import load_image

CATEGORY_MINIMAX = "comfyllama/minimax"

MAX_PICTURES = 9
MAX_VIDEOS = 3
MAX_AUDIOS = 3

# What the model was trained on. The stock node trims frame counts itself, but
# it cannot know that a 60 fps clip is playing at two and a half times speed.
TARGET_FPS = 24
# H3 takes 2–15s of reference video; longer is trimmed rather than refused,
# because a clip being a little long is not a mistake worth stopping for.
MAX_VIDEO_SECONDS = 15


def _slot(kind: str, index: int, label: str) -> Tuple[str, Dict[str, Any]]:
    return ("STRING", {
        "default": "",
        "tooltip": f"{label} {index}. Set by its Browse… button — reads "
                   "'<folder>/<path/to/file>', where the first part names one of "
                   "the folders this server offers.",
        # Read by the web extension to filter the browser to the right files.
        "comfyllama_browse": kind,
    })


def _switch(kind: str, index: int, label: str) -> Tuple[str, Dict[str, Any]]:
    """The on/off switch in front of one slot.

    Named `use_<slot>`, which is the convention the folder loader's own switch
    already uses. A slot switched off hands out nothing at all — the same as an
    empty one, which the stock node drops — so a reference can be taken out of a
    run without unwiring it or losing the path you found.

    Off is *lazy*: the picture is not loaded and the clip is not decoded, so
    switching one off makes the run shorter and not only the reference list.
    """
    return ("BOOLEAN", {
        "default": True,
        "label_on": "on",
        "label_off": "off",
        "tooltip": f"Send {label.lower()} {index}. Off keeps the path but leaves "
                   "the reference out of the run, and skips loading it.",
    })


def load_video(path: str, fps: int = TARGET_FPS, max_seconds: int = MAX_VIDEO_SECONDS):
    """A clip as an `IMAGE` batch of frames, resampled to `fps`.

    Resampled by picking the nearest source frame for each output frame rather
    than by dropping every Nth: the arithmetic is the same for an integer ratio
    and stays honest for 29.97, which is the frame rate most phone footage
    actually is.
    """
    import av
    import numpy as np
    import torch

    with av.open(path) as container:
        if not container.streams.video:
            raise BrowseError(f"'{os.path.basename(path)}' has no video in it.")
        stream = container.streams.video[0]
        source_fps = float(stream.average_rate or fps)
        if source_fps <= 0:
            source_fps = float(fps)
        # The whole file's length, before the cap — from the container, since
        # decoding stops at the cap and so never sees the end.
        file_seconds = _file_seconds(container, stream)

        # Only as far as the cap, and only the frames that will be kept turned
        # into arrays. Decoding the whole file first — every frame of a ten
        # minute 4K clip, held at once — ran ComfyUI out of memory to keep the
        # first fifteen seconds of it.
        def source_index(i: int) -> int:
            return int(round(i * source_fps / fps))

        needed = {source_index(i) for i in range(int(max_seconds * fps) + 1)}
        stop = int(max_seconds * source_fps) + 1
        kept = {}
        last = None
        count = 0
        for frame in container.decode(stream):
            if count >= stop:
                break
            if count in needed:
                kept[count] = frame.to_ndarray(format="rgb24")
                last = kept[count]
            else:
                last = frame
            count += 1
        # Converted while the file is still open, like every other frame.
        if last is not None and not isinstance(last, np.ndarray):
            last = last.to_ndarray(format="rgb24")

    if count == 0:
        raise BrowseError(f"No frames could be read from '{os.path.basename(path)}'.")

    duration = count / source_fps
    wanted = max(1, int(round(min(duration, max_seconds) * fps)))
    picked = []
    for i in range(wanted):
        index = source_index(i)
        picked.append(kept[index] if index < count - 1 and index in kept else last)

    stacked = np.stack(picked).astype(np.float32) / 255.0
    frames = torch.from_numpy(stacked)
    # What the frames cannot say about themselves: the rate they were resampled
    # to, and how long the file was before the cap. Read by the duration node,
    # so its seconds agree with this node's `video_fps` without being told it.
    frames.comfyllama_fps = float(fps)
    frames.comfyllama_file_seconds = file_seconds if file_seconds is not None else duration
    return frames


def _file_seconds(container, stream) -> Optional[float]:
    """A video file's length in seconds, from its own header, or `None`."""
    if stream.duration is not None and stream.time_base is not None:
        return float(stream.duration * stream.time_base)
    if container.duration is not None:
        # In microseconds, PyAV's AV_TIME_BASE.
        return container.duration / 1_000_000
    return None


def load_audio(path: str):
    """A file as ComfyUI's `AUDIO`: a waveform and its sample rate.

    The same PyAV decode ComfyUI's own `LoadAudio` does, including the channel
    reshape — a planar stream arrives as one flat buffer per frame and has to be
    folded back into channels, or a stereo clip becomes twice as long and mono.
    """
    import av
    import torch

    with av.open(path) as container:
        if not container.streams.audio:
            raise BrowseError(f"'{os.path.basename(path)}' has no sound in it.")
        stream = container.streams.audio[0]
        rate = stream.codec_context.sample_rate
        channels = stream.channels
        buffers = []
        for frame in container.decode(streams=stream.index):
            buffer = torch.from_numpy(frame.to_ndarray())
            if buffer.shape[0] != channels:
                buffer = buffer.view(-1, channels).t()
            buffers.append(buffer)

    if not buffers:
        raise BrowseError(f"No sound could be read from '{os.path.basename(path)}'.")

    waveform = torch.cat(buffers, dim=1)
    if waveform.dtype != torch.float32:
        # Integer PCM, scaled by the width of its own type.
        waveform = waveform.float() / float(1 << (8 * waveform.element_size() - 1))
    return {"waveform": waveform.unsqueeze(0), "sample_rate": rate}


def video_soundtrack(path: str):
    """The sound inside a video file, or `None` when it is silent.

    Offered as its own output because the stock node pairs a soundtrack with its
    video by slot number, and a reference clip that came with sound almost always
    wants that sound alongside it. A silent clip is not an error — most renders
    are silent — so this returns nothing rather than raising.
    """
    try:
        return load_audio(path)
    except BrowseError:
        return None


class MiniMaxH3ReferencePicker:
    """Fifteen reference slots, browsed from folders, ready to wire."""

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        optional: Dict[str, Any] = {}
        for index in range(1, MAX_PICTURES + 1):
            optional[f"picture_{index}"] = _slot("image", index, "Reference picture")
        for index in range(1, MAX_VIDEOS + 1):
            optional[f"video_{index}"] = _slot("video", index, "Reference video")
        for index in range(1, MAX_AUDIOS + 1):
            optional[f"audio_{index}"] = _slot("audio", index, "Reference audio")

        # Appended after every path, never interleaved with them.
        #
        # ComfyUI stores a node's widget values as a positional list, so a
        # widget inserted in the middle shifts every value after it: a workflow
        # saved before these existed would come back with its picture paths in
        # the wrong slots. Adding at the end is the one edit that is safe.
        for index in range(1, MAX_PICTURES + 1):
            optional[f"use_picture_{index}"] = _switch("image", index, "Reference picture")
        for index in range(1, MAX_VIDEOS + 1):
            optional[f"use_video_{index}"] = _switch("video", index, "Reference video")
        for index in range(1, MAX_AUDIOS + 1):
            optional[f"use_audio_{index}"] = _switch("audio", index, "Reference audio")

        # Last of all, for the same reason as the switches above.
        optional["first_frame_as_picture"] = ("BOOLEAN", {
            "default": True,
            "label_on": "video's first frame fills picture 1",
            "label_off": "picture 1 stays empty",
            "tooltip": "When picture_1 is empty and a video is chosen, picture_1 "
                       "hands out the first frame of the first switched-on video — "
                       "the still the clip starts from, as <Picture 1>. A picture "
                       "chosen for picture_1, or picture_1 switched off, always "
                       "wins.",
        })

        return {
            "required": {
                "video_fps": ("INT", {
                    "default": TARGET_FPS, "min": 1, "max": 120,
                    "tooltip": "Reference videos are resampled to this. H3 expects "
                               "24 — leave it alone unless you know otherwise.",
                }),
                "video_seconds": ("INT", {
                    "default": MAX_VIDEO_SECONDS, "min": 1, "max": 60,
                    "tooltip": "Longer clips are trimmed to this many seconds. "
                               "H3 takes 2–15s of reference video.",
                }),
            },
            "optional": optional,
        }

    RETURN_TYPES = (
        *(["IMAGE"] * MAX_PICTURES),
        *(["IMAGE"] * MAX_VIDEOS),
        *(["AUDIO"] * MAX_VIDEOS),
        *(["AUDIO"] * MAX_AUDIOS),
        # Last, so every saved link to the outputs above keeps its index.
        REFERENCES_TYPE,
    )
    RETURN_NAMES = (
        *[f"picture_{i}" for i in range(1, MAX_PICTURES + 1)],
        *[f"video_{i}" for i in range(1, MAX_VIDEOS + 1)],
        *[f"video_{i}_audio" for i in range(1, MAX_VIDEOS + 1)],
        *[f"audio_{i}" for i in range(1, MAX_AUDIOS + 1)],
        "references",
    )
    FUNCTION = "pick"
    CATEGORY = CATEGORY_MINIMAX
    DESCRIPTION = (
        "Pick up to nine reference pictures, three videos and three audio clips "
        "from folders on this machine, and hand each one out on its own output "
        "for wiring into MiniMax H3 Reference to Video — and all of them at once "
        "on 'references', for a chat node writing the prompt."
    )

    @classmethod
    def IS_CHANGED(cls, **kwargs) -> Any:
        """Notice a replaced file without reading any of them.

        Size and modification time per filled slot. A byte-identical rewrite
        with a preserved timestamp is missed, and in that case the cached result
        is right anyway.
        """
        marks: List[str] = []
        for name, value in sorted(kwargs.items()):
            # A flipped switch changes the output without touching a path, so
            # it has to be part of the mark or the cached result would stand.
            if isinstance(value, bool):
                marks.append(f"{name}={value}")
                continue
            if not isinstance(value, str) or not value.strip():
                continue
            try:
                stat = os.stat(resolve_reference(value))
                marks.append(f"{name}={stat.st_size}:{stat.st_mtime_ns}")
            except (BrowseError, OSError):
                marks.append(f"{name}={value}")
        return "|".join(marks)

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs) -> Any:
        """Refuse a bad path before the queue rather than after the decode."""
        for name, value in sorted(kwargs.items()):
            if not isinstance(value, str) or not value.strip():
                continue
            if not name.startswith(("picture_", "video_", "audio_")):
                continue
            # A stale path in a slot that is switched off is not going to be
            # read, so it is not a reason to refuse the whole queue.
            if not kwargs.get(f"use_{name}", True):
                continue
            try:
                resolve_reference(value)
            except BrowseError as error:
                return f"{name}: {error}"
        return True

    def pick(self, video_fps: int = TARGET_FPS, video_seconds: int = MAX_VIDEO_SECONDS, **kwargs):
        def path_of(name: str) -> Optional[str]:
            # Absent means on: a workflow saved before the switches existed has
            # no value for them, and it used every slot it had a path for.
            if not kwargs.get(f"use_{name}", True):
                return None
            value = kwargs.get(name)
            if not isinstance(value, str) or not value.strip():
                return None
            return resolve_reference(value)

        pictures: List[Any] = []
        for index in range(1, MAX_PICTURES + 1):
            path = path_of(f"picture_{index}")
            # An empty slot hands out nothing, and the stock node drops it.
            pictures.append(load_image(path)[0] if path else None)

        videos: List[Any] = []
        soundtracks: List[Any] = []
        for index in range(1, MAX_VIDEOS + 1):
            path = path_of(f"video_{index}")
            videos.append(load_video(path, video_fps, video_seconds) if path else None)
            soundtracks.append(video_soundtrack(path) if path else None)

        audios: List[Any] = []
        for index in range(1, MAX_AUDIOS + 1):
            path = path_of(f"audio_{index}")
            audios.append(load_audio(path) if path else None)

        # An empty first picture takes the first video's opening frame: the
        # still the clip starts from is the picture it most needs beside it.
        # Only when the slot is empty and switched on — a picture somebody
        # chose, or a slot they turned off, is a decision this does not undo.
        names = {name: str(kwargs.get(name) or "") for name in kwargs
                 if name.startswith(("picture_", "video_", "audio_"))}
        if (kwargs.get("first_frame_as_picture", True)
                and kwargs.get("use_picture_1", True)
                and pictures and pictures[0] is None):
            for index, clip in enumerate(videos, start=1):
                if clip is not None and int(clip.shape[0]) > 0:
                    pictures[0] = clip[:1]
                    source = os.path.basename(names.get(f"video_{index}", ""))
                    names["picture_1"] = f"first frame of {source}" if source else ""
                    break

        filled = sum(1 for entry in pictures + videos + audios if entry is not None)
        print(f"[comfyllama] MiniMax H3 reference picker: {filled} slot(s) filled")

        # Everything above in one bundle, for a chat node writing the prompt.
        references = bundle(pictures, videos, soundtracks, audios, names, fps=video_fps)

        return (*pictures, *videos, *soundtracks, *audios, references)


class MiniMaxH3ReferencePickerCompact(MiniMaxH3ReferencePicker):
    """The picker with two outputs instead of nineteen.

    The same slots, switches and browsing, but only the bundle and the starting
    picture come out. The Slots node takes the bundle on its ``references``
    input and puts each reference back in its own slot, so per-slot outputs are
    only needed for the stock node's autogrow sockets.

    A separate node rather than a setting on the picker: ComfyUI sends each
    wire as the position of its output, so outputs cannot be hidden or dropped
    from a node without moving every saved wire after them.
    """

    RETURN_TYPES = (REFERENCES_TYPE, "IMAGE")
    RETURN_NAMES = ("references", "starting_image")
    FUNCTION = "pick_compact"
    DESCRIPTION = (
        "Pick up to nine reference pictures, three videos and three audio clips "
        "from folders, and hand them all out on one 'references' wire for the "
        "Slots node or a chat node, plus picture 1 as 'starting_image'."
    )

    def pick_compact(self, **kwargs):
        picked = self.pick(**kwargs)
        # Picture 1, or the first video's opening frame when picture 1 is empty.
        return (picked[-1], picked[0])


#: The native MiniMax H3 nodes' frame rate, and the grid their length snaps to.
H3_FPS = 24


def h3_length(seconds: float) -> int:
    """Seconds as the native H3 nodes' `length`: frames at 24 fps on the 17k+5 grid.

    Snapped up, as upstream's `align_frame_count` does, so the value wired in is
    the value that runs rather than one quietly rounded on the way.
    """
    frames = max(5, int(round(seconds * H3_FPS)))
    return frames + (5 - frames) % 17


class MiniMaxH3VideoDuration:
    """How long a reference clip from the picker is.

    For the stock node's `duration`, so the video it makes is as long as the
    reference it follows — and for anything else that wants to know. The picker
    hands a clip on as frames resampled to its `video_fps`, and records that rate
    on them, so the length here agrees with the picker without the rate being
    set twice. Frames from anywhere else are counted at `fps`.

    `duration` is whole seconds, rounded and kept within `min_duration` and
    `max_duration` — 4 to 15 by default, which is what the MiniMax H3 API node
    accepts (H3 Max takes 5 to 15). `length` is the same span as a frame count
    for the native node and comfyllama's Slots node: 24 fps, snapped up to the
    17k+5 grid the model runs on, as upstream snaps it — so 15 seconds is 362,
    the top of its trained range. `seconds` is exact. `original_seconds` is the
    file before the picker trimmed it to `video_seconds`. An empty slot gives no
    clip at all, and then `duration` is `min_duration`, `length` matches it, and
    the rest are 0.
    """

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        return {
            "required": {
                "video": ("IMAGE", {
                    "tooltip": "A video output of the MiniMax H3 Reference Picker "
                               "(video_1 to video_3), or any batch of frames.",
                }),
                "fps": ("FLOAT", {
                    "default": float(TARGET_FPS), "min": 1.0, "max": 240.0, "step": 0.001,
                    "tooltip": "Frames per second, for frames that did not come from "
                               "the picker. The picker's own clips carry their rate "
                               "and ignore this.",
                }),
                "min_duration": ("INT", {
                    "default": 4, "min": 0, "max": 600,
                    "tooltip": "The shortest whole-seconds duration to give out. "
                               "MiniMax H3 takes 4, H3 Max 5.",
                }),
                "max_duration": ("INT", {
                    "default": 15, "min": 1, "max": 600,
                    "tooltip": "The longest whole-seconds duration to give out. "
                               "MiniMax H3 takes up to 15.",
                }),
            },
        }

    RETURN_TYPES = ("INT", "INT", "FLOAT", "INT", "FLOAT")
    RETURN_NAMES = ("duration", "length", "seconds", "frames", "original_seconds")
    FUNCTION = "measure"
    CATEGORY = CATEGORY_MINIMAX
    DESCRIPTION = (
        "How long a reference clip from the MiniMax H3 Reference Picker is: whole "
        "seconds for the API node's duration, a frame count for the native and "
        "Slots nodes' length, exact seconds, frames, and the file's length "
        "before it was trimmed."
    )

    def measure(self, video=None, fps: float = TARGET_FPS, min_duration: int = 4,
                max_duration: int = 15):
        low, high = sorted((int(min_duration), int(max_duration)))
        if video is None:
            return (low, h3_length(low), 0.0, 0, 0.0)
        rate = float(getattr(video, "comfyllama_fps", None) or fps)
        frames = int(video.shape[0])
        seconds = frames / rate if rate > 0 else 0.0
        original = float(getattr(video, "comfyllama_file_seconds", None) or seconds)
        # Half a second up, as a person reading the clock would.
        whole = int(seconds + 0.5)
        span = min(float(high), max(float(low), seconds))
        return (
            min(high, max(low, whole)),
            h3_length(span),
            round(seconds, 3),
            frames,
            round(original, 3),
        )


__all__ = ["MiniMaxH3ReferencePicker", "MiniMaxH3ReferencePickerCompact", "MiniMaxH3VideoDuration", "load_video", "load_audio"]


class MiniMaxH3StartingImage:
    """The starting frame, as a node of its own to switch off.

    A video workflow pins its first frame to a picture with MiniMax H3's
    AddGuide nodes, and an rgthree Relay with a Repeater bypasses those guides
    when the node it watches is bypassed. Watching the Reference Picker made
    the starting frame impossible to turn off without throwing every reference
    away with it.

    Put this between the picker's picture output and the starting-frame chain
    (the resize and the AddGuide nodes), and wire the Relay to watch this
    instead. Bypassing it, in ComfyUI or with its switch in Latent, then turns
    off the starting frame alone: the guides pass the conditioning through and
    the references still reach the model.

    While it is on it passes the picture through untouched. With no picture to
    pass (picture 1 empty, and no video's first frame filling it) it stops with
    a message saying so, rather than letting AddGuide fail with "needs an image
    or an audio to anchor" several nodes further on.
    """

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        return {
            "required": {},
            "optional": {
                "image": ("IMAGE", {
                    "tooltip": "The picture the video starts on: usually the "
                               "Reference Picker's picture_1.",
                }),
            },
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("image",)
    FUNCTION = "start"
    CATEGORY = CATEGORY_MINIMAX
    DESCRIPTION = (
        "The starting frame as a node of its own: passes the picture through, and "
        "is the one node to bypass to make a video without a starting frame. "
        "Wire an rgthree Relay to watch it so the starting-frame guides follow."
    )

    def start(self, image=None):
        if image is None:
            raise ValueError(
                "No starting image: choose a picture for picture 1, or let a "
                "video's first frame fill it, or bypass this Starting Image node "
                "to make the video without a starting frame."
            )
        return (image,)

