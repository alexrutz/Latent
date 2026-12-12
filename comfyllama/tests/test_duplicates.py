"""Finding identical files, and removing only the spare copies."""

from __future__ import annotations

import os
import shutil
import tempfile
import unittest

# Importing test_nodes installs the ComfyUI stubs before comfyllama is loaded.
import test_nodes  # noqa: F401

from comfyllama import browse, duplicates


class DuplicatesTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.mkdtemp(prefix="comfyllama-duplicates-")
        self.photos = os.path.join(self.tmp, "photos")
        self.clips = os.path.join(self.tmp, "clips")
        os.makedirs(os.path.join(self.photos, "holiday"))
        os.makedirs(os.path.join(self.photos, ".trash"))
        os.makedirs(self.clips)
        self._previous = os.environ.get(browse.ROOTS_ENV)
        os.environ[browse.ROOTS_ENV] = os.pathsep.join([self.photos, self.clips])
        duplicates._full_hashes.clear()

    def tearDown(self) -> None:
        if self._previous is None:
            os.environ.pop(browse.ROOTS_ENV, None)
        else:
            os.environ[browse.ROOTS_ENV] = self._previous
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, folder: str, name: str, data: bytes) -> str:
        path = os.path.join(folder, name)
        with open(path, "wb") as handle:
            handle.write(data)
        return path

    def test_finds_identical_files_across_folders_and_roots(self):
        picture = os.urandom(200_000)
        self.write(self.photos, "a.png", picture)
        self.write(os.path.join(self.photos, "holiday"), "a copy.png", picture)
        self.write(self.clips, "a.png", picture)
        # Same size, same first and last 64 KB, different middle: not a copy.
        twin = bytearray(picture)
        twin[100_000] ^= 0xFF
        self.write(self.photos, "almost.png", bytes(twin))
        # Different size: never read at all.
        self.write(self.photos, "other.png", os.urandom(1000))
        # Hidden folders, and files that are not media, are left alone.
        self.write(os.path.join(self.photos, ".trash"), "a.png", picture)
        self.write(self.photos, "notes.txt", picture)

        result = duplicates.find_duplicates()
        self.assertEqual(len(result["groups"]), 1)
        group = result["groups"][0]
        self.assertEqual(group["size"], 200_000)
        self.assertEqual(
            sorted((entry["root"], entry["path"]) for entry in group["files"]),
            [("clips", "a.png"), ("photos", "a.png"), ("photos", "holiday/a copy.png")],
        )
        self.assertEqual(result["scanned"], 5)

    def test_small_files_and_videos_and_sounds_count_too(self):
        self.write(self.photos, "x.mp4", b"clip" * 10)
        self.write(self.clips, "y.mp4", b"clip" * 10)
        self.write(self.photos, "x.wav", b"wave" * 10)
        self.write(self.clips, "y.wav", b"wave" * 10)
        result = duplicates.find_duplicates(kinds=["video"])
        self.assertEqual(len(result["groups"]), 1)
        self.assertEqual(result["groups"][0]["files"][0]["name"][-4:], ".mp4")
        self.assertEqual(len(duplicates.find_duplicates()["groups"]), 2)

    def test_a_folder_offered_twice_is_not_a_copy_of_itself(self):
        inner = os.path.join(self.photos, "holiday")
        os.environ[browse.ROOTS_ENV] = os.pathsep.join([self.photos, inner])
        self.write(inner, "only.png", os.urandom(5000))
        self.assertEqual(duplicates.find_duplicates()["groups"], [])

    def test_refuses_a_folder_it_does_not_offer(self):
        with self.assertRaises(duplicates.DuplicateError):
            duplicates.find_duplicates(["nowhere"])

    def test_removes_a_copy_only_while_its_twin_is_identical(self):
        data = os.urandom(70_000)
        self.write(self.photos, "keep.png", data)
        spare = self.write(self.clips, "spare.png", data)
        self.write(self.clips, "changed.png", data)
        result = duplicates.remove_copies([
            {"root": "clips", "path": "spare.png", "keep": {"root": "photos", "path": "keep.png"}},
        ])
        self.assertEqual(result["removed"], [{"root": "clips", "path": "spare.png"}])
        self.assertFalse(os.path.exists(spare))
        self.assertTrue(os.path.exists(os.path.join(self.photos, "keep.png")))

        # The file kept changed since the scan: nothing goes.
        self.write(self.photos, "keep.png", data[:-1] + b"!")
        result = duplicates.remove_copies([
            {"root": "clips", "path": "changed.png", "keep": {"root": "photos", "path": "keep.png"}},
        ])
        self.assertEqual(result["removed"], [])
        self.assertIn("no longer identical", result["skipped"][0]["reason"])
        self.assertTrue(os.path.exists(os.path.join(self.clips, "changed.png")))

    def test_never_removes_every_copy(self):
        data = os.urandom(5000)
        self.write(self.photos, "a.png", data)
        self.write(self.clips, "b.png", data)
        # Each named as the other's keeper: both are being removed, so neither goes.
        result = duplicates.remove_copies([
            {"root": "photos", "path": "a.png", "keep": {"root": "clips", "path": "b.png"}},
            {"root": "clips", "path": "b.png", "keep": {"root": "photos", "path": "a.png"}},
        ])
        self.assertEqual(result["removed"], [])
        self.assertEqual(len(result["skipped"]), 2)
        self.assertTrue(os.path.exists(os.path.join(self.photos, "a.png")))
        self.assertTrue(os.path.exists(os.path.join(self.clips, "b.png")))

    def test_a_file_is_not_its_own_twin(self):
        self.write(self.photos, "a.png", os.urandom(5000))
        result = duplicates.remove_copies([
            {"root": "photos", "path": "a.png", "keep": {"root": "photos", "path": "./a.png"}},
        ])
        self.assertEqual(result["removed"], [])
        self.assertTrue(os.path.exists(os.path.join(self.photos, "a.png")))

    def test_stays_inside_the_offered_folders(self):
        outside = os.path.join(self.tmp, "private")
        os.makedirs(outside)
        data = os.urandom(5000)
        self.write(outside, "secret.png", data)
        self.write(self.photos, "a.png", data)
        result = duplicates.remove_copies([
            {"root": "photos", "path": "../private/secret.png",
             "keep": {"root": "photos", "path": "a.png"}},
        ])
        self.assertEqual(result["removed"], [])
        self.assertTrue(os.path.exists(os.path.join(outside, "secret.png")))

    def test_a_scan_runs_in_the_background_and_forgets_what_was_removed(self):
        data = os.urandom(5000)
        self.write(self.photos, "a.png", data)
        self.write(self.clips, "b.png", data)
        self.write(self.clips, "c.png", data)
        job = duplicates.ScanJob()
        self.assertEqual(job.start(None, None)["state"], "running")
        job.wait(10)
        status = job.status()
        self.assertEqual(status["state"], "done")
        self.assertEqual(len(status["result"]["groups"][0]["files"]), 3)

        job.forget([{"root": "clips", "path": "b.png"}])
        self.assertEqual(len(job.status()["result"]["groups"][0]["files"]), 2)
        job.forget([{"root": "clips", "path": "c.png"}])
        self.assertEqual(job.status()["result"]["groups"], [])

        with self.assertRaises(duplicates.DuplicateError):
            job.start(["nowhere"], None)


if __name__ == "__main__":
    unittest.main()
