"""Long H3 videos: every segment in one go, and saving without holding it all."""

import os
import sys
import tempfile
import types
import unittest
from unittest import mock

from test_browse import CAN_DECODE

from comfyllama.nodes.longvideo import (LongVideo, LongVideoConditioning, SaveLongVideo,
                                        decode_in_pieces, latent_pieces, on_grid,
                                        total_frames, write_video)
from comfyllama.nodes.segments import (MAX_SEGMENTS, ReferencePromptWriter, plan_timing,
                                       take_frames)


class TestTheSums(unittest.TestCase):
    def test_the_overlap_is_one_the_windows_can_have(self):
        self.assertEqual(on_grid(39, 362), 39)
        self.assertEqual(on_grid(30, 362), 39 if round(25 / 17) == 2 else 22)
        self.assertEqual(on_grid(0, 362), 5)
        self.assertEqual(on_grid(345, 56), 39)

    def test_every_length_the_writer_plans_is_one_h3_makes(self):
        for count in range(2, MAX_SEGMENTS + 1):
            timing = plan_timing(count * 13, count)
            frames = total_frames(count, timing.window, on_grid(39, timing.window))
            self.assertEqual(frames, take_frames(count, timing.window))
            self.assertEqual(frames % 17, 5)

    def test_the_pieces_meet_and_the_last_one_ends_it(self):
        for length in (2, 7, 12, 37, 42, 107, 1532):
            for chunks in (1, 4, 9):
                pieces = list(latent_pieces(length, chunks))
                self.assertEqual(pieces[0][0], 0)
                self.assertEqual(pieces[-1][1:], (length, True))
                for before, after in zip(pieces, pieces[1:]):
                    self.assertEqual(before[1], after[0] + 2)


class FakeNative:
    """H3's own node, as far as Long Video uses it."""
    calls = []

    @classmethod
    def execute(cls, **given):
        pictures = [given["vae"].encode(p) for p in given["ref_images"].values() if p]
        sounds = [given["audio_vae"].encode(a) for a in given["ref_audios"].values() if a]
        cls.calls.append({**given, "pictures": pictures, "sounds": sounds})
        return types.SimpleNamespace(
            result=([[given["prompt"], {"refs": pictures + sounds}]], {"frames": given["length"]}))


class CountingVae:
    audio_sample_rate = 32000

    def __init__(self):
        self.encoded = []

    def encode(self, what):
        self.encoded.append(what)
        return f"latent of {what}"


class TestEverySegmentAtOnce(unittest.TestCase):
    def setUp(self):
        FakeNative.calls = []
        fake = types.SimpleNamespace(
            NODE_CLASS_MAPPINGS={"MiniMaxH3ReferenceToVideo": FakeNative})
        stop = "comfyllama.nodes.longvideo._stop_if_cancelled"
        for patch in (mock.patch.dict(sys.modules, {"nodes": fake}), mock.patch(stop)):
            patch.start()
            self.addCleanup(patch.stop)

    def build(self, prompts, window=362):
        media = ["p1", None, "p3"] + [None] * 6 + ["v1", None, None] + ["s1", None, None] + [
            "a1", None, None]
        vae, audio_vae = CountingVae(), CountingVae()
        out = LongVideoConditioning().build(
            LongVideo(tuple(prompts), 640, 480, window, 39, tuple(media)), "clip", vae, audio_vae)
        return dict(zip(LongVideoConditioning.RETURN_NAMES, out)), vae, audio_vae

    def test_each_segment_gets_its_prompt_and_every_reference(self):
        out, vae, audio_vae = self.build([f"part {n}" for n in range(12)])
        self.assertEqual([c[0] for c in out["positive"]], [f"part {n}" for n in range(12)])
        for conditioning in out["positive"]:
            self.assertEqual(conditioning[1]["refs"],
                             ["latent of p1", "latent of p3", "latent of a1"])
        # The same references twelve times over are encoded once.
        self.assertEqual((vae.encoded, audio_vae.encoded), (["p1", "p3"], ["a1"]))
        call = FakeNative.calls[-1]
        self.assertEqual(call["ref_videos"]["ref_video_0"], "v1")
        self.assertEqual(call["ref_video_audios"]["ref_video_audio_0"], "s1")

    def test_the_length_counts_shared_frames_once(self):
        out, _, _ = self.build(["a"] * 12)
        self.assertEqual(out["frames"], 362 + 11 * 323)
        self.assertEqual(out["latent"], {"frames": out["frames"]})
        self.assertEqual((out["window_length"], out["window_overlap"]), (362, 39))

    def test_one_segment_is_one_window(self):
        out, _, _ = self.build(["a"], window=124)
        self.assertEqual((out["frames"], out["window_length"]), (124, 124))

    def test_an_old_comfyui_is_told_so(self):
        with mock.patch.dict(sys.modules, {"nodes": types.SimpleNamespace(
                NODE_CLASS_MAPPINGS={})}), self.assertRaisesRegex(ValueError, "0.48"):
            self.build(["a"])


