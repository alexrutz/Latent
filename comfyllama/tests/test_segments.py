"""The prompt writer: one answer cut into a prompt per segment, and the media out."""

from __future__ import annotations

import hashlib
import math
import os
import unittest
from unittest import mock

from test_browse import CAN_DECODE, BrowseTestCase, write_clip

from comfyllama.nodes.segments import (DEFAULT_SYSTEM, MAX_SEGMENTS, SIZE_FROM_PICTURE_SHAPE,
                                       SIZE_FROM_PICTURE_SIZE, ReferencePromptWriter,
                                       build_prompts, current_system, divider, forget_answers, last_moment,
                                       plan_timing, shared_sections, split_segments,
                                       take_frames)

NAMES = ReferencePromptWriter.RETURN_NAMES

# What an H3 prompt looks like: its own labels, shots and blank lines.
H3 = """subject_definitions:
<Subject 1> is the woman in <Picture 1>.

detailed_description:
[Shot 1] <Subject 1> walks. == not a divider ==
[Shot 2] At 00:04.000, the camera cuts to her hands."""


class TestCuttingTheAnswer(unittest.TestCase):
    def test_each_prompt_is_what_follows_its_divider(self):
        answer = "\n".join(f"{divider(i)}\n{H3} {i}\n" for i in (1, 2, 3))
        self.assertEqual(split_segments(answer, 3), [f"{H3} {i}" for i in (1, 2, 3)])

    def test_chatter_before_the_first_is_dropped(self):
        answer = f"Sure! Here are the prompts:\n\n{divider(1)}\nOne.\n{divider(2)}\nTwo."
        self.assertEqual(split_segments(answer, 2), ["One.", "Two."])

    def test_the_line_is_known_however_it_is_dressed_up(self):
        for line in ("=== SEGMENT 2 ===", "**=== Segment 2 ===**", "## SEGMENT 2",
                     "== segment 2 ==", "Segment 2:", "--- SEGMENT 2 ---", "===SEGMENT 2==="):
            with self.subTest(line):
                self.assertEqual(split_segments(f"=== SEGMENT 1 ===\nOne.\n{line}\nTwo.", 2),
                                 ["One.", "Two."])

    def test_text_on_the_same_line_is_kept(self):
        self.assertEqual(split_segments("=== SEGMENT 1 === One.\n=== SEGMENT 2 === Two.", 2),
                         ["One.", "Two."])

    def test_a_sentence_about_a_segment_is_not_a_divider(self):
        answer = f"{divider(1)}\nIn segment 2 she runs.\nSegment 2 follows.\n{divider(2)}\nTwo."
        self.assertEqual(split_segments(answer, 2),
                         ["In segment 2 she runs.\nSegment 2 follows.", "Two."])

    def test_code_fences_and_an_end_line_go(self):
        answer = f"```text\n{divider(1)}\nOne.\n```\n{divider(2)}\n```\nTwo.\n```\n=== END ==="
        self.assertEqual(split_segments(answer, 2), ["One.", "Two."])

    def test_a_missing_segment_leaves_its_own_place_empty(self):
        self.assertEqual(split_segments(f"{divider(1)}\nOne.\n{divider(3)}\nThree.", 3),
                         ["One.", "", "Three."])

    def test_no_divider_is_one_prompt_or_none_of_several(self):
        self.assertEqual(split_segments("  One.  ", 1), ["One."])
        self.assertEqual(split_segments("One.", 2), ["", ""])


