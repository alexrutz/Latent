"""Reference material as one bundle, for a language model to look at.

The MiniMax H3 reference picker hands its slots out one per output — nine
pictures, three clips, their three soundtracks and three sounds — because the
stock H3 node takes them one per socket. A chat node that is meant to *write
the prompt* for that same H3 node wants all of them at once, and wiring
eighteen outputs into a chat node is the opposite of what the picker is for.

So the picker also hands out a ``references`` bundle: every switched-on slot,
in the order H3 presents them, each carrying the label H3 will know it by —
``<Picture 2>``, ``<Video 1>``, ``<Audio 3>`` — numbered by the same rules as
``refdesk``. A chat node sends each one to the model with its label in front
of it, so the model can write "the woman in <Picture 2> walks through the
street from <Video 1>" and mean exactly what the video model will read.

A clip goes as a handful of its frames *and* its soundtrack, the soundtrack
under its own ``<Audio n>`` label: a reference clip's sound is reference
material too, and H3 numbers it separately.
"""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional, Sequence

from .refdesk import Slot, _ordinals, _soundtrack_ordinal

#: The ComfyUI type name of the bundle.
REFERENCES_TYPE = "LLAMA_REFERENCES"


def bundle(pictures: Sequence[Any], videos: Sequence[Any], soundtracks: Sequence[Any],
           audios: Sequence[Any], names: Optional[Dict[str, str]] = None) -> List[Dict[str, Any]]:
    """The live slots as labelled references, in H3's order.

    ``names`` maps a slot (``picture_1``, ``video_2``…) to the file it came
    from, which goes to the model beside the label — "beach.jpg" says
    something about a picture that "<Picture 3>" does not.
    """
    names = names or {}
    slots: List[Slot] = []
    for index, value in enumerate(pictures, start=1):
        slots.append(Slot("image", index, True, "", value))
    for index, value in enumerate(videos, start=1):
        audio = soundtracks[index - 1] if index - 1 < len(soundtracks) else None
        slots.append(Slot("video", index, True, "", value, audio))
    for index, value in enumerate(audios, start=1):
        slots.append(Slot("audio", index, True, "", value))

    out: List[Dict[str, Any]] = []
    for placement in _ordinals(slots):
        slot = placement.slot
        key = {"image": "picture", "video": "video", "audio": "audio"}[slot.kind]
        entry: Dict[str, Any] = {
            "kind": slot.kind,
            "label": placement.label,
            "name": _display_name(names.get(f"{key}_{slot.index}", "")),
            "value": slot.value,
        }
        if slot.kind == "video" and slot.audio is not None:
            entry["audio"] = slot.audio
            entry["audio_label"] = f"<Audio {_soundtrack_ordinal(slots, slot)}>"
        out.append(entry)
    return out


def _display_name(value: str) -> str:
    """The file a slot came from, or the description the picker gave it."""
    value = (value or "").strip()
    if not value or value.startswith("first frame of "):
        return value
    return os.path.basename(value)


def references_to_content(references: Optional[Sequence[Dict[str, Any]]], *,
                          frames: int = 8, max_size: int = 1024,
                          quality: int = 90) -> List[Dict[str, Any]]:
    """The bundle as chat content parts, each piece introduced by its label."""
    from .images import audio_to_content, images_to_content, video_to_content

    if not references:
        return []

    parts: List[Dict[str, Any]] = [{
        "type": "text",
        "text": "Reference material, each labelled the way the video model will "
                "refer to it. Use these labels when you mention a reference.",
    }]
    for reference in references:
        label = reference.get("label", "")
        name = reference.get("name") or ""
        named = f"{label} ({name})" if name else label
        kind = reference.get("kind")
        value = reference.get("value")
        if value is None:
            continue
        if kind == "image":
            parts.append({"type": "text", "text": f"{named}:"})
            parts.extend(images_to_content(value, max_size=max_size, quality=quality))
        elif kind == "video":
            parts.append({"type": "text",
                          "text": f"{named}, a clip — frames in order, start to end:"})
            parts.extend(video_to_content(value, frames=frames, max_size=max_size,
                                          quality=quality))
            if reference.get("audio") is not None:
                parts.append({"type": "text",
                              "text": f"{reference.get('audio_label', '')}: the "
                                      f"soundtrack of {label}:"})
                parts.extend(audio_to_content(reference["audio"]))
        elif kind == "audio":
            parts.append({"type": "text", "text": f"{named}, a sound:"})
            parts.extend(audio_to_content(value))
    return parts if len(parts) > 1 else []
