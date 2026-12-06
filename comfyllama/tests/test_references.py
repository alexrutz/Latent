"""The reference bundle: H3's labels, and how a chat node sends it."""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from comfyllama.references import bundle, references_to_content  # noqa: E402

try:
    import numpy  # noqa: F401
    import torch

    CAN_ENCODE = True
except ImportError:  # pragma: no cover - the CI image has them
    CAN_ENCODE = False


class TestLabels(unittest.TestCase):
    def test_slots_are_numbered_the_way_h3_numbers_them(self):
        refs = bundle(
            pictures=[None, "p2", "p3"],
            videos=["v1", None],
            soundtracks=["s1", None],
            audios=["a1"],
            names={"picture_2": "folder/woman.png", "video_1": "out/street.mp4"},
        )
        self.assertEqual(
            [(r["kind"], r["label"]) for r in refs],
            [("image", "<Picture 1>"), ("image", "<Picture 2>"),
             ("video", "<Video 1>"), ("audio", "<Audio 2>")],
        )
        # A clip's soundtrack takes its Audio number before the standalone sounds.
        self.assertEqual(refs[2]["audio_label"], "<Audio 1>")
        self.assertEqual(refs[0]["name"], "woman.png")
        self.assertEqual(refs[2]["name"], "street.mp4")

    def test_a_silent_clip_has_no_soundtrack_label(self):
        refs = bundle([], ["v1"], [None], [])
        self.assertNotIn("audio_label", refs[0])

    def test_nothing_switched_on_is_an_empty_bundle_and_no_content(self):
        self.assertEqual(bundle([None], [None], [None], [None]), [])
        self.assertEqual(references_to_content([]), [])
        self.assertEqual(references_to_content(None), [])


@unittest.skipUnless(CAN_ENCODE, "numpy and torch are required")
class TestContent(unittest.TestCase):
    def test_every_piece_is_sent_under_its_label_clip_frames_and_soundtrack_too(self):
        picture = torch.zeros((1, 8, 8, 3))
        clip = torch.zeros((30, 8, 8, 3))
        sound = {"waveform": torch.zeros((1, 1, 1600)), "sample_rate": 16000}
        refs = bundle([picture], [clip], [sound], [sound],
                      names={"picture_1": "woman.png", "video_1": "street.mp4"})

        parts = references_to_content(refs, frames=4, max_size=64)
        kinds = [part["type"] for part in parts]
        texts = [part["text"] for part in parts if part["type"] == "text"]

        self.assertEqual(kinds.count("image_url"), 1 + 4)
        self.assertEqual(kinds.count("input_audio"), 2)
        self.assertTrue(texts[0].startswith("Reference material"))
        self.assertIn("<Picture 1> (woman.png):", texts)
        self.assertTrue(any(t.startswith("<Video 1> (street.mp4), a clip") for t in texts))
        self.assertIn("<Audio 1>: the soundtrack of <Video 1>:", texts)
        self.assertIn("<Audio 2>, a sound:", texts)

    def test_a_chat_node_sends_the_bundle_before_the_prompt(self):
        from comfyllama.nodes.generation import user_content

        refs = bundle([torch.zeros((1, 8, 8, 3))], [], [], [])
        parts = user_content("Write the prompt.", None, references=refs, max_size=64)
        self.assertEqual(parts[-1], {"type": "text", "text": "Write the prompt."})
        self.assertEqual(parts[1], {"type": "text", "text": "<Picture 1>:"})

    def test_the_switch_and_the_socket_are_on_every_chat_node(self):
        from comfyllama.nodes.common import active_media
        from comfyllama.nodes.remote import LlamaServerChat, LlamaServerLLM
        from comfyllama.nodes.presets import LlamaServerPresetChat

        for node in (LlamaServerLLM, LlamaServerChat, LlamaServerPresetChat):
            optional = node.INPUT_TYPES()["optional"]
            self.assertEqual(optional["references"][0], "LLAMA_REFERENCES")
            self.assertIn("use_references", optional)
        self.assertIsNone(active_media({"references": ["x"], "use_references": False})["references"])
        self.assertEqual(active_media({"references": ["x"]})["references"], ["x"])


if __name__ == "__main__":
    unittest.main()