class TestOneRunningText(unittest.TestCase):
    def test_the_shared_part_is_read_however_it_is_dressed_up(self):
        for line in ("=== SHARED ===", "**=== Shared ===**", "## SHARED", "Shared:"):
            answer = (f"Here you go.\n{line}\n**people:** A fox.\nIn the rain.\n\n"
                      f"overall_soundscape: Rain.\n{divider(1)}\npeople: not this one.")
            self.assertEqual(shared_sections(answer),
                             {"people": "A fox.\nIn the rain.", "overall_soundscape": "Rain."}, line)
        self.assertEqual(shared_sections(f"{divider(1)}\npeople: A fox."), {})

    def test_the_last_moment_is_whole_sentences_about_as_long_as_the_overlap(self):
        text = "One two three four. Five six seven! Eight nine ten."
        self.assertEqual(last_moment(text, 0.0), "Five six seven! Eight nine ten.")
        self.assertEqual(last_moment(text, 0.5), "Five six seven! Eight nine ten.")
        self.assertEqual(last_moment(text, 0.7), text)
        self.assertEqual(last_moment(text, 5), text)
        self.assertEqual(last_moment('Stop. It says "Open." Then dark', 0.4), 'It says "Open." Then dark')
        # A spoken line in two prompts would be heard twice.
        spoken = "He sits. (S1) says <d>[English] No.</d> He gets up."
        self.assertEqual(last_moment(spoken, 1), "He gets up.")

    def test_references_and_marks_the_model_adds_itself(self):
        shared = {"subject_definitions": "<Subject 1> is the fox in <Picture 1>.",
                  "summary": "[reference generation] A fox.", "people": "<Subject 1> in rain."}
        one, two = build_prompts(shared, [
            "[Shot 1] It runs.\n\noverall_soundscape: Wind.",
            "The shot is already running. It stops."], 0.1)
        self.assertEqual(one, "subject_definitions: <Subject 1> is the fox in <Picture 1>.\n\n"
                              "summary: [reference generation] A fox.\n\ndetailed_description: "
                              "[Shot 1] <Subject 1> in rain. It runs.\n\nnon_diegetic_music: N/A")
        self.assertIn("[Shot 1] The shot is already running. <Subject 1> in rain. It runs. "
                      "It stops.\n\n", two)


class TestTiming(unittest.TestCase):
    def test_the_sums_match_the_long_workflows_note(self):
        # "Two 15-second segments give about 28.5 s, three 42 s, four 55.5 s."
        self.assertEqual([round(take_frames(n, 362) / 24, 1) for n in (2, 3, 4)],
                         [28.5, 42.0, 55.5])

    def test_the_whole_video_comes_close_to_the_duration(self):
        for segments in range(1, MAX_SEGMENTS + 1):
            for duration in (6, 10, 15, 28, 40, 55):
                timing = plan_timing(duration, segments)
                self.assertEqual(timing.window % 17, 5)
                # Half a step of the frame grid for every segment.
                self.assertLessEqual(abs(timing.seconds - duration), segments * 8.5 / 24 + 0.01)

    def test_segments_joined_end_to_end_share_nothing(self):
        self.assertEqual(take_frames(3, 311, 0), 933)
        timing = plan_timing(40, 3, 0)
        self.assertEqual(timing.window, 328)
        self.assertAlmostEqual(timing.seconds, 3 * 328 / 24)
        # One segment has no neighbour to share anything with.
        self.assertEqual(plan_timing(10, 1, 0).window, plan_timing(10, 1, 39).window)

    def test_an_overlap_longer_than_a_segment_still_leaves_some_of_it(self):
        self.assertEqual(take_frames(2, 56, 345), 56 + 17)
        self.assertLess(plan_timing(20, 2, 345).window, 480)

    def test_the_timetable_says_where_each_segment_lies(self):
        self.assertEqual(plan_timing(40, 3).timetable().split("\n"), [
            "The whole video is 39.9 seconds long, in 3 segments:",
            "Segment 1: 0.0 to 14.4 seconds, 14.4 seconds of the take",
            "Segment 2: 14.4 to 27.1 seconds, 12.8 seconds of the take",
            "Segment 3: 27.1 to 39.9 seconds, 12.8 seconds of the take",
        ])

    def test_the_last_segment_ends_with_the_video(self):
        for overlap in (0, 22, 39, 345):
            for segments in (2, 3, 4):
                timing = plan_timing(33, segments, overlap)
                last = timing.timetable().split("\n")[segments]
                self.assertIn(f"to {timing.seconds:.1f} seconds,", last, (last, timing))

    def test_the_llm_is_given_times_and_no_number_of_actions(self):
        # Told a number, it plans that many, and every segment gets its own.
        self.assertEqual(plan_timing(5, 1).timetable(), "The video is 5.2 seconds long.")
        self.assertNotIn("action", plan_timing(40, 3).timetable())

    def test_forty_seconds_in_three(self):
        timing = plan_timing(40, 3)
        self.assertEqual((timing.count, timing.window), (3, 345))
        self.assertFalse(timing.too_long)

    def test_segments_longer_than_h3_is_made_for_are_said_so(self):
        self.assertIn("use more segments", plan_timing(40, 2).describe())
        self.assertIn("longer than", plan_timing(400, MAX_SEGMENTS).describe())
        self.assertNotIn("use more", plan_timing(400, MAX_SEGMENTS).describe())
        self.assertNotIn("longer", plan_timing(15, 1).describe())


