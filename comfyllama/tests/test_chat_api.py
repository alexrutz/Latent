"""What Latent's chat is told: what is in a reference, and how a text is asked for."""

from __future__ import annotations

import base64
import io
import os
import unittest
import wave

from test_browse import CAN_DECODE, BrowseTestCase, write_clip

from comfyllama.browse import BrowseError
from comfyllama.chat_api import SOUND_RATE, look, writer
from comfyllama.nodes.segments import DEFAULT_SYSTEM, SHARED, divider


def picture_of(data_url: str):
    from PIL import Image

    return Image.open(io.BytesIO(base64.b64decode(data_url.split(",", 1)[1])))


def write_sound(path: str, seconds: float) -> None:
    with wave.open(path, "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(44100)
        out.writeframes(b"\x10\x00\x10\x00" * int(seconds * 44100))


@unittest.skipUnless(CAN_DECODE, "needs PyAV")
class TestLooking(BrowseTestCase):
    def reference(self, name: str) -> str:
        return f"{self.key}/{name}"

    def path(self, name: str) -> str:
        return os.path.join(self.root, name)

    def test_a_picture_comes_small(self):
        from PIL import Image

        Image.new("RGB", (1200, 600), "red").save(self.path("a.png"))
        seen = look(self.reference("a.png"), size=300)
        self.assertEqual((seen["kind"], seen["hasSound"]), ("image", False))
        self.assertEqual([picture_of(one).size for one in seen["pictures"]], [(300, 150)])

    def test_a_clip_is_frames_from_its_start_to_its_end(self):
        # Every frame a little lighter than the one before.
        write_clip(self.path("c.mp4"), 4, 24)
        seen = look(self.reference("c.mp4"), frames=5)
        self.assertAlmostEqual(seen["seconds"], 4, delta=0.2)
        greys = [picture_of(one).resize((1, 1)).getpixel((0, 0))[0] for one in seen["pictures"]]
        self.assertEqual(len(greys), 5)
        self.assertLess(greys[0], 6)
        self.assertGreater(greys[-1], 85)
        self.assertEqual(greys, sorted(greys))

    def test_only_the_part_h3_takes_is_shown(self):
        write_clip(self.path("long.mp4"), 20, 10)
        last = picture_of(look(self.reference("long.mp4"), frames=3)["pictures"][-1])
        # Frame 149 of 200, not 199.
        self.assertAlmostEqual(last.resize((1, 1)).getpixel((0, 0))[0], 149, delta=8)

    def test_fewer_frames_than_asked_are_not_repeated(self):
        write_clip(self.path("few.mp4"), 0.3, 10)
        self.assertEqual(len(look(self.reference("few.mp4"), frames=8)["pictures"]), 3)

    def test_a_sound_is_named_and_sent_only_when_asked_for(self):
        write_sound(self.path("s.wav"), 20)
        seen = look(self.reference("s.wav"))
        self.assertEqual((seen["kind"], seen["hasSound"], seen["pictures"]), ("audio", True, []))
        self.assertNotIn("sound", seen)
        with wave.open(io.BytesIO(base64.b64decode(
                look(self.reference("s.wav"), sound=True)["sound"]))) as heard:
            self.assertEqual((heard.getnchannels(), heard.getframerate()), (1, SOUND_RATE))
            self.assertAlmostEqual(heard.getnframes() / SOUND_RATE, 15, delta=0.1)

    def test_files_outside_the_folders_stay_out(self):
        for reference in ("output/../secret.png", "nowhere/a.png", ""):
            with self.subTest(reference), self.assertRaises(BrowseError):
                look(reference)


class TestTheBrief(unittest.TestCase):
    def test_one_segment_is_the_nodes_own_instructions(self):
        told = writer({"duration": 10, "segments": 1})
        self.assertEqual(told["system"], DEFAULT_SYSTEM.strip())
        self.assertIn("The video is", told["facts"])
        self.assertIn("There are no references.", told["facts"])

    def test_several_segments_and_the_workflows_own_words(self):
        told = writer({"duration": 25, "segments": 2, "system": "Mine.", "overlap": 39,
                       "references": [{"label": "<Picture 1>"},
                                      {"label": "<Video 1>", "soundLabel": "<Audio 1>"}]})
        self.assertTrue(told["system"].startswith("Mine.\n\n"))
        self.assertIn(divider(2), told["system"])
        # What ties a person to a picture is a part of its own, if there is a picture.
        self.assertIn("\nsubject_definitions: a line for everything", told["system"])
        self.assertNotIn("\nsubject_definitions: a line for everything",
                         writer({"segments": 2})["system"])
        self.assertIn("<Picture 1>, <Video 1>, <Audio 1> (the sound of <Video 1>)", told["facts"])
        self.assertEqual(told["segments"], 2)

    def test_what_a_text_lacks(self):
        whole = f"{SHARED}\npeople: A woman.\n{divider(1)}\nOne.\n{divider(2)}\nTwo."
        told = writer({"segments": 2, "text": whole})
        self.assertEqual(told["missing"], [])
        self.assertEqual(len(told["prompts"]), 2)
        self.assertTrue(told["prompts"][1].startswith(
            "integrated_multimodal_description: [Shot 1] The shot is already running."))
        self.assertEqual(writer({"segments": 3, "text": whole})["prompts"], [])
        self.assertEqual(writer({"segments": 3, "text": whole})["missing"], ["segment 3"])
        self.assertEqual(writer({"segments": 2, "text": whole.split("\n", 2)[2]})["missing"],
                         ["the shared part"])


if __name__ == "__main__":
    unittest.main()
