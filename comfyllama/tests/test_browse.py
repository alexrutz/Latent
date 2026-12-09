"""The folder browser, and mostly the boundary around it.

`browse.py` decides what an HTTP route on a ComfyUI server will open. Whatever
it allows, anybody who can reach that server can read — so most of what is here
is the same question asked several ways: can a request name a path outside the
folders the server was configured with?

The listing tests are the other half: sorting and filtering are what make the
thing usable on a real output directory, and they are pure functions of a
directory tree, which is the easiest kind of thing to be sure about.
"""

from __future__ import annotations

import os
import shutil
import tempfile
import time
import unittest

# Importing test_nodes installs the ComfyUI stubs before comfyllama is loaded.
from test_nodes import HAVE_IMAGING

from comfyllama import browse

try:
    import torch  # noqa: F401

    HAVE_TORCH = True
except ImportError:
    HAVE_TORCH = False

# Decoding a picture needs all three: Pillow to read it, numpy to turn it into
# an array, torch to hand ComfyUI the tensor it expects. Everything else in
# here — the boundary, the listing — is stdlib, which is the point.
CAN_DECODE = HAVE_IMAGING and HAVE_TORCH


class BrowseTestCase(unittest.TestCase):
    """A tree to look at, and only that tree allowed."""

    def setUp(self) -> None:
        self.tmp = tempfile.mkdtemp(prefix="comfyllama-browse-")
        self.root = os.path.join(self.tmp, "outputs")
        self.outside = os.path.join(self.tmp, "private")
        os.makedirs(os.path.join(self.root, "monday"))
        os.makedirs(os.path.join(self.root, "tuesday", "portraits"))
        os.makedirs(self.outside)

        self.write(self.root, "alpha.png", size=300)
        self.write(self.root, "beta.jpg", size=100)
        self.write(self.root, "notes.txt", size=10)
        self.write(os.path.join(self.root, "monday"), "gamma.png", size=200)
        self.write(os.path.join(self.root, "tuesday", "portraits"), "delta.webp", size=50)
        self.write(self.outside, "secret.png", size=10)

        self._previous = os.environ.get(browse.ROOTS_ENV)
        os.environ[browse.ROOTS_ENV] = self.root

    def tearDown(self) -> None:
        if self._previous is None:
            os.environ.pop(browse.ROOTS_ENV, None)
        else:
            os.environ[browse.ROOTS_ENV] = self._previous
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, folder: str, name: str, *, size: int = 1) -> str:
        path = os.path.join(folder, name)
        with open(path, "wb") as handle:
            handle.write(b"x" * size)
        return path

    @property
    def key(self) -> str:
        keys = list(browse.allowed_roots())
        self.assertTrue(keys, "the test root should be allowed")
        return keys[0]


class TestWhichFoldersAreAllowed(BrowseTestCase):
    def test_the_environment_names_them_and_nothing_else_does(self):
        self.assertEqual(list(browse.allowed_roots().values()),
                         [os.path.realpath(self.root)])

        # With the variable gone, so is the root. There is no default that
        # quietly keeps a folder reachable after it was un-configured.
        os.environ.pop(browse.ROOTS_ENV)
        self.assertEqual(browse.allowed_roots(), {})

    def test_a_folder_that_does_not_exist_is_not_offered(self):
        os.environ[browse.ROOTS_ENV] = os.path.join(self.tmp, "nowhere")
        self.assertEqual(browse.allowed_roots(), {})

    def test_two_folders_with_the_same_name_stay_separate(self):
        """Otherwise the second silently shadows the first."""
        other = os.path.join(self.tmp, "elsewhere", "outputs")
        os.makedirs(other)
        os.environ[browse.ROOTS_ENV] = os.pathsep.join([self.root, other])

        roots = browse.allowed_roots()
        self.assertEqual(len(roots), 2)
        self.assertEqual(len(set(roots.values())), 2)

    def test_the_same_folder_twice_is_one_root(self):
        os.environ[browse.ROOTS_ENV] = os.pathsep.join([self.root, self.root])
        self.assertEqual(len(browse.allowed_roots()), 1)