class TestTheShape(unittest.TestCase):
    def test_it_is_registered_with_every_media_output(self):
        from comfyllama.nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS

        self.assertEqual(NODE_DISPLAY_NAME_MAPPINGS["ReferencePromptWriter"], "Prompt Writer")
        self.assertIs(NODE_CLASS_MAPPINGS["ReferencePromptWriter"], ReferencePromptWriter)
        self.assertEqual(len(NAMES), len(ReferencePromptWriter.RETURN_TYPES))
        self.assertEqual(NAMES[:9], ("prompt_1", "prompt_2", "prompt_3", "prompt_4", "width",
                                     "height", "segment_seconds", "segment_length", "segments"))
        types = dict(zip(NAMES, ReferencePromptWriter.RETURN_TYPES))
        for name, kind in (("picture_9", "IMAGE"), ("video_3", "IMAGE"),
                           ("video_3_audio", "AUDIO"), ("audio_3", "AUDIO")):
            self.assertEqual(types[name], kind)
        # In the order they were added: a saved wire is a position.
        self.assertEqual(NAMES[-5:], ("full_text", "thinking", "multiple_segments",
                                      "segment_index", "long_video"))
        self.assertEqual((types["multiple_segments"], types["segment_index"]), ("BOOLEAN", "INT"))

    def test_the_slots_browse_and_the_answer_has_room(self):
        inputs = ReferencePromptWriter.INPUT_TYPES()["required"]
        self.assertEqual(inputs["picture_9"][1]["comfyllama_browse"], "image")
        self.assertEqual(inputs["video_3"][1]["comfyllama_browse"], "video")
        self.assertEqual(inputs["audio_3"][1]["comfyllama_browse"], "audio")
        self.assertIn("use_audio_3", inputs)
        self.assertEqual(inputs["max_tokens"][1]["default"], 32768)
        # Added later, so last: a saved workflow keeps its values in place.
        self.assertEqual(list(inputs)[-1], "overlap")
        self.assertEqual(inputs["overlap"][1]["default"], 39)
        # Optional, so a workflow saved before it existed is not refused.
        self.assertEqual(list(ReferencePromptWriter.INPUT_TYPES()["optional"])[-1],
                         "finished_text")
        # Latent draws a new `seed` for every picture; this one is not that.
        self.assertNotIn("seed", inputs)

    def test_an_earlier_default_in_a_saved_workflow_is_todays(self):
        # What nobody wrote must not hold a workflow back; what somebody did stays.
        earlier = "The default of last week."
        mark = hashlib.sha256(earlier.encode()).hexdigest()[:16]
        with mock.patch("comfyllama.nodes.segments._FORMER_DEFAULTS", {mark}):
            self.assertEqual(current_system(f"{earlier}\n"), DEFAULT_SYSTEM)
            self.assertEqual(current_system(f"{earlier} Mine."), f"{earlier} Mine.")
        self.assertEqual(current_system(DEFAULT_SYSTEM), DEFAULT_SYSTEM)

    def test_the_example_answer_names_nothing_that_is_not_there(self):
        # The guide: with no negative prompt, whatever is named is asked for.
        layout = DEFAULT_SYSTEM.split("BEFORE YOU ANSWER")[1].split("\n\n", 1)[1]
        self.assertNotRegex(layout.lower(), r"\b(no|not|nobody|without)\b")
        for term in ("pushes in with small amplitude at slow speed", "tracking shot",
                     "static shot", "off-screen voiceover"):
            self.assertIn(term, DEFAULT_SYSTEM)

    def test_the_style_stands_where_h3_has_it(self):
        shared = {"style": "Live-action.", "people": "A fox.", "place": "A valley."}
        first, second = build_prompts(shared, ["It runs. It stops.", "It sits."], 0.1)
        self.assertIn("integrated_multimodal_description: [Shot 1] Live-action. A fox.", first)
        self.assertIn("[Shot 1] Live-action. The shot is already running. A fox.", second)
        first, second = build_prompts({**shared, "subject_definitions": "<Subject 1> is it."},
                                      ["It runs. It stops.", "It sits."], 0.1)
        self.assertIn("detailed_description: Live-action. [Shot 1] A fox.", first)
        self.assertIn("detailed_description: Live-action. [Shot 1] The shot is already", second)

    def test_silence_and_no_music_are_the_default_in_h3s_own_words(self):
        inputs = ReferencePromptWriter.INPUT_TYPES()["required"]
        system = inputs["system"][1]["default"]
        # MiniMax's guide: `N/A` is how a prompt says there is no music.
        self.assertTrue(system.endswith("\nnon_diegetic_music: N/A"))
        self.assertIn("By default nobody speaks", system)
        self.assertIn("lips closed and relaxed", system)
        self.assertIn("Nobody looks into it", system)
        self.assertEqual(inputs["thinking"][1]["default"], "on")

    def test_only_a_random_llm_seed_always_reruns(self):
        self.assertTrue(math.isnan(ReferencePromptWriter.IS_CHANGED(llm_seed=-1)))
        self.assertFalse(isinstance(ReferencePromptWriter.IS_CHANGED(llm_seed=3), float))

    def test_the_editor_knows_the_node(self):
        web = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web", "js")
        for name in ("browser.js", "comfyllama.js"):
            with open(os.path.join(web, name), encoding="utf-8") as source:
                self.assertIn('"ReferencePromptWriter"', source.read(), name)


