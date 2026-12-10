"""Scale Video: a smaller copy of a clip, made without holding it in memory.

See `comfyllama.videoscale` for why this is not Get Video Components → Image
Scale → Create Video: that holds every frame as a float32 picture, and a long
clip does not fit. This one hands back a video file, so Concatenate Video can
join several of them by copying, without encoding them again.

It follows a Trim Video in front of it: only the trimmed stretch is read and
written. A crop it does not follow, and says so.
"""

from __future__ import annotations

import hashlib
import os
from typing import Any, Dict, Tuple

from ..videoscale import DEFAULT_CRF, MAX_EDGE, ScaleError, scale_clip

CATEGORY_VIDEO = "comfyllama/video"
SCALED_FOLDER = "comfyllama-scaled"


def _source_key(source: Any) -> str:
    """Something that changes when the clip does: path, size and time, or the bytes."""
    if isinstance(source, (str, os.PathLike)):
        path = os.fspath(source)
        try:
            info = os.stat(path)
            return f"{os.path.abspath(path)}|{info.st_size}|{info.st_mtime_ns}"
        except OSError:
            return os.path.abspath(path)
    getbuffer = getattr(source, "getbuffer", None)
    if getbuffer is not None:
        return hashlib.sha1(getbuffer()).hexdigest()
    return str(id(source))


class ScaleVideo:
    """A smaller (or larger) copy of a video, frame by frame."""

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        return {
            "required": {
                "video": ("VIDEO", {"tooltip": "The clip. A Trim Video in front is followed: "
                                               "only that stretch is read."}),
                "width": ("INT", {
                    "default": 0, "min": 0, "max": MAX_EDGE, "step": 2,
                    "tooltip": "Width of the result. 0 follows the height, keeping the shape.",
                }),
                "height": ("INT", {
                    "default": 720, "min": 0, "max": MAX_EDGE, "step": 2,
                    "tooltip": "Height of the result. 0 follows the width, keeping the shape.",
                }),
                "crf": ("INT", {
                    "default": DEFAULT_CRF, "min": 0, "max": 51,
                    "tooltip": "H.264 quality: lower is better and larger. 18 looks like the "
                               "source, 23 is the usual default, 28 is small.",
                }),
            },
        }

    RETURN_TYPES = ("VIDEO",)
    RETURN_NAMES = ("video",)
    FUNCTION = "scale"
    CATEGORY = CATEGORY_VIDEO
    DESCRIPTION = (
        "Scale a video to a new size one frame at a time, so a long clip never has to "
        "fit in memory. Follows a Trim Video in front of it, turns a clip filmed on its "
        "side upright, and keeps the sound. Writes H.264 + AAC."
    )

    def scale(self, video: Any, width: int = 0, height: int = 720,
              crf: int = DEFAULT_CRF) -> Tuple[Any]:
        import folder_paths
        from comfy_api.latest import InputImpl

        crop = getattr(video, "get_active_crop_rect", lambda: None)()
        if crop is not None:
            raise ScaleError("Scale Video cannot follow a Crop Video yet: put the crop after it.")

        get_source = getattr(video, "get_stream_source", None)
        start, duration = getattr(video, "get_active_trim_window", lambda: (0.0, 0.0))()
        folder = os.path.join(folder_paths.get_temp_directory(), SCALED_FOLDER)
        os.makedirs(folder, exist_ok=True)

        if get_source is None:
            # Not a file (frames made in the graph): written out once, then read like one.
            staged = os.path.join(folder, f"staged-{id(video)}.mp4")
            video.save_to(staged)
            source, start, duration = staged, 0.0, 0.0
        else:
            source = get_source()

        key = hashlib.sha1(
            f"{_source_key(source)}|{start:.4f}|{duration:.4f}|{width}|{height}|{crf}".encode()
        ).hexdigest()[:20]
        target = os.path.join(folder, f"{key}.mp4")
        if not os.path.exists(target):
            partial = f"{target}.part"
            try:
                scale_clip(source, partial, width=int(width), height=int(height),
                           start=float(start), duration=float(duration), crf=int(crf))
                os.replace(partial, target)
            finally:
                if os.path.exists(partial):
                    os.remove(partial)
        return (InputImpl.VideoFromFile(target),)