class TestNothingEscapesARoot(BrowseTestCase):
    """The reason this module exists as its own file."""

    def test_a_relative_path_inside_resolves(self):
        self.assertEqual(
            browse.resolve(self.key, "monday/gamma.png"),
            os.path.join(os.path.realpath(self.root), "monday", "gamma.png"),
        )

    def test_dot_dot_cannot_climb_out(self):
        for attempt in ("../private/secret.png",
                        "monday/../../private/secret.png",
                        "../../etc/passwd"):
            with self.subTest(path=attempt):
                with self.assertRaises(browse.BrowseError):
                    browse.resolve(self.key, attempt)

    def test_an_absolute_path_does_not_replace_the_root(self):
        """`os.path.join` discards the root when the second half is absolute."""
        with self.assertRaises(browse.BrowseError):
            browse.resolve(self.key, os.path.join(self.outside, "secret.png"))
        with self.assertRaises(browse.BrowseError):
            browse.resolve(self.key, "/etc/passwd")

    @unittest.skipUnless(hasattr(os, "symlink"), "symlinks are required")
    def test_a_symlink_pointing_out_is_refused(self):
        """The case a textual check for `..` cannot see."""
        link = os.path.join(self.root, "escape")
        try:
            os.symlink(self.outside, link)
        except (OSError, NotImplementedError):
            self.skipTest("this platform will not create symlinks")

        with self.assertRaises(browse.BrowseError):
            browse.resolve(self.key, "escape/secret.png")

    def test_a_sibling_folder_with_the_root_as_a_prefix_is_outside(self):
        """`startswith` says yes to this; `commonpath` does not."""
        sibling = self.root + "-private"
        os.makedirs(sibling)
        self.write(sibling, "secret.png")
        with self.assertRaises(browse.BrowseError):
            browse.resolve(self.key, os.path.join(sibling, "secret.png"))

    def test_an_unknown_root_is_refused(self):
        with self.assertRaises(browse.BrowseError):
            browse.resolve("not-a-root", "alpha.png")

    def test_a_missing_file_is_refused_rather_than_returned(self):
        with self.assertRaises(browse.BrowseError):
            browse.resolve(self.key, "monday/nothing.png")


class TestTheStoredReference(BrowseTestCase):
    def test_a_reference_carries_its_root(self):
        self.assertEqual(browse.split_reference(f"{self.key}/monday/gamma.png"),
                         (self.key, "monday/gamma.png"))

    def test_backslashes_are_read_as_separators(self):
        """A path copied out of a Windows file manager."""
        self.assertEqual(
            browse.split_reference(f"{self.key}\\monday\\gamma.png"),
            (self.key, "monday/gamma.png"),
        )

    def test_an_empty_or_rootless_reference_says_what_to_do(self):
        for attempt in ("", "   ", "output"):
            with self.subTest(reference=attempt):
                with self.assertRaises(browse.BrowseError) as ctx:
                    browse.split_reference(attempt)
                self.assertIn("browser", str(ctx.exception))

    def test_resolving_a_reference_refuses_a_folder(self):
        with self.assertRaises(browse.BrowseError):
            browse.resolve_reference(f"{self.key}/monday")


