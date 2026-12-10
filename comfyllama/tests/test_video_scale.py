"""Scale Video, on real files made here with PyAV.

Skipped where PyAV is not installed; ComfyUI itself always has it.
"""

from __future__ import annotations

import os
import sys
import tempfile
import types
import unittest
from unittest import mock

# Importing test_nodes installs the ComfyUI stubs before comfyllama is loaded.
import test_nodes  # noqa: F401

try:
    import av
    import numpy as np
    HAVE_AV = True
except ImportError:  # pragma: no cover - ComfyUI always has PyAV
    HAVE_AV = False

from comfyllama.videoscale import ScaleError, even, fit


def make_clip(path, *, width=320, height=180, seconds=2.0, rate=24, rotation=0,
              audio=True, sample_rate=48000):
    """A clip whose left half is white, with a tone, optionally filmed 'on its side'."""
    with av.open(path, "w") as out:
        video = out.add_stream("libx264", rate=rate)
        video.width, video.height, video.pix_fmt = width, height, "yuv420p"
        if rotation:
            video.set_display_rotation(rotation)
        sound = out.add_stream("aac", rate=sample_rate, layout="stereo") if audio else None
        frames = int(round(seconds * rate))
        for index in range(frames):
            picture = np.zeros((height, width, 3), np.uint8)
            picture[:, : width // 2] = 255
            frame = av.VideoFrame.from_ndarray(picture, format="rgb24")
            frame.pts = index
            for packet in video.encode(frame):
                out.mux(packet)
        for packet in video.encode(None):
            out.mux(packet)
        if sound is not None:
            total = int(seconds * sample_rate)
            step = sound.codec_context.frame_size or 1024
            t = np.arange(total, dtype=np.float32) / sample_rate
            wave = (0.2 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
            for begin in range(0, total, step):
                chunk = np.stack([wave[begin:begin + step]] * 2)
                frame = av.AudioFrame.from_ndarray(np.ascontiguousarray(chunk), format="fltp",
                                                   layout="stereo")
                frame.sample_rate = sample_rate
                frame.pts = begin
                for packet in sound.encode(frame):
                    out.mux(packet)
            for packet in sound.encode(None):
                out.mux(packet)


def probe(path):
    with av.open(path) as container:
        video = container.streams.video[0]
        first = next(container.decode(video=0))
    with av.open(path) as container:
        frames = sum(1 for _ in container.decode(video=0))
    with av.open(path) as container:
        audio = container.streams.audio[0] if container.streams.audio else None
        samples = sum(frame.samples for frame in container.decode(audio=0)) if audio else 0
        rate = audio.codec_context.sample_rate if audio else 0
    return {
        "width": video.codec_context.width,
        "height": video.codec_context.height,
        "frames": frames,
        "audio_seconds": samples / rate if rate else 0.0,
        "first": first.to_ndarray(format="rgb24"),
        "rotation": first.rotation,
    }


class SizeTests(unittest.TestCase):
    def test_even_sizes(self):
        self.assertEqual(even(101), 102)
        self.assertEqual(even(99.4), 100)
        self.assertEqual(even(0.3), 2)

    def test_missing_side_keeps_the_shape(self):
        self.assertEqual(fit(1920, 1080, 0, 720), (1280, 720))
        self.assertEqual(fit(720, 1280, 360, 0), (360, 640))
        # 768x1376 to a short side of 432 is not whole: rounded to even.
        self.assertEqual(fit(768, 1376, 432, 0), (432, 774))
        self.assertEqual(fit(640, 480, 0, 0), (640, 480))

    def test_refuses_absurd_sizes(self):
        with self.assertRaises(ScaleError):
            fit(1920, 1080, 20000, 0)
        with self.assertRaises(ScaleError):
            fit(1920, 1080, 0, 4)


@unittest.skipUnless(HAVE_AV, "PyAV is not installed")
class ScaleClipTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)

    def path(self, name):
        return os.path.join(self.folder.name, name)

    def test_scales_the_whole_clip_with_its_sound(self):
        from comfyllama.videoscale import scale_clip
        make_clip(self.path("in.mp4"), seconds=2.0)
        size = scale_clip(self.path("in.mp4"), self.path("out.mp4"), height=90)
        self.assertEqual(size, (160, 90))
        result = probe(self.path("out.mp4"))
        self.assertEqual((result["width"], result["height"]), (160, 90))
        self.assertEqual(result["frames"], 48)
        self.assertAlmostEqual(result["audio_seconds"], 2.0, delta=0.06)

    def test_reads_only_the_trimmed_stretch(self):
        from comfyllama.videoscale import scale_clip
        make_clip(self.path("in.mp4"), seconds=3.0)
        scale_clip(self.path("in.mp4"), self.path("out.mp4"), width=160, start=1.0, duration=1.0)
        result = probe(self.path("out.mp4"))
        self.assertEqual(result["frames"], 24)
        # The sound is cut to the same second, to the sample (give or take the encoder).
        self.assertAlmostEqual(result["audio_seconds"], 1.0, delta=0.06)

    def test_a_clip_filmed_on_its_side_comes_out_upright(self):
        from comfyllama.videoscale import scale_clip
        make_clip(self.path("in.mp4"), rotation=90, audio=False)
        size = scale_clip(self.path("in.mp4"), self.path("out.mp4"), height=160)
        # Coded 320x180 and turned a quarter: a portrait picture, as a player shows it.
        self.assertEqual(size, (90, 160))
        result = probe(self.path("out.mp4"))
        self.assertEqual(result["rotation"], 0)
        # The white left half of the coded picture is the bottom once upright,
        # which is where ffmpeg's own autorotation puts it.
        self.assertLess(result["first"][:10].mean(), 30)
        self.assertGreater(result["first"][-10:].mean(), 225)

    def test_a_clip_without_sound(self):
        from comfyllama.videoscale import scale_clip
        make_clip(self.path("in.mp4"), audio=False)
        scale_clip(self.path("in.mp4"), self.path("out.mp4"), height=90)
        self.assertEqual(probe(self.path("out.mp4"))["audio_seconds"], 0.0)

    def test_a_window_past_the_end_says_so(self):
        from comfyllama.videoscale import scale_clip
        make_clip(self.path("in.mp4"), seconds=1.0)
        with self.assertRaises(ScaleError):
            scale_clip(self.path("in.mp4"), self.path("out.mp4"), height=90, start=5.0,
                       duration=1.0)


class FakeVideo:
    """What a Trim Video hands on: a file and a window."""

    def __init__(self, path, start=0.0, duration=0.0, crop=None):
        self.path, self.start, self.duration, self.crop = path, start, duration, crop

    def get_stream_source(self):
        return self.path

    def get_active_trim_window(self):
        return self.start, self.duration

    def get_active_crop_rect(self):
        return self.crop


@unittest.skipUnless(HAVE_AV, "PyAV is not installed")
class ScaleVideoNodeTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        import folder_paths
        patcher = mock.patch.object(folder_paths, "get_temp_directory",
                                    lambda: self.folder.name, create=True)
        patcher.start()
        self.addCleanup(patcher.stop)

        made = []

        class VideoFromFile:
            def __init__(self, path):
                self.path = path
                made.append(path)

        latest = types.ModuleType("comfy_api.latest")
        latest.InputImpl = types.SimpleNamespace(VideoFromFile=VideoFromFile)
        package = types.ModuleType("comfy_api")
        package.latest = latest
        modules = mock.patch.dict(sys.modules, {"comfy_api": package, "comfy_api.latest": latest})
        modules.start()
        self.addCleanup(modules.stop)
        self.made = made

    def test_follows_the_trim_and_hands_back_a_file(self):
        from comfyllama.nodes.video import ScaleVideo
        source = os.path.join(self.folder.name, "clip.mp4")
        make_clip(source, seconds=3.0)
        (video,) = ScaleVideo().scale(FakeVideo(source, start=1.0, duration=1.0), 0, 90, 23)
        self.assertTrue(video.path.endswith(".mp4"))
        result = probe(video.path)
        self.assertEqual((result["width"], result["height"]), (160, 90))
        self.assertEqual(result["frames"], 24)

    def test_the_same_request_twice_reuses_the_file(self):
        from comfyllama.nodes.video import ScaleVideo
        source = os.path.join(self.folder.name, "clip.mp4")
        make_clip(source, seconds=1.0, audio=False)
        (first,) = ScaleVideo().scale(FakeVideo(source), 0, 90, 23)
        stamp = os.stat(first.path).st_mtime_ns
        (second,) = ScaleVideo().scale(FakeVideo(source), 0, 90, 23)
        self.assertEqual(first.path, second.path)
        self.assertEqual(os.stat(second.path).st_mtime_ns, stamp)

    def test_refuses_to_ignore_a_crop(self):
        from comfyllama.nodes.video import ScaleVideo
        source = os.path.join(self.folder.name, "clip.mp4")
        make_clip(source, seconds=1.0, audio=False)
        with self.assertRaises(ScaleError):
            ScaleVideo().scale(FakeVideo(source, crop=(0, 0, 100, 100)), 0, 90, 23)


if __name__ == "__main__":
    unittest.main()
