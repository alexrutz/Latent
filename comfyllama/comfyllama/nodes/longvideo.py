"""Long videos with MiniMax H3: many segments in, one file out.

Two things stop a long take, and neither is the sampler, which works on one
window at a time however long the whole is.

The wiring: every segment has a prompt of its own, and with a node, a switch
and a combine for each, four is where a workflow stops being readable.
`LongVideoConditioning` takes all of them at once from the Prompt Writer.

The memory: decoding hands out every frame as 32-bit floats, some 18 GB for a
minute at one megapixel, before the first of them is written. H3's decoder
itself works in short pieces that only touch at their edges, so
`SaveLongVideo` decodes a few seconds, writes them, and forgets them.
"""

from __future__ import annotations

import json
import math
import os
from fractions import Fraction
from typing import Any, Callable, Dict, Iterator, List, NamedTuple, Optional, Sequence, Tuple

from .refpicker import CATEGORY_MINIMAX, MAX_AUDIOS, MAX_PICTURES, MAX_VIDEOS, TARGET_FPS

LONG_VIDEO_TYPE = "COMFYLLAMA_LONG_VIDEO"

#: H3's decoder makes 17 frames of every 5 latents, and needs the next 2 latents
#: to finish them: those give 5 more frames, faded into the piece that follows.
CHUNK_LATENTS, NEXT_LATENTS = 5, 2
CHUNK_FRAMES, SHARED_FRAMES = 17, 5

PRESETS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium",
           "slow", "slower", "veryslow"]


class LongVideo(NamedTuple):
    """What the Prompt Writer knows about a video, for the node that builds it."""
    prompts: Tuple[str, ...]
    width: int
    height: int
    window: int
    """Frames in one segment."""
    overlap: int
    """Frames two neighbouring segments share."""
    media: Tuple[Any, ...]
    """Pictures, videos, the videos' sound, sounds: the picker's own order."""


def on_grid(overlap: int, window: int) -> int:
    """The overlap H3's windows can have: 5 frames plus a multiple of 17.

    At least 5, because the windows continue each other through it, and always
    leaving a segment 17 frames of its own.
    """
    snapped = 5 + 17 * max(0, round((int(overlap) - 5) / 17))
    return max(5, min(snapped, window - 17))


def total_frames(count: int, window: int, overlap: int) -> int:
    return window + (count - 1) * (window - overlap)


class _Remembering:
    """A VAE that encodes each reference once and hands the result out again.

    H3's own node encodes every reference each time it runs, and it runs once a
    segment with the same ones in the same order.
    """

    def __init__(self, vae: Any):
        self._vae, self._made, self._at = vae, [], 0

    def __getattr__(self, name: str) -> Any:
        return getattr(self._vae, name)

    def start_over(self) -> None:
        self._at = 0

    def encode(self, *args, **kwargs) -> Any:
        if self._at == len(self._made):
            self._made.append(self._vae.encode(*args, **kwargs))
        self._at += 1
        return self._made[self._at - 1]


def _numbered(prefix: str, values: Sequence[Any]) -> Dict[str, Any]:
    return {f"{prefix}{index}": value for index, value in enumerate(values)}


def _stop_if_cancelled() -> None:
    import comfy.model_management

    comfy.model_management.throw_exception_if_processing_interrupted()