class TestListing(BrowseTestCase):
    def test_folders_and_files_are_kept_apart(self):
        listing = browse.list_folder(self.key)
        self.assertEqual([entry["name"] for entry in listing["folders"]],
                         ["monday", "tuesday"])
        self.assertEqual({entry["name"] for entry in listing["files"]},
                         {"alpha.png", "beta.jpg"})

    def test_only_pictures_are_listed(self):
        names = {entry["name"] for entry in browse.list_folder(self.key)["files"]}
        self.assertNotIn("notes.txt", names)

    def test_a_flat_listing_stops_at_the_folder(self):
        listing = browse.list_folder(self.key)
        self.assertNotIn("gamma.png", {entry["name"] for entry in listing["files"]})

    def test_recursion_finds_what_is_underneath(self):
        listing = browse.list_folder(self.key, recursive=True)
        self.assertEqual(
            {entry["path"] for entry in listing["files"]},
            {"alpha.png", "beta.jpg", "monday/gamma.png",
             "tuesday/portraits/delta.webp"},
        )
        # Still only the folders one level down: those are the navigation.
        self.assertEqual([entry["name"] for entry in listing["folders"]],
                         ["monday", "tuesday"])

    def test_sorting_by_size_and_name(self):
        by_size = browse.list_folder(self.key, recursive=True, sort="size", order="desc")
        self.assertEqual([entry["name"] for entry in by_size["files"]][0], "alpha.png")

        by_name = browse.list_folder(self.key, recursive=True, sort="name", order="asc")
        self.assertEqual([entry["name"] for entry in by_name["files"]],
                         ["alpha.png", "beta.jpg", "delta.webp", "gamma.png"])

    def test_sorting_by_date_is_the_default_and_is_newest_first(self):
        newest = self.write(self.root, "zulu.png")
        os.utime(newest, (time.time() + 60, time.time() + 60))
        listing = browse.list_folder(self.key)
        self.assertEqual(listing["files"][0]["name"], "zulu.png")

    def test_the_filter_is_a_case_insensitive_substring(self):
        listing = browse.list_folder(self.key, recursive=True, query="AMM")
        self.assertEqual([entry["name"] for entry in listing["files"]], ["gamma.png"])

    def test_the_filter_reaches_folders_too(self):
        listing = browse.list_folder(self.key, query="mon")
        self.assertEqual([entry["name"] for entry in listing["folders"]], ["monday"])

    def test_a_listing_is_capped_and_says_so(self):
        listing = browse.list_folder(self.key, recursive=True, limit=2)
        self.assertEqual(len(listing["files"]), 2)
        self.assertTrue(listing["truncated"])
        self.assertGreater(listing["total"], 2)

    def test_a_capped_search_still_reaches_the_last_folder(self):
        """The walk stopped at the cap before the search ran, in folder order.

        So a search for something in a later folder found nothing, and said
        nothing was cut short.
        """
        listing = browse.list_folder(self.key, recursive=True, query="delta", limit=1)
        self.assertEqual([entry["name"] for entry in listing["files"]], ["delta.webp"])
        self.assertFalse(listing["truncated"])

    def test_newest_first_looks_at_the_whole_tree_before_the_cap(self):
        newest = os.path.join(self.root, "tuesday", "portraits", "delta.webp")
        os.utime(newest, (time.time() + 60, time.time() + 60))
        listing = browse.list_folder(self.key, recursive=True, limit=1)
        self.assertEqual(listing["files"][0]["name"], "delta.webp")
        self.assertTrue(listing["truncated"])

    def test_an_uncapped_listing_does_not_claim_to_be_cut_short(self):
        listing = browse.list_folder(self.key, recursive=True)
        self.assertFalse(listing["truncated"])

    def test_a_nonsense_sort_falls_back_rather_than_failing(self):
        """The query string comes off the wire; it is not a promise."""
        nonsense = browse.list_folder(self.key, sort="colour", order="sideways")
        default = browse.list_folder(self.key)
        self.assertEqual([entry["name"] for entry in nonsense["files"]],
                         [entry["name"] for entry in default["files"]])

    def test_listing_a_file_is_refused(self):
        with self.assertRaises(browse.BrowseError):
            browse.list_folder(self.key, "alpha.png")

    def test_the_path_comes_back_relative_to_the_root(self):
        listing = browse.list_folder(self.key, "tuesday/portraits")
        self.assertEqual(listing["path"], "tuesday/portraits")
        self.assertEqual(browse.list_folder(self.key)["path"], "")

    @unittest.skipUnless(hasattr(os, "symlink"), "symlinks are required")
    def test_a_symlinked_folder_is_not_walked_into(self):
        """Otherwise a link back up the tree makes the walk loop."""
        try:
            os.symlink(self.root, os.path.join(self.root, "monday", "loop"))
        except (OSError, NotImplementedError):
            self.skipTest("this platform will not create symlinks")

        listing = browse.list_folder(self.key, recursive=True)
        self.assertEqual(
            {entry["path"] for entry in listing["files"]},
            {"alpha.png", "beta.jpg", "monday/gamma.png",
             "tuesday/portraits/delta.webp"},
        )