class TestTheWritersSide(unittest.TestCase):
    def test_more_segments_than_outputs_need_the_long_video_wire(self):
        at = ReferencePromptWriter.RETURN_NAMES.index("long_video")
        graph = {"9": {"inputs": {"text": ["5", 0]}}}
        with self.assertRaisesRegex(ValueError, "Wire 'long_video'"):
            ReferencePromptWriter().write("x", 60, 6, unique_id="5", graph=graph)
        self.assertFalse(ReferencePromptWriter._is_wired(graph, "5", at))
        graph["10"] = {"inputs": {"long_video": ["5", at], "size": 3}}
        self.assertTrue(ReferencePromptWriter._is_wired(graph, "5", at))

    def test_the_older_outputs_stay_where_they_were(self):
        names = ReferencePromptWriter.RETURN_NAMES
        self.assertEqual(names[:5], ("prompt_1", "prompt_2", "prompt_3", "prompt_4", "width"))
        self.assertEqual(names[29:], ("multiple_segments", "segment_index", "long_video"))
        self.assertEqual(len(names), len(ReferencePromptWriter.RETURN_TYPES))


@unittest.skipUnless(CAN_DECODE, "needs Pillow, numpy, torch and PyAV")
class TestSaving(unittest.TestCase):
    @staticmethod
    def decode(latent):
        """H3's way: 17 frames per 5 latents, faded into the next over 5."""
        import torch

        def clip(at):
            level = latent[0, 0, at:at + 7].mean()
            return level + torch.arange(22.0).view(-1, 1, 1, 1).expand(22, 16, 32, 3) / 100

        chunks = (latent.shape[2] - 2) // 5
        out, tail = [], None
        for index in range(chunks):
            frames = clip(index * 5).clone()
            if tail is not None:
                fade = (torch.arange(5.0) / 5).view(-1, 1, 1, 1)
                frames[:5] = tail * (1 - fade) + frames[:5] * fade
            tail = frames[17:]
            out.append(frames[:17])
        return torch.cat(out + [tail])[None]

    def test_in_pieces_is_the_same_as_whole(self):
        import torch

        latent = torch.rand(1, 24, 47, 1, 2)
        whole = self.decode(latent)[0]
        for chunks in (1, 2, 4, 50):
            pieces = list(decode_in_pieces(self.decode, latent, chunks))
            self.assertTrue(torch.allclose(torch.cat(pieces), whole, atol=1e-5), chunks)
            self.assertLessEqual(max(len(piece) for piece in pieces), 17 * chunks + 5)

    def test_the_file_has_every_frame_and_the_whole_sound(self):
        import av
        import torch

        sound = {"waveform": torch.rand(1, 2, 32000 * 9) * 0.1, "sample_rate": 32000}
        with tempfile.TemporaryDirectory() as folder:
            target = os.path.join(folder, "out.mp4.part")
            count = write_video(target, (torch.rand(24, 32, 64, 3) for _ in range(6)), 64, 32,
                                sound=sound, metadata={"prompt": {"1": 2}})
            self.assertEqual(count, 144)
            with av.open(target, format="mp4") as clip:
                self.assertEqual(clip.metadata["prompt"], '{"1": 2}')
                video, audio = clip.streams.video[0], clip.streams.audio[0]
                self.assertEqual(video.frames, 144)
                # The sound was longer; it ends with the pictures.
                self.assertAlmostEqual(float(audio.duration * audio.time_base), 6.0, delta=0.1)

    def test_a_cancelled_video_leaves_nothing_behind(self):
        import torch

        with tempfile.TemporaryDirectory() as folder:
            paths = types.SimpleNamespace(
                get_output_directory=lambda: folder,
                get_save_image_path=lambda *a: (folder, "long", 1, "", "long"))
            cli = types.SimpleNamespace(args=types.SimpleNamespace(disable_metadata=True))
            utils = types.SimpleNamespace(ProgressBar=lambda total: mock.Mock())
            comfy = types.SimpleNamespace(utils=utils, cli_args=cli)
            modules = {"folder_paths": paths, "comfy": comfy, "comfy.utils": utils,
                       "comfy.cli_args": cli}
            vae = types.SimpleNamespace(decode=self.decode)
            samples = {"samples": torch.rand(1, 24, 47, 1, 2)}
            stop = "comfyllama.nodes.longvideo._stop_if_cancelled"
            with mock.patch.dict(sys.modules, modules):
                with mock.patch(stop, side_effect=KeyboardInterrupt), \
                        self.assertRaises(KeyboardInterrupt):
                    SaveLongVideo().save(samples, vae)
                self.assertEqual(os.listdir(folder), [])
                with mock.patch(stop):
                    out = SaveLongVideo().save(samples, vae)
            self.assertEqual(os.listdir(folder), ["long_00001_.mp4"])
            self.assertEqual(out["ui"]["images"][0]["filename"], "long_00001_.mp4")


if __name__ == "__main__":
    unittest.main()
