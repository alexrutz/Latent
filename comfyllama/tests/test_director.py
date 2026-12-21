"""The Media Director: references, the prompt and the size in one node."""

from __future__ import annotations

import math
import os
import shutil
import subprocess
import unittest
from unittest import mock

from test_browse import CAN_DECODE, BrowseTestCase, write_clip


def node_class():
    from comfyllama.nodes.director import MediaDirector

    return MediaDirector


class TestTheShape(unittest.TestCase):
    def test_it_is_registered_with_a_short_row_of_outputs(self):
        from comfyllama.nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS

        self.assertIs(NODE_CLASS_MAPPINGS["MediaDirector"], node_class())
        self.assertIn("Media Director", NODE_DISPLAY_NAME_MAPPINGS["MediaDirector"])
        self.assertEqual(
            node_class().RETURN_NAMES,
            ("prompt", "thinking", "references", "starting_image", "latent",
             "width", "height", "length", "seconds",
             # Added later, so after the rest: saved links keep their places.
             "prompt_2", "prompt_3", "prompt_4", "segments", "segment_seconds"),
        )

    def test_the_segment_settings_come_after_every_older_widget(self):
        """Widget values are saved by position: new ones go on the end."""
        names = list(node_class().INPUT_TYPES()["required"])
        self.assertEqual(names[-6:], ["segments", "prompt_2", "prompt_3", "prompt_4",
                                      "duration", "max_segment_seconds"])
        self.assertEqual(names[names.index("password") + 1], "segments")

    def test_every_slot_browses_and_has_its_switch(self):
        inputs = node_class().INPUT_TYPES()["required"]
        self.assertEqual(inputs["picture_1"][1]["comfyllama_browse"], "image")
        self.assertEqual(inputs["video_3"][1]["comfyllama_browse"], "video")
        self.assertEqual(inputs["audio_3"][1]["comfyllama_browse"], "audio")
        self.assertNotIn("picture_10", inputs)
        for name in ("use_picture_1", "use_video_3", "use_audio_3"):
            self.assertIs(inputs[name][1]["default"], True)

    def test_the_llm_settings_named_for_hiding_all_exist(self):
        from comfyllama.nodes.director import LLM_INPUTS

        inputs = node_class().INPUT_TYPES()["required"]
        for name in LLM_INPUTS:
            self.assertIn(name, inputs)
        # Not `seed`: Latent draws a new image seed every run, and this one
        # deciding the LLM's answer would ask it again every time.
        self.assertNotIn("seed", inputs)

    def test_a_random_llm_seed_always_reruns(self):
        self.assertTrue(math.isnan(node_class().IS_CHANGED(use_llm=True, llm_seed=-1)))
        self.assertFalse(isinstance(node_class().IS_CHANGED(use_llm=False, llm_seed=-1), float))


class TestTheEditor(unittest.TestCase):
    ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

    def test_the_editor_hides_the_same_llm_settings(self):
        import re

        from comfyllama.nodes.director import LLM_INPUTS

        source = open(os.path.join(self.ROOT, "web", "js", "mediaDirector.js"),
                      encoding="utf-8").read()
        listed = re.search(r"LLM_WIDGETS = \[(.*?)\];", source, re.S).group(1)
        self.assertEqual(re.findall(r'"([^"]+)"', listed), LLM_INPUTS)

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_the_llm_settings_hide_while_it_is_off(self):
        script = os.path.join(self.ROOT, "tests", "js", "media_director.mjs")
        completed = subprocess.run(["node", script], capture_output=True, text=True,
                                   timeout=30)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("ok", completed.stdout)

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_the_editor_plans_takes_the_same_way(self):
        """The editor shows as many segment boxes as the node will make."""
        import contextlib, io, json, tempfile
        from comfyllama.nodes.director import plan_take

        rows = []
        with contextlib.redirect_stdout(io.StringIO()):
            for most in (5, 8, 10, 15, 20):
                for half in range(1, 241):
                    plan = plan_take(half / 2, most)
                    rows.append([half / 2, most, plan.count, plan.window, plan.total])
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as table:
            json.dump(rows, table)
        try:
            script = os.path.join(self.ROOT, "tests", "js", "plan_take.mjs")
            completed = subprocess.run(["node", script, table.name], capture_output=True,
                                       text=True, timeout=30)
        finally:
            os.unlink(table.name)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("ok 1200", completed.stdout)

    def test_the_editor_knows_the_node(self):
        web = os.path.join(self.ROOT, "web", "js")
        browser = open(os.path.join(web, "browser.js"), encoding="utf-8").read()
        self.assertIn('"MediaDirector"', browser)