class LongVideoConditioning:
    """Every segment of a long H3 video, ready for the sampler."""

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        return {
            "required": {
                "long_video": (LONG_VIDEO_TYPE, {
                    "tooltip": "From the Prompt Writer: the prompts, the size, the "
                               "length and every reference, in one wire.",
                }),
                "clip": ("CLIP", {"tooltip": "H3's text encoder."}),
                "vae": ("VAE", {"tooltip": "H3's video VAE."}),
                "audio_vae": ("VAE", {"tooltip": "H3's audio VAE."}),
                "ref_image_size": (["match", "max"], {
                    "default": "match",
                    "tooltip": "'match' scales reference pictures down to the size of "
                               "the video. 'max' keeps more of them, for a closer "
                               "likeness, and can be several times slower.",
                }),
            },
        }

    RETURN_TYPES = ("CONDITIONING", "LATENT", "INT", "INT", "INT", "INT", "INT")
    RETURN_NAMES = ("positive", "latent", "width", "height",
                    "window_length", "window_overlap", "frames")
    FUNCTION = "build"
    CATEGORY = CATEGORY_MINIMAX
    DESCRIPTION = (
        "Turns the Prompt Writer's 'long_video' into what H3 samples: one prompt per "
        "segment, with every reference in each, and an empty video of the whole "
        "length. Wire window_length and window_overlap into MiniMax H3 Context "
        "Windows, with split_conds_to_windows on, so that each segment gets its own "
        "prompt. One segment works too."
    )

    def build(self, long_video: LongVideo, clip: Any, vae: Any, audio_vae: Any,
              ref_image_size: str = "match"):
        import nodes

        native = nodes.NODE_CLASS_MAPPINGS.get("MiniMaxH3ReferenceToVideo")
        if native is None:
            raise ValueError("This ComfyUI has no MiniMax H3 Reference to Video node. "
                             "Long videos need ComfyUI 0.48 or newer.")

        count = len(long_video.prompts)
        overlap = on_grid(long_video.overlap, long_video.window) if count > 1 else 0
        frames = total_frames(count, long_video.window, overlap)
        videos_at = MAX_PICTURES
        sound_at = videos_at + MAX_VIDEOS
        audio_at = sound_at + MAX_VIDEOS
        media = long_video.media
        vae, audio_vae = _Remembering(vae), _Remembering(audio_vae)

        positive: List[Any] = []
        latent = None
        for prompt in long_video.prompts:
            _stop_if_cancelled()
            vae.start_over()
            audio_vae.start_over()
            made = native.execute(
                clip=clip, vae=vae, audio_vae=audio_vae, prompt=prompt,
                width=long_video.width, height=long_video.height, length=frames,
                ref_image_size=ref_image_size,
                ref_images=_numbered("ref_image_", media[:videos_at]),
                ref_videos=_numbered("ref_video_", media[videos_at:sound_at]),
                ref_video_audios=_numbered("ref_video_audio_", media[sound_at:audio_at]),
                ref_audios=_numbered("ref_audio_", media[audio_at:audio_at + MAX_AUDIOS]),
            )
            conditioning, empty = made.result[:2]
            # One after the other, which is what Conditioning (Combine) does and
            # what the windows hand out by position.
            positive += conditioning
            latent = latent or empty

        # The windows need 22 frames at the least; a shorter video is one window.
        return (positive, latent, long_video.width, long_video.height,
                max(22, long_video.window), max(5, overlap), frames)


# --- saving ------------------------------------------------------------------

def latent_pieces(length: int, chunks: int) -> Iterator[Tuple[int, int, bool]]:
    """Where to cut `length` latents: (from, to, whether it is the last)."""
    step = CHUNK_LATENTS * max(1, chunks)
    start = 0
    while start + step + NEXT_LATENTS < length:
        yield start, start + step + NEXT_LATENTS, False
        start += step
    yield start, length, True


def decode_in_pieces(decode: Callable[[Any], Any], latent: Any,
                     chunks: int) -> Iterator[Any]:
    """The frames of `latent`, [T, H, W, C], a few seconds at a time.

    The same frames as decoding it whole: the fade between two pieces is the one
    the decoder itself makes between its own.
    """
    import torch

    tail = None
    for start, stop, last in latent_pieces(latent.shape[2], chunks):
        frames = decode(latent[:, :, start:stop])
        frames = frames.reshape(-1, *frames.shape[-3:])
        if tail is not None:
            fade = (torch.arange(SHARED_FRAMES, dtype=frames.dtype, device=frames.device)
                    / SHARED_FRAMES).view(-1, 1, 1, 1)
            frames[:SHARED_FRAMES] = tail * (1 - fade) + frames[:SHARED_FRAMES] * fade
        if last:
            yield frames
            return
        keep = CHUNK_FRAMES * max(1, chunks)
        tail = frames[keep:keep + SHARED_FRAMES].clone()
        yield frames[:keep]