class WriterTestCase(BrowseTestCase):
    def setUp(self) -> None:
        super().setUp()
        forget_answers()

    def run_node(self, *answers, reason="stop", **kwargs):
        """The outputs by name, and the calls the LLM got."""
        replies = iter(answers)

        def media_chat(*_args, outcome=None, **_kwargs):
            outcome["finish_reason"] = reason
            return next(replies), "thought", []

        with mock.patch("comfyllama.nodes.remote.media_chat", side_effect=media_chat) as chat:
            out = ReferencePromptWriter().write(**{"prompt": "a fox", **kwargs})
        self.said = out["ui"]
        return dict(zip(NAMES, out["result"])), chat


class TestWriting(WriterTestCase):
    LOOK = ("=== SHARED ===\npeople: A red fox.\nplace: A wet valley.\ncamera: From the side.\n"
            "overall_soundscape: Rain. No voices and no speech.\nnon_diegetic_music: N/A\n")
    TWO = (f"{LOOK}{divider(1)}\nThe fox runs. Its paw lifts\u2026 and lifts.\n"
           f"{divider(2)}\nThe paw lands.")
    FIRST = ("integrated_multimodal_description: [Shot 1] A red fox. A wet valley. "
             "From the side. The fox runs. Its paw lifts\u2026 and lifts.\n\n"
             "overall_soundscape: Rain. No voices and no speech.\n\nnon_diegetic_music: N/A")
    SECOND = ("integrated_multimodal_description: [Shot 1] The shot is already running. A red "
              "fox. A wet valley. From the side. The fox runs. Its paw lifts\u2026 and lifts. "
              "The paw lands.\n\noverall_soundscape: Rain. No voices and no speech.\n\n"
              "non_diegetic_music: N/A")

    def test_one_segment_is_one_plain_question(self):
        out, chat = self.run_node("A fox runs.", duration=8, system="Write it.")
        self.assertEqual([out[f"prompt_{i}"] for i in (1, 2, 3, 4)], ["A fox runs.", "", "", ""])
        self.assertEqual((out["segments"], out["segment_length"]), (1, 192))
        self.assertEqual(chat.call_args.args[1], "Write it.")
        self.assertIn("a fox", chat.call_args.args[2])
        self.assertIn("The video is 8.0 seconds long.", chat.call_args.args[2])
        self.assertNotIn("Segment", chat.call_args.args[2])

    def test_a_finished_text_is_used_as_it_is(self):
        # The answer to a question nobody must ask: the text wins over it.
        out, chat = self.run_node("Not this.", duration=20, segments=2, finished_text=self.TWO)
        chat.assert_not_called()
        self.assertEqual((out["prompt_1"], out["prompt_2"]), (self.FIRST, self.SECOND))
        self.assertEqual((out["full_text"], out["thinking"]), (self.TWO, ""))
        out, chat = self.run_node("Not this.", finished_text=" A fox runs. ")
        chat.assert_not_called()
        self.assertEqual((out["prompt_1"], out["prompt_2"]), ("A fox runs.", ""))

    def test_a_finished_text_for_another_number_of_segments_says_so(self):
        for segments, lacks in ((3, "does not have segment 3"), (1, "only as many segments")):
            with self.subTest(segments), self.assertRaisesRegex(ValueError, lacks):
                self.run_node("", segments=segments, finished_text=self.TWO)

    def test_several_segments_are_one_question_with_the_dividers_in_it(self):
        out, chat = self.run_node(self.TWO, duration=20, segments=2)
        self.assertEqual(chat.call_count, 1)
        self.assertEqual((out["prompt_1"], out["prompt_2"], out["prompt_3"]),
                         (self.FIRST, self.SECOND, ""))
        self.assertEqual((out["full_text"], out["thinking"]), (self.TWO, "thought"))
        self.assertAlmostEqual(out["segment_seconds"], out["segment_length"] / 24)
        system, question = chat.call_args.args[1:3]
        self.assertIn(f"{divider(1)}\n{divider(2)}\n", system)
        self.assertIn("\n=== SHARED ===\n", system)
        self.assertNotIn(divider(3), system)
        self.assertTrue(question.startswith("a fox\n\nThe whole video is 20.0 seconds long"))
        self.assertIn("Segment 1: 0.0 to 10.8 seconds,", question)

    def test_the_long_workflows_own_two_settings_come_out_too(self):
        for segments, several, index in ((1, False, 0), (2, True, 0), (3, True, 1), (4, True, 2)):
            answer = self.LOOK + "\n".join(f"{divider(i)}\nOne." for i in range(1, segments + 1))
            out, _ = self.run_node(answer, segments=segments)
            self.assertEqual((out["multiple_segments"], out["segment_index"]), (several, index))

    def test_the_overlap_changes_the_timing_and_what_the_llm_is_told(self):
        out, chat = self.run_node(self.TWO, duration=20, segments=2, overlap=0)
        self.assertEqual(out["segment_length"], 243)
        self.assertIn("Segment 2: 10.1 to 20.2 seconds,", chat.call_args.args[2])

    def test_a_missing_segment_is_asked_for_once_more(self):
        out, chat = self.run_node(f"{divider(1)}\nOne.", self.TWO, segments=2, llm_seed=5)
        self.assertEqual(out["prompt_2"], self.SECOND)
        first, second = chat.call_args_list
        self.assertNotEqual(first.kwargs["seed"], second.kwargs["seed"])
        self.assertIn(divider(2), second.args[2])

    def test_missing_twice_stops_instead_of_sending_a_blank(self):
        with self.assertRaisesRegex(ValueError, "segment 2"):
            self.run_node("One.", f"{divider(1)}\nOne.", segments=2)

    def test_a_missing_look_is_asked_for_too(self):
        bare = f"{divider(1)}\nOne.\n{divider(2)}\nTwo."
        out, chat = self.run_node(bare, self.TWO, segments=2)
        self.assertEqual(out["prompt_1"], self.FIRST)
        self.assertIn("=== SHARED ===", chat.call_args.args[2])
        with self.assertRaisesRegex(ValueError, "the shared part"):
            self.run_node(bare, bare, segments=2, llm_seed=1)

    def test_whole_prompts_are_taken_as_they_are(self):
        # What a system prompt of somebody's own may still ask for.
        whole = "integrated_multimodal_description: [Shot 1] A fox.\n\nnon_diegetic_music: N/A"
        out, chat = self.run_node(f"{divider(1)}\n{whole}\n{divider(2)}\n{whole}", segments=2)
        self.assertEqual((chat.call_count, out["prompt_2"]), (1, whole))

    def test_an_answer_cut_off_is_refused_even_with_every_divider_there(self):
        with self.assertRaisesRegex(ValueError, "max_tokens"):
            self.run_node(self.TWO, reason="length", segments=2)

    def test_the_prompts_are_kept_until_something_the_llm_sees_changes(self):
        self.run_node(self.TWO, segments=2)
        out, chat = self.run_node(segments=2, megapixels=2.0, aspect_ratio="1:1")
        chat.assert_not_called()
        self.assertEqual(out["prompt_2"], self.SECOND)
        for change in ({"prompt": "a hare"}, {"llm_seed": 1}, {"duration": 30},
                       {"system": "Other."}, {"model": "qwen"}):
            _, chat = self.run_node(self.TWO, **{"segments": 2, **change})
            self.assertEqual(chat.call_count, 1, change)

    def test_the_answer_and_the_thinking_are_reported_on_every_run(self):
        for _ in range(2):  # The second time from the answer it kept.
            self.run_node("One.")
            self.assertEqual(self.said, {"answer": ["One."], "thinking": ["thought"]})
        self.assertTrue(ReferencePromptWriter.HAS_INTERMEDIATE_OUTPUT)

    def test_a_random_seed_asks_every_time(self):
        self.run_node("One.", llm_seed=-1)
        _, chat = self.run_node("One.", llm_seed=-1)
        self.assertEqual(chat.call_count, 1)

    def test_a_forgotten_music_line_is_put_back_as_none(self):
        body = "integrated_multimodal_description: [Shot 1] A fox.\n\noverall_soundscape: Wind."
        out, _ = self.run_node(body)
        self.assertEqual(out["prompt_1"], body + "\n\nnon_diegetic_music: N/A")
        with_music = body + "\n\n**non_diegetic_music:** A cello."
        out, _ = self.run_node(with_music, llm_seed=1)
        self.assertEqual(out["prompt_1"], with_music)
        # Not H3's format, so none of our business.
        out, _ = self.run_node("A fox runs.", llm_seed=2)
        self.assertEqual(out["prompt_1"], "A fox runs.")

    def test_the_llm_is_told_there_are_no_references(self):
        _, chat = self.run_node("One.")
        self.assertIn("There are no references.", chat.call_args.args[2])

    def test_nothing_to_work_from_is_refused(self):
        with self.assertRaisesRegex(ValueError, "nothing to write"):
            self.run_node(prompt="  ")