class TestTheNode(BrowseTestCase):
    """What the node does with a reference, short of decoding pixels."""

    def test_an_unset_path_is_refused_before_the_queue(self):
        from comfyllama.nodes.browser import LoadImageFromFolder

        result = LoadImageFromFolder.VALIDATE_INPUTS(image="")
        self.assertIsInstance(result, str)
        self.assertIn("browser", result)

    def test_a_path_outside_a_root_is_refused_before_the_queue(self):
        from comfyllama.nodes.browser import LoadImageFromFolder

        result = LoadImageFromFolder.VALIDATE_INPUTS(
            image=f"{self.key}/../private/secret.png")
        self.assertIsInstance(result, str)

    def test_a_real_picture_validates(self):
        from comfyllama.nodes.browser import LoadImageFromFolder

        self.assertIs(
            LoadImageFromFolder.VALIDATE_INPUTS(image=f"{self.key}/alpha.png"), True)

    def test_the_cache_key_changes_when_the_file_does(self):
        """Or a replaced render keeps showing the one it replaced."""
        from comfyllama.nodes.browser import LoadImageFromFolder

        reference = f"{self.key}/alpha.png"
        before = LoadImageFromFolder.IS_CHANGED(image=reference)
        self.write(self.root, "alpha.png", size=999)
        self.assertNotEqual(before, LoadImageFromFolder.IS_CHANGED(image=reference))

    def test_an_unreachable_path_does_not_raise_from_is_changed(self):
        """ComfyUI calls it while building the prompt; `load` is where it fails."""
        from comfyllama.nodes.browser import LoadImageFromFolder

        self.assertIsNotNone(LoadImageFromFolder.IS_CHANGED(image="nope/nope.png"))

    @unittest.skipUnless(CAN_DECODE, "Pillow, numpy and torch are required")
    def test_loading_a_real_picture_gives_an_image_and_a_mask(self):
        from PIL import Image

        from comfyllama.nodes.browser import LoadImageFromFolder

        path = os.path.join(self.root, "real.png")
        Image.new("RGB", (8, 4), (255, 0, 0)).save(path)

        image, mask, name = LoadImageFromFolder().load(image=f"{self.key}/real.png")
        # [B, H, W, C], which is the shape every other node here expects.
        self.assertEqual(tuple(image.shape), (1, 4, 8, 3))
        self.assertEqual(tuple(mask.shape), (1, 4, 8))
        # Opaque, so nothing is masked.
        self.assertEqual(float(mask.abs().sum()), 0.0)
        # Without the extension: this is for a filename_prefix.
        self.assertEqual(name, "real")

    @unittest.skipUnless(CAN_DECODE, "Pillow, numpy and torch are required")
    def test_transparency_becomes_the_mask(self):
        from PIL import Image

        from comfyllama.nodes.browser import LoadImageFromFolder

        path = os.path.join(self.root, "clear.png")
        Image.new("RGBA", (4, 4), (0, 0, 0, 0)).save(path)

        _, mask, _ = LoadImageFromFolder().load(image=f"{self.key}/clear.png")
        # Fully transparent is fully masked — the inverse of the alpha.
        self.assertEqual(float(mask.min()), 1.0)


if __name__ == "__main__":
    unittest.main()


class TestMediaKinds(BrowseTestCase):
    """A slot only sees the files it could actually use.

    Offering everything everywhere is how somebody picks an mp3 for a picture
    slot and learns about it from a decode error three nodes later.
    """

    def setUp(self) -> None:
        super().setUp()
        self.write(self.root, "clip.mp4", size=40)
        self.write(self.root, "song.wav", size=30)
        self.write(self.root, "readme.md", size=5)

    def names(self, kind):
        return {entry["name"] for entry in browse.list_folder(self.key, kind=kind)["files"]}

    def test_pictures_by_default(self):
        self.assertEqual(self.names("image"), {"alpha.png", "beta.jpg"})
        # The default is pictures, so an unset kind behaves as it always did.
        default = {entry["name"] for entry in browse.list_folder(self.key)["files"]}
        self.assertEqual(default, {"alpha.png", "beta.jpg"})

    def test_videos_and_audio_have_their_own_lists(self):
        self.assertEqual(self.names("video"), {"clip.mp4"})
        self.assertEqual(self.names("audio"), {"song.wav"})

    def test_the_files_people_actually_have_are_listed(self):
        # A voice memo, a Windows recording, a phone clip: decoded by FFmpeg
        # like any other, and refused only because nobody had listed them.
        for name in ("memo.m4a", "take.wma", "note.amr", "Voice.M4A"):
            self.write(self.root, name, size=10)
        self.write(self.root, "phone.3gp", size=10)
        audio = self.names("audio")
        self.assertTrue({"memo.m4a", "take.wma", "note.amr", "Voice.M4A"} <= audio, audio)
        self.assertIn("phone.3gp", self.names("video"))
        self.assertNotIn("memo.m4a", self.names("video"))

    def test_nothing_lists_files_that_are_not_media(self):
        for kind in ("image", "video", "audio"):
            self.assertNotIn("readme.md", self.names(kind), kind)
            self.assertNotIn("notes.txt", self.names(kind), kind)

    def test_a_nonsense_kind_shows_pictures_rather_than_everything(self):
        # The kind comes off a query string; it is not a promise.
        self.assertEqual(self.names("nonsense"), {"alpha.png", "beta.jpg"})

    def test_the_listing_says_which_kind_it_answered_with(self):
        self.assertEqual(browse.list_folder(self.key, kind="audio")["kind"], "audio")
        self.assertEqual(browse.list_folder(self.key, kind="nonsense")["kind"], "image")


