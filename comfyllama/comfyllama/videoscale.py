"""Scaling a video one frame at a time.

ComfyUI's own way to resize a video is to take it apart into a batch of
frames, scale the batch and put it back together. Every frame is a float32
picture in memory while that happens — a minute of 1080p is about 36 GB — so
a long clip cannot be resized that way on an ordinary machine. Here the file
is decoded, scaled and encoded a frame at a time with FFmpeg's own filters
(through PyAV, which ComfyUI already depends on), and memory stays flat
however long the clip is.

Only the stretch asked for is read: `start` and `duration` are the window a
Trim Video node leaves on the clip, so a part of a long recording costs what
the part costs. The picture is turned upright first when the file says it
was filmed on its side, as ComfyUI does when it reads one, and the sound is
cut to the same window to the sample.

No ComfyUI imports: the node wraps this, and the tests run it on real files.
"""

from __future__ import annotations

import math
from fractions import Fraction
from typing import Any, List, Optional, Tuple

# The longest edge anything here will produce: past 8K is a mistake, not a video.
MAX_EDGE = 8192
# Below this an H.264 encoder has nothing to work with.
MIN_EDGE = 16

DEFAULT_CRF = 20
AUDIO_BIT_RATE = 160_000


class ScaleError(ValueError):
    """Something about the request or the file that scaling cannot get past."""


def even(value: float) -> int:
    """The nearest even whole number, never below 2: what 4:2:0 video needs.

    Halves round up, as JavaScript's Math.round does, so Latent and this agree
    on every size.
    """
    return max(2, int(math.floor(value / 2.0 + 0.5)) * 2)


def fit(width: int, height: int, target_width: int, target_height: int) -> Tuple[int, int]:
    """The size to scale to, with a missing side worked out from the shape.

    A side of 0 follows the other one, keeping the picture's shape; both 0
    keep the size it has. Either way the answer is even on both sides.
    """
    if width <= 0 or height <= 0:
        raise ScaleError("The video has no picture size.")
    if target_width <= 0 and target_height <= 0:
        return even(width), even(height)
    if target_width <= 0:
        target_width = target_height * width / height
    if target_height <= 0:
        target_height = target_width * height / width
    w, h = even(target_width), even(target_height)
    if max(w, h) > MAX_EDGE:
        raise ScaleError(f"{w}×{h} is larger than {MAX_EDGE} pixels on a side.")
    if min(w, h) < MIN_EDGE:
        raise ScaleError(f"{w}×{h} is too small to encode.")
    return w, h