def write_video(target: str, pieces: Iterator[Any], width: int, height: int, *,
                sound: Optional[Dict[str, Any]] = None, fps: float = TARGET_FPS,
                crf: int = 18, preset: str = "medium",
                metadata: Optional[Dict[str, Any]] = None,
                wrote: Callable[[int], None] = lambda count: None) -> int:
    """Encode `pieces` as they come. Returns how many frames were written."""
    import av
    import numpy as np

    rate = Fraction(round(fps * 1000), 1000)
    options = {"movflags": "use_metadata_tags+faststart"}
    with av.open(target, "w", format="mp4", options=options) as output:
        for key, value in (metadata or {}).items():
            output.metadata[key] = json.dumps(value)
        video = output.add_stream("libx264", rate=rate)
        video.width, video.height, video.pix_fmt = width, height, "yuv420p"
        video.options = {"crf": str(int(crf)), "preset": preset}
        context = video.codec_context
        # Rec. 709, said and meant: unlabelled, players guess the colours.
        context.color_primaries = context.color_trc = context.colorspace = 1
        context.color_range = 1

        wave = stream = None
        sound_rate = sound_at = 0
        if sound is not None:
            sound_rate = int(sound["sample_rate"])
            wave = sound["waveform"][0].float().cpu().numpy()[:2]
            layout = "mono" if wave.shape[0] == 1 else "stereo"
            stream = output.add_stream("aac", rate=sound_rate, layout=layout)
            stream.bit_rate = 192_000

        def write_sound(upto: int) -> None:
            # Beside the pictures rather than after them, or the file holds back
            # every packet of one until the other arrives.
            nonlocal sound_at
            upto = min(upto, wave.shape[1])
            while sound_at < upto:
                part = np.ascontiguousarray(wave[:, sound_at:min(sound_at + 1024, upto)])
                frame = av.AudioFrame.from_ndarray(part, format="fltp", layout=layout)
                frame.sample_rate, frame.pts = sound_rate, sound_at
                frame.time_base = Fraction(1, sound_rate)
                sound_at += part.shape[1]
                output.mux(stream.encode(frame))

        count = 0
        for piece in pieces:
            pixels = (piece[..., :3] * 255).round().clamp(0, 255).byte().cpu().numpy()
            for picture in pixels:
                frame = av.VideoFrame.from_ndarray(picture, format="rgb24")
                frame = frame.reformat(format="yuv420p", dst_colorspace=1)
                frame.pts, frame.time_base = count, 1 / rate
                count += 1
                output.mux(video.encode(frame))
            if stream is not None:
                # Whole encoder frames only; the rest waits for the next piece.
                write_sound(int(count / rate * sound_rate) // 1024 * 1024)
            wrote(count)
        if stream is not None:
            write_sound(math.ceil(count / rate * sound_rate))
            output.mux(stream.encode(None))
        output.mux(video.encode(None))
    return count


class SaveLongVideo:
    """Decode and save an H3 video a few seconds at a time."""

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        return {
            "required": {
                "samples": ("LATENT", {
                    "tooltip": "The finished video, still as a latent: in place of VAE "
                               "Decode, not after it.",
                }),
                "vae": ("VAE", {"tooltip": "H3's video VAE."}),
                "filename_prefix": ("STRING", {"default": "video/long"}),
                "crf": ("INT", {
                    "default": 18, "min": 0, "max": 51,
                    "tooltip": "H.264 quality: lower is better and larger. 18 looks "
                               "like the source, 23 is the usual default.",
                }),
                "preset": (PRESETS, {
                    "default": "medium",
                    "tooltip": "Slower makes a smaller file of the same quality.",
                }),
                "seconds_at_once": ("INT", {
                    "default": 3, "min": 1, "max": 30,
                    "tooltip": "How much of the video is held in memory at a time. "
                               "The result is the same whatever it is; lower needs "
                               "less RAM. Three seconds at one megapixel are about "
                               "1 GB.",
                }),
            },
            "optional": {
                "audio": ("AUDIO", {"tooltip": "The sound, from VAE Decode Audio."}),
            },
            "hidden": {"graph": "PROMPT", "extra_pnginfo": "EXTRA_PNGINFO"},
        }

    RETURN_TYPES = ()
    FUNCTION = "save"
    OUTPUT_NODE = True
    CATEGORY = CATEGORY_MINIMAX
    DESCRIPTION = (
        "Decodes a MiniMax H3 video and writes it to an MP4 a few seconds at a time, so "
        "that a video of any length fits in memory. In place of VAE Decode and Save "
        "Video, which hold every frame at once."
    )

    def save(self, samples: Dict[str, Any], vae: Any, filename_prefix: str = "video/long",
             crf: int = 18, preset: str = "medium", seconds_at_once: int = 3,
             audio: Any = None, graph: Any = None, extra_pnginfo: Any = None):
        import comfy.utils
        import folder_paths
        from comfy.cli_args import args

        latent = samples["samples"]
        if getattr(latent, "is_nested", False):
            latent = latent.unbind()[0]  # video and sound in one: the video
        if latent.ndim != 5 or latent.shape[1] != 24:
            raise ValueError("Save Long Video takes MiniMax H3 videos only. For others, "
                             "use VAE Decode and Save Video.")

        height, width = latent.shape[3] * 16, latent.shape[4] * 16
        folder, name, counter, subfolder, _ = folder_paths.get_save_image_path(
            filename_prefix, folder_paths.get_output_directory(), width, height)
        file = f"{name}_{counter:05}_.mp4"
        target = os.path.join(folder, file)
        partial = f"{target}.part"

        metadata = None
        if not args.disable_metadata:
            metadata = {**(extra_pnginfo or {}), **({"prompt": graph} if graph else {})}

        frames = max(1, (latent.shape[2] - 2) // CHUNK_LATENTS * CHUNK_FRAMES + SHARED_FRAMES)
        bar = comfy.utils.ProgressBar(frames)

        def wrote(count: int) -> None:
            bar.update_absolute(count, frames)
            _stop_if_cancelled()

        chunks = max(1, round(seconds_at_once * TARGET_FPS / CHUNK_FRAMES))
        try:
            count = write_video(
                partial, decode_in_pieces(vae.decode, latent, chunks), width, height,
                sound=audio, crf=crf, preset=preset, metadata=metadata, wrote=wrote)
            os.replace(partial, target)
        finally:
            # Cancelled or failed half way: half a video is not left behind.
            if os.path.exists(partial):
                os.remove(partial)
        print(f"[comfyllama] Saved {count / TARGET_FPS:.1f} s of video to {target}")
        saved = {"filename": file, "subfolder": subfolder, "type": "output"}
        return {"ui": {"images": [saved], "animated": (True,)}}