class TestThePicker(BrowseTestCase):
    """The node that holds fifteen of these at once."""

    def node(self):
        from comfyllama.nodes.refpicker import MiniMaxH3ReferencePicker

        return MiniMaxH3ReferencePicker

    def test_it_offers_a_slot_and_an_output_for_every_reference(self):
        node = self.node()
        optional = node.INPUT_TYPES()["optional"]
        self.assertIn("picture_9", optional)
        self.assertNotIn("picture_10", optional)
        self.assertIn("video_3", optional)
        self.assertIn("audio_3", optional)
        # Nine pictures, three videos, three soundtracks, three audio — and,
        # last so no saved link moves, all of them as one bundle.
        self.assertEqual(len(node.RETURN_TYPES), 19)
        self.assertEqual(node.RETURN_NAMES[0], "picture_1")
        self.assertIn("video_1_audio", node.RETURN_NAMES)
        self.assertEqual(node.RETURN_NAMES[-1], "references")
        self.assertEqual(node.RETURN_TYPES[-1], "LLAMA_REFERENCES")

    def test_every_slot_says_what_it_can_browse(self):
        """The web extension reads this to filter the dialog."""
        optional = self.node().INPUT_TYPES()["optional"]
        self.assertEqual(optional["picture_1"][1]["comfyllama_browse"], "image")
        self.assertEqual(optional["video_1"][1]["comfyllama_browse"], "video")
        self.assertEqual(optional["audio_1"][1]["comfyllama_browse"], "audio")

    def test_every_slot_has_a_switch_in_front_of_it(self):
        """A reference can be taken out of a run without unwiring it."""
        optional = self.node().INPUT_TYPES()["optional"]
        for name in ("use_picture_1", "use_picture_9", "use_video_3", "use_audio_3"):
            self.assertIn(name, optional)
            self.assertEqual(optional[name][0], "BOOLEAN")
            # Absent means on, and so does a fresh node: a workflow saved before
            # the switches existed used every slot it had a path for.
            self.assertIs(optional[name][1]["default"], True)

    def test_the_switches_come_after_every_path(self):
        """Widget values are positional — an inserted widget shifts the rest."""
        names = list(self.node().INPUT_TYPES()["optional"])
        # Added later still, so it comes after both.
        later = ["first_frame_as_picture"]
        paths = [name for name in names if not name.startswith("use_") and name not in later]
        switches = [name for name in names if name.startswith("use_")]
        self.assertEqual(names, paths + switches + later)

    def test_a_switched_off_slot_hands_out_nothing(self):
        node = self.node()()
        picked = node.pick(**{"picture_1": f"{self.key}/one.png", "use_picture_1": False})
        self.assertIsNone(picked[0])

    def test_a_stale_path_in_a_switched_off_slot_does_not_block_the_queue(self):
        """It is not going to be read, so it is not a reason to refuse."""
        bad = f"{self.key}/../private/secret.png"
        self.assertIs(self.node().VALIDATE_INPUTS(picture_1=bad, use_picture_1=False), True)
        # And still refused while it is switched on.
        self.assertIsInstance(self.node().VALIDATE_INPUTS(picture_1=bad), str)

    def test_flipping_a_switch_changes_the_cache_key(self):
        """Otherwise the run would be served from the previous result."""
        node = self.node()
        on = node.IS_CHANGED(picture_1=f"{self.key}/one.png", use_picture_1=True)
        off = node.IS_CHANGED(picture_1=f"{self.key}/one.png", use_picture_1=False)
        self.assertNotEqual(on, off)

    def test_an_empty_slot_is_not_a_mistake(self):
        # Most shots use two or three of the fifteen.
        self.assertIs(self.node().VALIDATE_INPUTS(picture_1="", video_2=None), True)

    def test_a_path_outside_a_root_is_refused_before_the_queue(self):
        result = self.node().VALIDATE_INPUTS(picture_1=f"{self.key}/../private/secret.png")
        self.assertIsInstance(result, str)
        self.assertIn("picture_1", result)

    def test_the_cache_key_changes_when_a_chosen_file_does(self):
        node = self.node()
        before = node.IS_CHANGED(picture_1=f"{self.key}/alpha.png")
        self.write(self.root, "alpha.png", size=999)
        self.assertNotEqual(before, node.IS_CHANGED(picture_1=f"{self.key}/alpha.png"))

    def test_empty_slots_contribute_nothing_to_the_cache_key(self):
        node = self.node()
        self.assertEqual(
            node.IS_CHANGED(picture_1=f"{self.key}/alpha.png"),
            node.IS_CHANGED(picture_1=f"{self.key}/alpha.png", picture_5="", video_1=None),
        )

    @unittest.skipUnless(CAN_DECODE, "Pillow, numpy and torch are required")
    def test_a_filled_slot_loads_and_the_rest_come_back_empty(self):
        from PIL import Image

        Image.new("RGB", (8, 4), (0, 128, 255)).save(os.path.join(self.root, "ref.png"))
        outputs = self.node()().pick(picture_1=f"{self.key}/ref.png")

        self.assertEqual(len(outputs), 19)
        self.assertEqual(tuple(outputs[0].shape), (1, 4, 8, 3))
        # Everything else is None, which is what the stock node drops.
        self.assertTrue(all(entry is None for entry in outputs[1:18]))
        # And the bundle holds the one filled slot, labelled as H3 will see it.
        references = outputs[18]
        self.assertEqual([(r["kind"], r["label"], r["name"]) for r in references],
                         [("image", "<Picture 1>", "ref.png")])


