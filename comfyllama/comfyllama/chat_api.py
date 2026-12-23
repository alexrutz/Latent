"""What Latent's chat needs to work out a video prompt with a language model.

Two things only this machine can answer. What is in a reference: a picture made
small, some frames of a clip, a sound as a small WAV, all as data a chat request
can carry. And how the Prompt Writer asks for its text: the instructions, the
timetable, and whether a text has everything its segments need. Latent sends
the same words the node would, so a text worked out in the chat is one the node
can use as it is (its `finished_text`).
"""

from __future__ import annotations

import asyncio
import base64
import io
import os
from typing import Any, Dict, List, Optional

from .browse import (AUDIO_EXTENSIONS, BrowseError, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS,
                     resolve_reference)

LOOK_ROUTE = "/comfyllama/chat/look"
WRITER_ROUTE = "/comfyllama/chat/writer"

#: H3 takes this much of a clip, and so the chat is shown no more of it.
CLIP_SECONDS = 15.0
#: What speech models listen at, and a tenth the size of what a camera records.
SOUND_RATE = 16000


def look(reference: str, frames: int = 6, size: int = 768,
         sound: bool = False) -> Dict[str, Any]:
    """A picture, clip or sound as a chat can take it.

    `sound` asks for the sound itself; whether there is one is always said, as
    H3 numbers a clip's soundtrack.
    """
    path = resolve_reference(reference)
    extension = os.path.splitext(path)[1].lower()
    frames, size = max(1, min(int(frames), 32)), max(64, min(int(size), 2048))
    if extension in AUDIO_EXTENSIONS:
        kind = "audio"
    elif extension in VIDEO_EXTENSIONS:
        kind = "video"
    elif extension in IMAGE_EXTENSIONS:
        kind = "image"
    else:
        raise BrowseError("That is not a picture, a clip or a sound.")

    out: Dict[str, Any] = {"kind": kind, "seconds": None, "hasSound": False, "pictures": []}
    if kind == "image":
        from PIL import Image, ImageOps

        with Image.open(path) as opened:
            out["pictures"] = [_picture(ImageOps.exif_transpose(opened).convert("RGB"), size)]
        return out

    import av

    with av.open(path) as container:
        out["seconds"] = round(float(container.duration or 0) / 1_000_000, 2) or None
        out["hasSound"] = bool(container.streams.audio)
        if kind == "video":
            if not container.streams.video:
                raise BrowseError(f"'{os.path.basename(path)}' has no video in it.")
            out["pictures"] = [_picture(one, size) for one in _frames(container, frames, size)]
    if kind == "audio" and not out["hasSound"]:
        raise BrowseError(f"'{os.path.basename(path)}' has no sound in it.")
    if sound and out["hasSound"]:
        out["sound"] = base64.b64encode(_wav(path)).decode("ascii")
    return out


def _picture(image, size: int) -> str:
    image.thumbnail((size, size))
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=88)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def _frames(container, count: int, size: int) -> List[Any]:
    """`count` frames spread over the part of the clip H3 takes, small.

    Made small as they are decoded: a few seconds of 4K held whole is gigabytes.
    """
    stream = container.streams.video[0]
    seconds = min(CLIP_SECONDS, float(container.duration or 0) / 1_000_000 or CLIP_SECONDS)
    rate = float(stream.average_rate or 24)
    # The last frame begins one frame before the end.
    last = max(0.0, seconds - 1 / rate)
    wanted = [last * index / max(1, count - 1) for index in range(count)]
    kept: List[Any] = []
    for frame in container.decode(stream):
        at = float(frame.pts * frame.time_base) if frame.pts is not None else 0.0
        if at + 0.5 / rate < wanted[len(kept)]:
            continue
        image = frame.to_image().convert("RGB")
        image.thumbnail((size, size))
        kept.append(image)
        # A clip slower than what is asked of it: one frame, not the same one twice.
        while len(kept) < len(wanted) and wanted[len(kept)] <= at:
            wanted.pop(len(kept))
        if len(kept) >= len(wanted):
            break
    if not kept:
        raise BrowseError("That clip has no frames.")
    return kept


def _wav(path: str) -> bytes:
    """The first seconds of a file's sound as a small mono WAV."""
    import wave

    import av

    buffer = io.BytesIO()
    left = int(CLIP_SECONDS * SOUND_RATE)
    with av.open(path) as container, wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(SOUND_RATE)
        resampler = av.AudioResampler(format="s16", layout="mono", rate=SOUND_RATE)
        for frame in container.decode(container.streams.audio[0]):
            for piece in resampler.resample(frame):
                samples = piece.to_ndarray().reshape(-1)[:left]
                out.writeframes(samples.astype("<i2").tobytes())
                left -= len(samples)
            if left <= 0:
                break
    return buffer.getvalue()


def writer(body: Dict[str, Any]) -> Dict[str, Any]:
    """How the Prompt Writer would ask for this video, and what a text lacks.

    Takes `duration`, `segments`, `overlap`, the workflow's own `system` if it
    has one, `references` as `[{label, soundLabel}]`, and a `text` to check.
    """
    from .nodes.segments import (DEFAULT_OVERLAP, DEFAULT_SYSTEM, brief, plan_timing,
                                 prompts_from)

    overlap = body.get("overlap")
    timing = plan_timing(float(body.get("duration") or 10), int(body.get("segments") or 1),
                         DEFAULT_OVERLAP if overlap is None else int(overlap))
    references = [{"label": str(one.get("label")), "audio_label": one.get("soundLabel")}
                  for one in body.get("references") or [] if one.get("label")]
    system, facts = brief(str(body.get("system") or "").strip() or DEFAULT_SYSTEM,
                          timing, references)
    text: Optional[str] = body.get("text")
    prompts, missing = prompts_from(text, timing) if text else ([], [])
    return {
        "system": system, "facts": facts, "segments": timing.count,
        "seconds": round(timing.seconds, 1), "about": timing.describe(),
        "missing": missing,
        # What the video model is given for each segment, once the text is whole.
        "prompts": [] if missing else prompts,
    }


def register_routes() -> bool:
    """Attach the two routes to ComfyUI's aiohttp app. No-op outside it."""
    try:
        from aiohttp import web
        from server import PromptServer
    except ImportError:
        return False

    routes = getattr(getattr(PromptServer, "instance", None), "routes", None)
    if routes is None:
        return False

    @routes.get(LOOK_ROUTE)
    async def get_look(request):  # pragma: no cover - needs a running server
        query = request.query
        try:
            return web.json_response(await asyncio.to_thread(
                look, query.get("reference") or "", int(query.get("frames") or 6),
                int(query.get("size") or 768), query.get("sound") == "1"))
        except BrowseError as exc:
            return web.json_response({"error": str(exc)}, status=404)
        except Exception as exc:
            # A file nothing here can read is a broken file, not a broken server.
            return web.json_response({"error": f"That file could not be read: {exc}"},
                                     status=415)

    @routes.post(WRITER_ROUTE)
    async def post_writer(request):  # pragma: no cover - needs a running server
        try:
            return web.json_response(writer(await request.json()))
        except (TypeError, ValueError) as exc:
            return web.json_response({"error": str(exc)}, status=400)

    return True