class DirectorTestCase(BrowseTestCase):
    def setUp(self) -> None:
        super().setUp()
        from comfyllama.nodes.director import forget_answers

        forget_answers()

    def direct(self, **kwargs):
        return node_class()().direct(**kwargs)


class TestWithoutTheLLM(DirectorTestCase):
    def test_the_prompt_goes_as_written_and_nothing_is_asked(self):
        with mock.patch("comfyllama.nodes.remote.media_chat") as chat:
            out = self.direct(prompt="a fox", use_llm=False)
        chat.assert_not_called()
        self.assertEqual(out[0], "a fox")
        self.assertEqual(out[1], "")
        self.assertEqual(out[2], [])
        self.assertIsNone(out[3])

    @unittest.skipUnless(CAN_DECODE, "needs Pillow, numpy and torch")
    def test_the_size_follows_the_ratio(self):
        out = self.direct(use_llm=False, aspect_ratio="16:9", megapixels=1.0,
                          divisible_by=32, length=124, frame_rate=24.0)
        width, height = out[5], out[6]
        self.assertEqual((width % 32, height % 32), (0, 0))
        self.assertGreater(width, height)
        self.assertEqual(tuple(out[4]["samples"].shape), (1, 4, height // 8, width // 8))
        self.assertEqual(out[7], 124)
        self.assertAlmostEqual(out[8], 124 / 24)

    @unittest.skipUnless(CAN_DECODE, "needs Pillow, numpy and torch")
    def test_the_size_can_come_from_picture_1(self):
        from PIL import Image

        Image.new("RGB", (640, 320), (0, 0, 255)).save(os.path.join(self.root, "wide.png"))
        out = self.direct(use_llm=False, picture_1=f"{self.key}/wide.png",
                          size_from="picture 1's size", divisible_by=32)
        self.assertEqual((out[5], out[6]), (640, 320))
        self.assertEqual(tuple(out[3].shape), (1, 320, 640, 3))
        self.assertEqual([r["label"] for r in out[2]], ["<Picture 1>"])

    @unittest.skipUnless(CAN_DECODE, "needs Pillow, numpy and torch")
    def test_a_picture_size_without_a_picture_falls_back_to_the_ratio(self):
        out = self.direct(use_llm=False, size_from="picture 1's size",
                          aspect_ratio="1:1", megapixels=0.25, divisible_by=32)
        self.assertEqual(out[5], out[6])

    @unittest.skipUnless(CAN_DECODE, "needs Pillow, numpy and torch")
    def test_the_length_can_follow_the_first_video(self):
        from comfyllama.nodes.refpicker import h3_length

        write_clip(os.path.join(self.root, "walk.mp4"), seconds=2.0, fps=24)
        out = self.direct(use_llm=False, video_1=f"{self.key}/walk.mp4",
                          length_from="first video's length", length=5)
        self.assertEqual(out[7], h3_length(2.0))
        # And picture 1 is the clip's first frame, for the starting image.
        self.assertIsNotNone(out[3])
        out = self.direct(use_llm=False, length_from="first video's length", length=5)
        self.assertEqual(out[7], 5)


class TestWithTheLLM(DirectorTestCase):
    def ask(self, **kwargs):
        with mock.patch("comfyllama.nodes.remote.media_chat",
                        return_value=("  A fox runs.  ", "thought", [])) as chat:
            out = self.direct(**{"use_llm": True, "prompt": "a fox", **kwargs})
        return out, chat

    def test_the_llm_writes_the_prompt(self):
        out, chat = self.ask(system="Write it.", model="qwen")
        self.assertEqual(out[0], "A fox runs.")
        self.assertEqual(out[1], "thought")
        args, kwargs = chat.call_args
        self.assertEqual(args[1], "Write it.")
        self.assertEqual(args[2], "a fox")
        self.assertIsNone(kwargs["references"])

    def test_the_answer_is_kept_while_only_the_size_changes(self):
        _, first = self.ask(megapixels=1.0)
        self.assertEqual(first.call_count, 1)
        out, second = self.ask(megapixels=2.0, aspect_ratio="1:1")
        second.assert_not_called()
        self.assertEqual(out[0], "A fox runs.")

    def test_a_new_idea_or_seed_asks_again(self):
        self.ask()
        _, chat = self.ask(prompt="a hare")
        self.assertEqual(chat.call_count, 1)
        _, chat = self.ask(prompt="a hare", llm_seed=7)
        self.assertEqual(chat.call_count, 1)

    def test_a_random_seed_asks_every_time(self):
        self.ask(llm_seed=-1)
        _, chat = self.ask(llm_seed=-1)
        self.assertEqual(chat.call_count, 1)

    def test_nothing_to_work_from_is_refused(self):
        with self.assertRaises(ValueError):
            self.direct(use_llm=True, prompt="  ")

    def test_an_empty_answer_is_refused(self):
        with mock.patch("comfyllama.nodes.remote.media_chat", return_value=("", "", [])):
            with self.assertRaises(ValueError):
                self.direct(use_llm=True, prompt="a fox")

    @unittest.skipUnless(CAN_DECODE, "needs Pillow, numpy and torch")
    def test_the_llm_is_shown_the_references(self):
        from PIL import Image

        Image.new("RGB", (8, 8)).save(os.path.join(self.root, "cat.png"))
        _, chat = self.ask(picture_2=f"{self.key}/cat.png")
        references = chat.call_args.kwargs["references"]
        self.assertEqual([(r["label"], r["slot"]) for r in references], [("<Picture 1>", 2)])


class TestSegments(DirectorTestCase):
    def ask(self, answer, **kwargs):
        with mock.patch("comfyllama.nodes.remote.media_chat",
                        return_value=(answer, "", [])) as chat:
            out = self.direct(**{"use_llm": True, "prompt": "a fox", **kwargs})
        return out, chat

    def test_one_segment_is_the_plain_prompt(self):
        out, chat = self.ask("A fox runs.")
        self.assertEqual((out[0], out[9], out[12]), ("A fox runs.", "", 1))
        self.assertIsNone(chat.call_args.kwargs["grammar"])

    def test_the_llm_writes_one_prompt_per_segment(self):
        out, chat = self.ask('{"segments": ["One.", "Two.", "Three."]}',
                             segments=3, prompt_3="it jumps the river")
        self.assertEqual(out[0], "One.")
        self.assertEqual((out[9], out[10], out[11]), ("Two.", "Three.", ""))
        self.assertEqual(out[12], 3)
        args, kwargs = chat.call_args
        self.assertIn("one prompt per segment", args[1])
        self.assertIn("Write 3 segments.", args[2])
        self.assertIn("Segment 3 should show: it jumps the river", args[2])
        schema = kwargs["grammar"]["schema"]["properties"]["segments"]
        self.assertEqual((schema["minItems"], schema["maxItems"]), (3, 3))

    def test_a_short_answer_leaves_the_rest_to_segment_1(self):
        out, _ = self.ask('{"segments": ["Only one."]}', segments=2)
        self.assertEqual((out[0], out[9]), ("Only one.", ""))

    def test_an_answer_that_is_not_json_is_refused(self):
        with self.assertRaises(ValueError):
            self.ask("A fox runs.", segments=2)

    def test_changing_the_segments_asks_again(self):
        self.ask('{"segments": ["A.", "B."]}', segments=2)
        _, chat = self.ask('{"segments": ["A.", "B.", "C."]}', segments=3)
        self.assertEqual(chat.call_count, 1)
        _, chat = self.ask('{"segments": ["A.", "B.", "C."]}', segments=3)
        chat.assert_not_called()

    def test_without_the_llm_the_segments_go_as_written(self):
        out = self.direct(use_llm=False, prompt="one", prompt_2="two", prompt_3="three",
                          prompt_4="four", segments=3)
        self.assertEqual((out[0], out[9], out[10], out[11], out[12]),
                         ("one", "two", "three", "", 3))

    def test_the_count_is_kept_within_one_to_four(self):
        self.assertEqual(self.direct(use_llm=False, segments=9)[12], 4)
        self.assertEqual(self.direct(use_llm=False, segments=0)[12], 1)


class TestDuration(DirectorTestCase):
    """A total length in, the segments worked out."""

    def test_the_sums_match_the_long_workflows_note(self):
        from comfyllama.nodes.director import h3_frames, take_frames

        window = h3_frames(15 * 24)
        # "Two 15-second segments give about 28.5 s, three 42 s, four 55.5 s."
        self.assertEqual([round(take_frames(n, window) / 24, 1) for n in (2, 3, 4)],
                         [28.5, 42.0, 55.5])

    def test_the_fewest_segments_that_fit(self):
        from comfyllama.nodes.director import plan_take

        self.assertEqual(plan_take(10, 15).count, 1)
        self.assertEqual(plan_take(15, 15).count, 1)
        self.assertEqual(plan_take(20, 15).count, 2)
        self.assertEqual(plan_take(40, 15).count, 3)
        self.assertEqual(plan_take(50, 15).count, 4)
        self.assertEqual(plan_take(20, 8).count, 3)

    def test_the_take_comes_close_to_the_duration(self):
        from comfyllama.nodes.director import plan_take

        for duration in (6, 12, 20, 33, 47, 55):
            plan = plan_take(duration, 15)
            # Within one step of H3's frame grid per segment.
            self.assertLessEqual(abs(plan.seconds - duration), plan.count * 17 / 24 / 2 + 0.05,
                                 (duration, plan))
            self.assertLessEqual(plan.segment_seconds, 15.1)

    def test_too_long_is_four_of_the_longest(self):
        from comfyllama.nodes.director import plan_take

        plan = plan_take(120, 15)
        self.assertEqual((plan.count, round(plan.seconds, 1)), (4, 55.5))

    def test_the_outputs_follow_the_duration(self):
        out = self.direct(use_llm=False, prompt="a fox", duration=20, segments=1)
        self.assertEqual(out[12], 2)
        self.assertAlmostEqual(out[13], 260 / 24)
        self.assertEqual(out[7], 481)
        self.assertAlmostEqual(out[8], 481 / 24)

    def test_without_a_duration_nothing_changes(self):
        out = self.direct(use_llm=False, prompt="a fox", segments=3, length=124)
        self.assertEqual((out[12], out[7]), (3, 124))
        self.assertAlmostEqual(out[13], out[8])

    def test_the_llm_is_told_the_timing(self):
        with mock.patch("comfyllama.nodes.remote.media_chat",
                        return_value=('{"segments": ["A.", "B.", "C."]}', "", [])) as chat:
            out = self.direct(use_llm=True, prompt="a fox crosses the valley", duration=40)
        self.assertEqual(out[12], 3)
        self.assertEqual((out[0], out[9], out[10]), ("A.", "B.", "C."))
        question = chat.call_args.args[2]
        self.assertIn("Write 3 segments.", question)
        self.assertIn("The take lasts about 40 seconds", question)

    def test_one_segment_is_told_its_length(self):
        with mock.patch("comfyllama.nodes.remote.media_chat",
                        return_value=("A fox runs.", "", [])) as chat:
            self.direct(use_llm=True, prompt="a fox", duration=8)
        self.assertIn("The shot lasts about 8 seconds.", chat.call_args.args[2])
        self.assertIsNone(chat.call_args.kwargs["grammar"])


class TestOneOutputPerMedia(DirectorTestCase):
    """Media in, the LLM inside, every media item out on its own."""

    def node(self):
        from comfyllama.nodes.director import MediaDirectorSplit

        return MediaDirectorSplit

    def test_it_is_registered_with_the_outputs_asked_for(self):
        from comfyllama.nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS

        self.assertIs(NODE_CLASS_MAPPINGS["MediaDirectorSplit"], self.node())
        self.assertIn("one output per media", NODE_DISPLAY_NAME_MAPPINGS["MediaDirectorSplit"])
        names = self.node().RETURN_NAMES
        self.assertEqual(names[:4], ("prompt", "width", "height", "length"))
        self.assertEqual(names[4], "picture_1")
        self.assertIn("video_3_audio", names)
        self.assertEqual(names[-2:], ("audio_3", "thinking"))
        self.assertEqual(len(names), len(self.node().RETURN_TYPES))
        inputs = self.node().INPUT_TYPES()["required"]
        for gone in ("segments", "prompt_2", "latent_format", "length"):
            self.assertNotIn(gone, inputs)
        for kept in ("picture_1", "use_llm", "duration", "aspect_ratio"):
            self.assertIn(kept, inputs)

    def run_node(self, **kwargs):
        return self.node()().direct_split(**kwargs)

    def test_empty_slots_give_nothing(self):
        out = self.run_node(prompt="a fox", use_llm=False, duration=5)
        self.assertEqual(out[0], "a fox")
        self.assertEqual(out[3], 124)
        self.assertTrue(all(item is None for item in out[4:-1]))

    @unittest.skipUnless(CAN_DECODE, "needs Pillow, numpy and torch")
    def test_each_media_item_comes_out_on_its_own(self):
        from PIL import Image

        Image.new("RGB", (640, 320)).save(os.path.join(self.root, "one.png"))
        Image.new("RGB", (32, 32)).save(os.path.join(self.root, "three.png"))
        out = self.run_node(prompt="a fox", use_llm=False, picture_1=f"{self.key}/one.png",
                            picture_3=f"{self.key}/three.png", size_from="picture 1's size")
        names = self.node().RETURN_NAMES
        got = dict(zip(names, out))
        self.assertEqual(tuple(got["picture_1"].shape), (1, 320, 640, 3))
        self.assertIsNone(got["picture_2"])
        self.assertEqual(tuple(got["picture_3"].shape), (1, 32, 32, 3))
        self.assertEqual((got["width"], got["height"]), (640, 320))

    @unittest.skipUnless(CAN_DECODE, "needs Pillow, numpy and torch")
    def test_the_llm_sees_the_media_and_writes_the_prompt(self):
        from PIL import Image

        Image.new("RGB", (8, 8)).save(os.path.join(self.root, "cat.png"))
        with mock.patch("comfyllama.nodes.remote.media_chat",
                        return_value=("A cat leaps.", "hmm", [])) as chat:
            out = self.run_node(prompt="a cat", use_llm=True, picture_1=f"{self.key}/cat.png",
                                duration=8)
        self.assertEqual((out[0], out[-1]), ("A cat leaps.", "hmm"))
        kwargs = chat.call_args.kwargs
        self.assertEqual([r["label"] for r in kwargs["references"]], ["<Picture 1>"])
        # 8 s is on H3's frame grid (192 frames), so that is the length it is told.
        self.assertIn("The shot lasts about 8 seconds.", chat.call_args.args[2])

    def test_the_editor_and_latent_know_it(self):
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        web = os.path.join(root, "web", "js")
        for name in ("browser.js", "mediaDirector.js"):
            self.assertIn('"MediaDirectorSplit"', open(os.path.join(web, name), encoding="utf-8").read())


class TestValidation(BrowseTestCase):
    def test_settings_that_look_like_slots_are_not_paths(self):
        self.assertIs(node_class().VALIDATE_INPUTS(video_mode="auto", video_frames=8,
                                                   video_fps=24, video_seconds=15), True)

    def test_a_bad_slot_path_is_refused(self):
        result = node_class().VALIDATE_INPUTS(picture_1="nowhere/at/all.png")
        self.assertIsInstance(result, str)
        self.assertIn("picture_1", result)


class TestTheSlotsNodeTakesTheBundle(unittest.TestCase):
    def test_each_reference_lands_in_its_own_slot(self):
        from comfyllama.nodes.minimax_ref import MiniMaxH3ReferencesFlat

        bundle = [
            {"kind": "image", "slot": 3, "value": "pic"},
            {"kind": "video", "slot": 1, "value": "clip", "audio": "sound"},
            {"kind": "audio", "value": "song"},
        ]
        filled = MiniMaxH3ReferencesFlat._from_bundle({"references": bundle})
        self.assertEqual(filled, {"image_3": "pic", "video_1": "clip",
                                  "video_1_audio": "sound", "audio_1": "song"})

    def test_a_wired_slot_moves_the_bundled_reference_up(self):
        """Continue mode: the motion tail is video 1, the chosen clips follow."""
        from comfyllama.nodes.minimax_ref import MiniMaxH3ReferencesFlat

        filled = MiniMaxH3ReferencesFlat._from_bundle({
            "video_1": "tail", "video_1_audio": "tail sound",
            "references": [{"kind": "video", "slot": 1, "value": "mine", "audio": "my sound"},
                           {"kind": "video", "slot": 2, "value": "second"}],
        })
        self.assertEqual(filled, {"video_2": "mine", "video_2_audio": "my sound",
                                  "video_3": "second"})

    def test_a_reference_with_no_free_slot_is_left_out(self):
        from comfyllama.nodes.minimax_ref import MiniMaxH3ReferencesFlat

        filled = MiniMaxH3ReferencesFlat._from_bundle({
            "audio_1": "a", "audio_2": "b", "audio_3": "c",
            "references": [{"kind": "audio", "slot": 1, "value": "mine"}],
        })
        self.assertEqual(filled, {})

    def test_a_slot_wired_but_empty_takes_the_bundle(self):
        """Normal mode: the motion-reference switch hands out nothing."""
        from comfyllama.nodes.minimax_ref import MiniMaxH3ReferencesFlat

        filled = MiniMaxH3ReferencesFlat._from_bundle({
            "video_1": None, "references": [{"kind": "video", "slot": 1, "value": "mine"}],
        })
        self.assertEqual(filled, {"video_1": "mine"})

    def test_a_slot_with_its_own_wire_keeps_it(self):
        from comfyllama.nodes.minimax_ref import MiniMaxH3ReferencesFlat

        slots = MiniMaxH3ReferencesFlat._slots({
            "image_1": "wired", "references": [{"kind": "image", "slot": 1, "value": "bundled"}],
        })
        self.assertEqual(slots[0].value, "wired")

    def test_the_bundle_input_is_a_socket(self):
        from comfyllama.nodes.minimax_ref import MiniMaxH3ReferencesFlat

        optional = MiniMaxH3ReferencesFlat.INPUT_TYPES()["optional"]
        self.assertEqual(optional["references"][0], "LLAMA_REFERENCES")
        self.assertEqual(list(optional)[-1], "references")


if __name__ == "__main__":
    unittest.main()


class TestTheCompactPicker(BrowseTestCase):
    """The picker's slots with only the bundle and the starting picture out."""

    def node(self):
        from comfyllama.nodes.refpicker import MiniMaxH3ReferencePickerCompact

        return MiniMaxH3ReferencePickerCompact

    def test_it_is_registered_with_two_outputs(self):
        from comfyllama.nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS

        self.assertIs(NODE_CLASS_MAPPINGS["MiniMaxH3ReferencePickerCompact"], self.node())
        self.assertIn("compact", NODE_DISPLAY_NAME_MAPPINGS["MiniMaxH3ReferencePickerCompact"])
        self.assertEqual(self.node().RETURN_NAMES, ("references", "starting_image"))
        self.assertEqual(self.node().RETURN_TYPES, ("LLAMA_REFERENCES", "IMAGE"))

    def test_it_has_the_pickers_slots(self):
        from comfyllama.nodes.refpicker import MiniMaxH3ReferencePicker

        self.assertEqual(self.node().INPUT_TYPES(), MiniMaxH3ReferencePicker.INPUT_TYPES())

    def test_nothing_chosen_gives_an_empty_bundle_and_no_picture(self):
        self.assertEqual(self.node()().pick_compact(), ([], None))

    @unittest.skipUnless(CAN_DECODE, "needs Pillow, numpy and torch")
    def test_the_bundle_and_picture_1_come_out(self):
        from PIL import Image

        Image.new("RGB", (8, 4)).save(os.path.join(self.root, "one.png"))
        Image.new("RGB", (4, 4)).save(os.path.join(self.root, "two.png"))
        references, starting = self.node()().pick_compact(
            picture_1=f"{self.key}/one.png", picture_3=f"{self.key}/two.png")
        self.assertEqual([(r["label"], r["slot"]) for r in references],
                         [("<Picture 1>", 1), ("<Picture 2>", 3)])
        self.assertEqual(tuple(starting.shape), (1, 4, 8, 3))

    def test_the_editor_gives_it_browse_buttons(self):
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        source = open(os.path.join(root, "web", "js", "browser.js"), encoding="utf-8").read()
        self.assertIn('"MiniMaxH3ReferencePickerCompact"', source)