def write_clip(path: str, seconds: float, fps: int, size: int = 16) -> None:
    """A real little video file, written with PyAV."""
    import av
    import numpy as np

    with av.open(path, mode="w") as container:
        stream = container.add_stream("mpeg4", rate=fps)
        stream.width = size
        stream.height = size
        stream.pix_fmt = "yuv420p"
        for index in range(int(round(seconds * fps))):
            frame = av.VideoFrame.from_ndarray(
                np.full((size, size, 3), index % 255, dtype=np.uint8), format="rgb24"
            )
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)


class TestTheDurationNode(BrowseTestCase):
    """How long a reference clip from the picker is."""

    def test_length_lands_on_the_native_nodes_grid(self):
        from comfyllama.nodes.refpicker import h3_length

        # The grid upstream snaps to: 5, 22, 39 … 124 (~5 s) … 362 (~15 s).
        self.assertEqual(h3_length(5.0), 124)
        self.assertEqual(h3_length(15.0), 362)
        self.assertEqual(h3_length(0.0), 5)
        for seconds in (0.3, 1.0, 2.5, 7.25, 11.0, 14.9):
            length = h3_length(seconds)
            self.assertEqual(length % 17, 5, seconds)
            self.assertGreaterEqual(length, round(seconds * 24))
            self.assertLess(length - round(seconds * 24), 17, seconds)

    def picker(self):
        from comfyllama.nodes.refpicker import MiniMaxH3ReferencePicker

        return MiniMaxH3ReferencePicker()

    def duration(self):
        from comfyllama.nodes.refpicker import MiniMaxH3VideoDuration

        return MiniMaxH3VideoDuration()

    def test_it_is_registered_beside_the_picker(self):
        from comfyllama.nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS

        self.assertIn("MiniMaxH3VideoDuration", NODE_CLASS_MAPPINGS)
        self.assertIn("Duration", NODE_DISPLAY_NAME_MAPPINGS["MiniMaxH3VideoDuration"])
        node = NODE_CLASS_MAPPINGS["MiniMaxH3VideoDuration"]
        self.assertEqual(
            node.RETURN_NAMES, ("duration", "length", "seconds", "frames", "original_seconds")
        )
        self.assertEqual(node.RETURN_TYPES, ("INT", "INT", "FLOAT", "INT", "FLOAT"))
        self.assertEqual(node.INPUT_TYPES()["required"]["video"][0], "IMAGE")

    @unittest.skipUnless(CAN_DECODE, "Pillow, numpy and torch are required")
    def test_a_clip_from_the_picker_is_measured_at_the_rate_the_picker_used(self):
        # Two and a half seconds of 30 fps, resampled by the picker to 24.
        write_clip(os.path.join(self.root, "walk.mp4"), seconds=2.5, fps=30)
        clip = self.picker().pick(video_1=f"{self.key}/walk.mp4", video_fps=24)[9]
        self.assertEqual(clip.shape[0], 60)

        # The node's own fps is ignored: the clip says 24.
        duration, length, seconds, frames, original = self.duration().measure(
            clip, fps=60.0, min_duration=2, max_duration=15
        )
        self.assertEqual((duration, seconds, frames), (3, 2.5, 60))
        # 2.5 s is 60 frames at 24 fps, snapped up to the 17k+5 grid.
        self.assertEqual(length, 73)
        self.assertAlmostEqual(original, 2.5, places=1)

    @unittest.skipUnless(CAN_DECODE, "Pillow, numpy and torch are required")
    def test_a_trimmed_clip_says_both_lengths_and_keeps_to_the_range(self):
        write_clip(os.path.join(self.root, "long.mp4"), seconds=3.0, fps=24)
        clip = self.picker().pick(video_1=f"{self.key}/long.mp4", video_seconds=2)[9]
        duration, length, seconds, frames, original = self.duration().measure(clip)
        # Two seconds made it through; H3's shortest is four, and so is the length.
        self.assertEqual((seconds, frames), (2.0, 48))
        self.assertEqual((duration, length), (4, 107))
        self.assertAlmostEqual(original, 3.0, places=1)

    @unittest.skipUnless(CAN_DECODE, "Pillow, numpy and torch are required")
    def test_frames_from_elsewhere_are_counted_at_the_given_rate(self):
        import torch

        frames = torch.zeros((250, 4, 4, 3))
        self.assertEqual(self.duration().measure(frames, fps=25.0), (10, 243, 10.0, 250, 10.0))
        # Longer than the range allows: the most it takes — 15 s is 362 frames,
        # the top of the model's trained range.
        self.assertEqual(self.duration().measure(torch.zeros((500, 4, 4, 3)), fps=25.0)[:2], (15, 362))

    def test_an_empty_slot_gives_the_shortest_duration(self):
        self.assertEqual(self.duration().measure(None), (4, 107, 0.0, 0, 0.0))
        self.assertEqual(self.duration().measure(None, min_duration=5)[0], 5)