def rotation_quadrant(frame: Any) -> int:
    """Quarter turns the file asks for, as ComfyUI reads them (0 to 3)."""
    rotation = getattr(frame, "rotation", 0) or 0
    return int(round(rotation // 90)) % 4


# What each quarter turn is in FFmpeg filters, as ComfyUI's transcoder has it.
_TURNS = {
    1: [("transpose", "cclock")],
    2: [("hflip", None), ("vflip", None)],
    3: [("transpose", "clock")],
}


def _filter_graph(av: Any, frame: Any, time_base: Any, turns: int,
                  width: int, height: int) -> Tuple[Any, Any]:
    """buffer → (turn upright) → scale → yuv420p → sink, for frames like `frame`."""
    graph = av.filter.Graph()
    source = graph.add_buffer(width=frame.width, height=frame.height,
                              format=frame.format.name, time_base=time_base)
    tail = source
    for name, args in _TURNS.get(turns, []):
        step = graph.add(name, args) if args else graph.add(name)
        tail.link_to(step)
        tail = step
    scale = graph.add("scale", f"{width}:{height}:flags=lanczos")
    tail.link_to(scale)
    pixels = graph.add("format", "yuv420p")
    scale.link_to(pixels)
    sink = graph.add("buffersink")
    pixels.link_to(sink)
    graph.configure()
    return source, sink


def _pull_all(av: Any, sink: Any) -> List[Any]:
    frames = []
    while True:
        try:
            frames.append(sink.pull())
        except (av.error.BlockingIOError, av.error.EOFError):
            return frames


def scale_clip(source: Any, target: str, *, width: int = 0, height: int = 0,
               start: float = 0.0, duration: float = 0.0, crf: int = DEFAULT_CRF,
               preset: str = "medium") -> Tuple[int, int]:
    """Write `source` (a path or a file object) to `target` as an MP4, scaled.

    `width` and `height` are the size of the upright picture, as a player
    shows it; 0 for one of them keeps the shape. `start` and `duration` are
    in seconds; a duration of 0 runs to the end. Returns the size written.
    """
    import av  # ComfyUI's own dependency; imported here so a bad install fails one node
    import numpy as np

    start = max(0.0, float(start or 0.0))
    duration = max(0.0, float(duration or 0.0))
    end = start + duration if duration > 0 else None

    with av.open(source) as container:
        video = next(iter(container.streams.video), None)
        if video is None:
            raise ScaleError("That file has no video in it.")
        audio = next(iter(container.streams.audio), None)
        video.thread_type = "AUTO"
        rate = video.average_rate or video.guessed_rate or Fraction(24)
        rate = Fraction(rate).limit_denominator(1001 * 1000)

        if start > 0:
            # Back to the keyframe before the window; frames before it are skipped below.
            container.seek(int(start * av.time_base), backward=True, any_frame=False)

        output = None
        out_video = out_audio = None
        graph = None
        size = (0, 0)
        frame_index = 0
        video_done = False
        audio_done = audio is None

        # Sound waits in one float32 buffer until the encoder wants a frame's worth.
        sound = None
        sound_rate = 0
        sound_layout = None
        sound_written = 0
        resampler = None

        def open_output(first_frame):
            nonlocal output, out_video, out_audio, graph, size, resampler
            nonlocal sound_rate, sound_layout
            turns = rotation_quadrant(first_frame)
            upright = ((first_frame.height, first_frame.width) if turns % 2
                       else (first_frame.width, first_frame.height))
            size = fit(upright[0], upright[1], int(width or 0), int(height or 0))
            graph = _filter_graph(av, first_frame, video.time_base, turns, *size)
            output = av.open(target, "w", format="mp4")
            out_video = output.add_stream("libx264", rate=rate)
            out_video.width, out_video.height = size
            out_video.pix_fmt = "yuv420p"
            out_video.options = {"crf": str(int(crf)), "preset": preset}
            out_video.codec_context.time_base = Fraction(1, 1) / rate
            if audio is not None:
                sound_rate = audio.codec_context.sample_rate or 48000
                channels = audio.codec_context.channels or 2
                sound_layout = "mono" if channels == 1 else "stereo"
                out_audio = output.add_stream("aac", rate=sound_rate, layout=sound_layout)
                out_audio.bit_rate = AUDIO_BIT_RATE
                resampler = av.AudioResampler(format="fltp", layout=sound_layout,
                                              rate=sound_rate)

        def write_video(frame):
            nonlocal frame_index
            frame.pts = frame_index
            frame.time_base = out_video.codec_context.time_base
            frame_index += 1
            for packet in out_video.encode(frame):
                output.mux(packet)

        def write_sound(final=False):
            nonlocal sound, sound_written
            if sound is None or out_audio is None:
                return
            size_wanted = out_audio.codec_context.frame_size or 1024
            while sound.shape[1] >= size_wanted or (final and sound.shape[1] > 0):
                take = min(size_wanted, sound.shape[1])
                chunk = np.ascontiguousarray(sound[:, :take])
                sound = sound[:, take:]
                frame = av.AudioFrame.from_ndarray(chunk, format="fltp", layout=sound_layout)
                frame.sample_rate = sound_rate
                frame.pts = sound_written
                frame.time_base = Fraction(1, sound_rate)
                sound_written += take
                for packet in out_audio.encode(frame):
                    output.mux(packet)

        pending_audio = []  # sound that arrives before the first picture opens the output

        def take_sound(frame):
            nonlocal sound, audio_done
            if frame.time is None:
                return
            converted = resampler.resample(frame) if resampler else []
            if not converted:
                return
            samples = np.concatenate([part.to_ndarray() for part in converted], axis=1)
            begins = float(frame.time)
            ends = begins + samples.shape[1] / float(sound_rate)
            if ends <= start:
                return
            if end is not None and begins >= end:
                audio_done = True
                return
            first = max(0, int(round((start - begins) * sound_rate)))
            last = samples.shape[1]
            if end is not None and ends > end:
                last = max(first, int(round((end - begins) * sound_rate)))
                audio_done = True
            samples = samples[:, first:last].astype(np.float32, copy=False)
            sound = samples if sound is None else np.concatenate([sound, samples], axis=1)
            write_sound()

        streams = [video] + ([audio] if audio is not None else [])
        half_frame = 0.5 / float(rate)
        for packet in container.demux(*streams):
            if video_done and audio_done:
                break
            for frame in packet.decode():
                if packet.stream is video:
                    if video_done or frame.time is None:
                        continue
                    if frame.time < start - half_frame:
                        continue
                    if end is not None and frame.time >= end - half_frame:
                        video_done = True
                        continue
                    if output is None:
                        open_output(frame)
                        for held in pending_audio:
                            take_sound(held)
                        pending_audio.clear()
                    graph[0].push(frame)
                    for scaled in _pull_all(av, graph[1]):
                        write_video(scaled)
                else:
                    if audio_done:
                        continue
                    if output is None:
                        pending_audio.append(frame)
                    else:
                        take_sound(frame)

        if output is None:
            raise ScaleError("No pictures in that stretch of the video.")

        graph[0].push(None)
        for scaled in _pull_all(av, graph[1]):
            write_video(scaled)
        for packet in out_video.encode(None):
            output.mux(packet)
        if out_audio is not None:
            if resampler is not None:
                tail = resampler.resample(None)
                if tail and not audio_done:
                    extra = np.concatenate([part.to_ndarray() for part in tail], axis=1)
                    sound = extra if sound is None else np.concatenate([sound, extra], axis=1)
            write_sound(final=True)
            for packet in out_audio.encode(None):
                output.mux(packet)
        output.close()
        return size