@unittest.skipUnless(CAN_DECODE, "needs Pillow, numpy and torch")
class TestTheMedia(WriterTestCase):
    def picture(self, name, size):
        from PIL import Image

        Image.new("RGB", size, (0, 0, 255)).save(os.path.join(self.root, name))
        return f"{self.key}/{name}"

    def test_the_llm_sees_what_comes_out_under_the_same_numbers(self):
        out, chat = self.run_node("One.", picture_1=self.picture("a.png", (64, 32)),
                                  picture_3=self.picture("c.png", (32, 32)),
                                  picture_2=self.picture("b.png", (16, 16)), use_picture_2=False)
        self.assertEqual(tuple(out["picture_1"].shape), (1, 32, 64, 3))
        self.assertIsNone(out["picture_2"])
        self.assertIsNotNone(out["picture_3"])
        # The stock node skips the empty one, and so numbers them the same way.
        self.assertEqual([(r["label"], r["name"]) for r in chat.call_args.kwargs["references"]],
                         [("<Picture 1>", "a.png"), ("<Picture 2>", "c.png")])
        self.assertIn("The references are: <Picture 1>, <Picture 2>.", chat.call_args.args[2])

    def test_it_says_which_media_it_sends_on(self):
        with mock.patch("comfyllama.nodes.segments._tell") as tell:
            self.run_node("One.", picture_1=self.picture("a.png", (64, 32)),
                          picture_2=self.picture("b.png", (16, 16)), use_picture_2=False)
            self.run_node("One.")
        said, nothing = (call.args[1] for call in tell.call_args_list)
        self.assertIn("Media sent on: <Picture 1> (a.png). Switched off: picture_2.", said)
        self.assertIn("Media sent on: none.", nothing)

    def test_a_clip_comes_out_and_its_first_frame_fills_picture_1(self):
        write_clip(os.path.join(self.root, "walk.mp4"), seconds=1.0, fps=24)
        out, _ = self.run_node("One.", video_2=f"{self.key}/walk.mp4")
        self.assertIsNone(out["video_1"])
        self.assertEqual(out["video_2"].shape[0], 24)
        self.assertEqual(out["picture_1"].shape[0], 1)

    def test_a_replaced_file_is_a_new_question(self):
        path = self.picture("a.png", (64, 32))
        self.run_node("One.", picture_1=path)
        self.picture("a.png", (32, 64))
        out, chat = self.run_node("Other.", picture_1=path)
        self.assertEqual((chat.call_count, out["prompt_1"]), (1, "Other."))

    def test_the_size_from_the_settings_or_from_picture_1(self):
        picture = self.picture("wide.png", (640, 320))
        out, _ = self.run_node("One.", picture_1=picture)
        self.assertEqual((out["width"], out["height"]), (1376, 768))
        out, _ = self.run_node("One.", picture_1=picture, size_from=SIZE_FROM_PICTURE_SIZE)
        self.assertEqual((out["width"], out["height"]), (640, 320))
        out, _ = self.run_node("One.", picture_1=picture, size_from=SIZE_FROM_PICTURE_SHAPE)
        self.assertEqual((out["width"], out["height"]), (1440, 736))
        out, _ = self.run_node("One.", size_from=SIZE_FROM_PICTURE_SIZE, aspect_ratio="1:1")
        self.assertEqual((out["width"], out["height"]), (1024, 1024))


if __name__ == "__main__":
    unittest.main()