@unittest.skipUnless(CAN_DECODE, "Pillow, numpy and torch are required")
class TestFirstFrameAsPicture(BrowseTestCase):
    """An empty picture_1 takes the first video's opening frame."""

    def setUp(self) -> None:
        super().setUp()
        write_clip(os.path.join(self.root, "walk.mp4"), seconds=1.0, fps=24)

    def pick(self, **kwargs):
        from comfyllama.nodes.refpicker import MiniMaxH3ReferencePicker

        return MiniMaxH3ReferencePicker().pick(**kwargs)

    def test_the_first_frame_fills_an_empty_picture_1(self):
        outputs = self.pick(video_1=f"{self.key}/walk.mp4")
        picture, clip = outputs[0], outputs[9]
        self.assertEqual(tuple(picture.shape), (1,) + tuple(clip.shape[1:]))
        self.assertTrue(bool((picture[0] == clip[0]).all()))
        labels = [(r["label"], r["name"]) for r in outputs[18]]
        self.assertEqual(labels[0], ("<Picture 1>", "first frame of walk.mp4"))
        self.assertEqual(labels[1], ("<Video 1>", "walk.mp4"))

    def test_a_chosen_picture_1_is_kept(self):
        from PIL import Image

        Image.new("RGB", (8, 4), (255, 0, 0)).save(os.path.join(self.root, "own.png"))
        outputs = self.pick(picture_1=f"{self.key}/own.png", video_1=f"{self.key}/walk.mp4")
        self.assertEqual(tuple(outputs[0].shape), (1, 4, 8, 3))

    def test_switched_off_or_not_wanted_leaves_it_empty(self):
        self.assertIsNone(self.pick(video_1=f"{self.key}/walk.mp4", use_picture_1=False)[0])
        self.assertIsNone(
            self.pick(video_1=f"{self.key}/walk.mp4", first_frame_as_picture=False)[0])

    def test_no_video_no_picture(self):
        self.assertIsNone(self.pick()[0])


