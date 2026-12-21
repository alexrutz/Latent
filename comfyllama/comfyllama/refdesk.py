"""Working out which reference is which, before any tensor is touched.

MiniMax H3 refers to its references *by ordinal*, inside the prompt:
`<Picture 1>`, `<Video 1>`, `<Audio 2>`. The ordinals are 1-based per type and
they come from the order the references are presented in — not from which slot
they were plugged into. Which means emptying one slot changes the number of
every one after it. So the ordinal is not something to type. It is something
to derive, from which slots hold something.

Two details of the upstream node's ordering are reproduced here exactly, and
both are easy to get wrong by hand:

- a reference video's soundtrack takes an `<Audio j>` ordinal, and it takes it
  *before* the video's own `<Video k>`. So one video-with-sound plus one
  standalone audio makes the soundtrack `<Audio 1>` and the standalone
  `<Audio 2>`, not the other way round;
- the order is all pictures, then the videos, then the standalone audio,
  whatever order the slots are in.

Nothing here imports torch, ComfyUI or anything else heavy: it is a function
from "which slots hold something" to "what each is called".
"""

from __future__ import annotations

from typing import Any, List, NamedTuple, Sequence

# What the model calls each kind, in the prompt.
LABELS = {"image": "Picture", "video": "Video", "audio": "Audio"}


class Slot(NamedTuple):
    """One reference position, whether or not anything is in it."""

    kind: str
    """`image`, `video` or `audio`."""
    index: int
    """1-based position among the slots of that kind, fixed for the slot's life."""
    value: Any
    """The tensor, or None. Anything falsy-but-present is still a value."""
    audio: Any = None
    """A video slot's soundtrack. Ignored for the other kinds."""

    @property
    def live(self) -> bool:
        """Actually holding something. A switched-off slot arrives empty."""
        return self.value is not None


class Placement(NamedTuple):
    """Where one live reference ended up."""

    slot: Slot
    ordinal: int
    """1-based, per kind, as the prompt must refer to it."""

    @property
    def label(self) -> str:
        return f"<{LABELS[self.slot.kind]} {self.ordinal}>"


def _ordinals(slots: Sequence[Slot]) -> List[Placement]:
    """Number the live slots the way the upstream node presents them.

    The audio counter is shared between a video's soundtrack and the standalone
    audio slots, and the soundtrack claims its number first. That is the single
    rule here that nobody would guess, and the reason this is a function rather
    than three `enumerate` calls.
    """
    placements: List[Placement] = []
    pictures = 0
    videos = 0
    audios = 0

    for slot in slots:
        if slot.kind != "image" or not slot.live:
            continue
        pictures += 1
        placements.append(Placement(slot, pictures))

    for slot in slots:
        if slot.kind != "video" or not slot.live:
            continue
        # The soundtrack's label is emitted before the video's own, so it takes
        # the lower number.
        if slot.audio is not None:
            audios += 1
        videos += 1
        placements.append(Placement(slot, videos))

    for slot in slots:
        if slot.kind != "audio" or not slot.live:
            continue
        audios += 1
        placements.append(Placement(slot, audios))

    return placements


def _soundtrack_ordinal(slots: Sequence[Slot], target: Slot) -> int:
    """Which `<Audio j>` a particular video's soundtrack became."""
    audios = 0
    for slot in slots:
        if slot.kind == "video" and slot.live and slot.audio is not None:
            audios += 1
            if slot is target:
                return audios
    return 0
