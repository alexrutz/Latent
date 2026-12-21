"""Which reference became which number.

The ordinals move: empty one slot and every later one of its kind is called
something else. These pin the numbering to the order upstream presents the
references in.
"""

from __future__ import annotations

import unittest

# Importing test_nodes installs the ComfyUI stubs before comfyllama is loaded.
from test_nodes import HAVE_IMAGING  # noqa: F401

from comfyllama.refdesk import Slot, _ordinals, _soundtrack_ordinal


def image(index, value="picture"):
    return Slot("image", index, value)


def video(index, value="frames", audio=None):
    return Slot("video", index, value, audio)


def audio(index, value="sound"):
    return Slot("audio", index, value)


def labels(*slots):
    return [placement.label for placement in _ordinals(slots)]


class TestNumbering(unittest.TestCase):
    def test_pictures_are_numbered_from_one_in_slot_order(self):
        self.assertEqual(labels(image(1), image(2), image(3)),
                         ["<Picture 1>", "<Picture 2>", "<Picture 3>"])

    def test_an_empty_slot_takes_no_number_and_closes_the_gap(self):
        placements = _ordinals([image(1), image(2, None), image(3)])
        # Slot 3 is now <Picture 2>. Nothing about the slot changed; its number did.
        self.assertEqual([(p.slot.index, p.label) for p in placements],
                         [(1, "<Picture 1>"), (3, "<Picture 2>")])

    def test_each_kind_counts_separately(self):
        self.assertEqual(labels(image(1), video(1), audio(1)),
                         ["<Picture 1>", "<Video 1>", "<Audio 1>"])

    def test_a_soundtrack_takes_its_audio_number_before_the_standalone_ones(self):
        """The rule nobody would guess.

        Upstream emits a video's soundtrack label *before* the video itself, and
        the standalone audio slots are numbered after every soundtrack — so the
        standalone clip here is <Audio 2> despite being the only thing in an
        audio slot.
        """
        clip = video(1, audio="track")
        self.assertEqual(labels(clip, audio(1)), ["<Video 1>", "<Audio 2>"])
        self.assertEqual(_soundtrack_ordinal([clip, audio(1)], clip), 1)

    def test_a_video_without_sound_consumes_no_audio_number(self):
        self.assertEqual(labels(video(1), audio(1)), ["<Video 1>", "<Audio 1>"])

    def test_pictures_come_before_videos_whatever_order_the_slots_are_in(self):
        self.assertEqual([p.slot.kind for p in _ordinals([audio(1), video(1), image(1)])],
                         ["image", "video", "audio"])


if __name__ == "__main__":
    unittest.main()