@unittest.skipUnless(CAN_DECODE, "Pillow, numpy and torch are required")
class TestPlayingAClip(BrowseTestCase):
    """The one route that hands out a file's own bytes, for the video cutter."""

    def test_a_clip_or_a_sound_is_served_with_its_type(self):
        self.write(os.path.join(self.root, "monday"), "walk.webm", size=20)
        self.write(self.root, "theme.mp3", size=20)
        path, content_type = browse.media_file(self.key, "monday/walk.webm")
        self.assertEqual(path, os.path.join(os.path.realpath(self.root), "monday", "walk.webm"))
        self.assertEqual(content_type, "video/webm")
        self.assertEqual(browse.media_file(self.key, "theme.mp3")[1], "audio/mpeg")

    def test_nothing_but_clips_and_sounds(self):
        # A picture, a text file and a folder are all inside the root, and all
        # refused: this is not a way to read files in general.
        for relative in ("alpha.png", "notes.txt", "monday"):
            with self.subTest(path=relative):
                with self.assertRaises(browse.BrowseError):
                    browse.media_file(self.key, relative)

    def test_the_root_rules_still_hold(self):
        clip = self.write(self.outside, "secret.mp4", size=10)
        self.assertTrue(os.path.exists(clip))
        with self.assertRaises(browse.BrowseError):
            browse.media_file(self.key, "../private/secret.mp4")
        with self.assertRaises(browse.BrowseError):
            browse.media_file("nowhere", "walk.webm")


class TestTheStartingImageNode(unittest.TestCase):
    """The starting frame as a node of its own, for a Relay to watch."""

    def node(self):
        from comfyllama.nodes.refpicker import MiniMaxH3StartingImage

        return MiniMaxH3StartingImage()

    def test_it_is_registered_beside_the_picker(self):
        from comfyllama.nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS

        node = NODE_CLASS_MAPPINGS["MiniMaxH3StartingImage"]
        self.assertEqual(NODE_DISPLAY_NAME_MAPPINGS["MiniMaxH3StartingImage"],
                         "Starting Image (MiniMax H3)")
        self.assertEqual(node.RETURN_TYPES, ("IMAGE",))
        # Optional, so an empty picture_1 reaches it and gets a clear message
        # rather than failing validation.
        self.assertIn("image", node.INPUT_TYPES()["optional"])

    def test_it_passes_the_picture_through_untouched(self):
        picture = object()
        self.assertIs(self.node().start(image=picture)[0], picture)

    def test_without_a_picture_it_says_how_to_go_on(self):
        with self.assertRaises(ValueError) as caught:
            self.node().start(image=None)
        self.assertIn("bypass this Starting Image node", str(caught.exception))


class TestVideoThumbnails(BrowseTestCase):
    """A clip gets a still for its tile, so two clips can be told apart."""

    def setUp(self) -> None:
        super().setUp()
        from comfyllama import browse_api

        browse_api._cache.clear()

    def test_a_clip_has_a_thumbnail_taken_a_little_way_in(self):
        import io

        from PIL import Image

        from comfyllama.browse_api import thumbnail

        # Frame n is grey level n: the still should not be the first, black one.
        write_clip(os.path.join(self.root, "walk.mp4"), seconds=2.0, fps=24, size=32)
        data = thumbnail(self.key, "walk.mp4")
        with Image.open(io.BytesIO(data)) as picture:
            self.assertEqual(picture.format, "WEBP")
            level = picture.convert("L").getpixel((16, 16))
        self.assertGreater(level, 2)
        self.assertLess(level, 12)

    def test_a_sound_has_none(self):
        from comfyllama.browse_api import thumbnail

        self.write(self.root, "song.wav", size=30)
        with self.assertRaises(browse.BrowseError):
            thumbnail(self.key, "song.wav")
