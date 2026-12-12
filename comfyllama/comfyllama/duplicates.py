"""Finding files that are the same file twice, and removing the spare copies.

"The same" means byte for byte: two renders of one seed, a picture uploaded
twice, the copy Latent made of a clip to cut it. Similar-looking pictures are
a different question with a different answer and are not touched here.

Most files are told apart without being read at all: two files of different
sizes cannot be the same. Only files that share a size are fingerprinted, and
first by their first and last 64 KB, so a folder of large videos of different
lengths costs a directory walk, and a pair of same-sized videos costs two
reads only when even their ends agree.

Removing is where the care goes. A request names the copy to remove *and*
the copy it is a copy of; both are resolved through the browser's own
`resolve` (so only allowed folders, no `..`, no symlinks out), both are read
again at that moment, and the copy goes only if the one being kept is still
there, still a different file, and still identical. So nothing that exists
once can be deleted through this, whatever is asked: at worst a spare copy
goes that somebody wanted in that particular folder.
"""

from __future__ import annotations

import hashlib
import os
import threading
import time
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from .browse import KINDS, MAX_DEPTH, BrowseError, allowed_roots, resolve

# The ends of a file read for the first, cheap fingerprint.
EDGE = 64 * 1024
# The most files one scan looks at. Past this the scan says it stopped short.
SCAN_LIMIT = 200_000
# Read in pieces this big, so a 4 GB video is never in memory.
CHUNK = 1024 * 1024
# Folders nobody means: trash, caches, and anything hidden.
SKIPPED_FOLDERS = {"__pycache__", "node_modules"}
# The roots a scan covers when none are named: everything but scratch space.
DEFAULT_EXCLUDED_ROOTS = {"temp"}

# Fingerprints already worked out, by file identity: a second scan of the same
# folders reads nothing that has not changed.
_full_hashes: Dict[Tuple[str, int, int], str] = {}
_cache_lock = threading.Lock()


class DuplicateError(ValueError):
    """A request this cannot act on."""


def media_extensions(kinds: Iterable[str]) -> "set[str]":
    wanted: "set[str]" = set()
    for kind in kinds:
        wanted |= KINDS.get(kind, set())
    return wanted


def _walk(roots: Dict[str, str], extensions: "set[str]",
          should_stop: Callable[[], bool]) -> Tuple[List[Dict[str, Any]], bool]:
    """Every media file under the roots, once each, with its size and time.

    A folder offered under two roots (an extra root inside the output folder)
    is walked once: the same file under two names is one file, not a pair.
    """
    seen: "set[str]" = set()
    files: List[Dict[str, Any]] = []
    for key, root in roots.items():
        for walk_root, directories, names in os.walk(root, followlinks=False):
            if should_stop():
                return files, False
            depth = walk_root[len(root):].count(os.sep)
            directories[:] = [
                name for name in directories
                if not name.startswith(".") and name not in SKIPPED_FOLDERS
                and depth + 1 < MAX_DEPTH * 2
            ]
            for name in names:
                if name.startswith(".") or os.path.splitext(name)[1].lower() not in extensions:
                    continue
                path = os.path.join(walk_root, name)
                try:
                    if os.path.islink(path):
                        continue
                    real = os.path.realpath(path)
                    if real in seen:
                        continue
                    info = os.stat(real)
                except OSError:
                    continue
                if info.st_size <= 0:
                    continue
                seen.add(real)
                files.append({
                    "root": key,
                    "path": os.path.relpath(path, root).replace(os.sep, "/"),
                    "name": name,
                    "size": int(info.st_size),
                    "mtime": float(info.st_mtime),
                    "_real": real,
                    "_mtime_ns": int(info.st_mtime_ns),
                })
                if len(files) >= SCAN_LIMIT:
                    return files, True
    return files, False


def _edges(path: str, size: int) -> str:
    """A fingerprint of the size and both ends: cheap, and decisive most of the time."""
    digest = hashlib.blake2b(digest_size=16)
    digest.update(str(size).encode())
    with open(path, "rb") as handle:
        digest.update(handle.read(EDGE))
        if size > EDGE:
            handle.seek(max(EDGE, size - EDGE))
            digest.update(handle.read(EDGE))
    return digest.hexdigest()


def full_hash(path: str, size: int, mtime_ns: int,
              progress: Optional[Callable[[int], None]] = None) -> str:
    """The whole file's fingerprint, remembered for as long as the file is unchanged."""
    key = (path, size, mtime_ns)
    with _cache_lock:
        known = _full_hashes.get(key)
    if known is not None:
        if progress:
            progress(size)
        return known
    digest = hashlib.blake2b(digest_size=20)
    with open(path, "rb") as handle:
        while True:
            piece = handle.read(CHUNK)
            if not piece:
                break
            digest.update(piece)
            if progress:
                progress(len(piece))
    value = digest.hexdigest()
    with _cache_lock:
        _full_hashes[key] = value
    return value


def find_duplicates(root_keys: Optional[List[str]] = None, kinds: Optional[List[str]] = None,
                    progress: Optional[Callable[[str, int, int], None]] = None,
                    should_stop: Callable[[], bool] = lambda: False) -> Dict[str, Any]:
    """Groups of identical files under the allowed roots named (all but temp by default).

    `progress(stage, done, total)` is called as it goes: `walk` counting files
    found, then `compare` counting bytes read.
    """
    available = allowed_roots()
    if root_keys:
        unknown = [key for key in root_keys if key not in available]
        if unknown:
            raise DuplicateError(f"Not a folder this server offers: {', '.join(unknown)}.")
        roots = {key: available[key] for key in root_keys}
    else:
        roots = {key: path for key, path in available.items()
                 if key not in DEFAULT_EXCLUDED_ROOTS}
    extensions = media_extensions(kinds or list(KINDS))
    started = time.monotonic()

    files, truncated = _walk(roots, extensions, should_stop)
    if progress:
        progress("walk", len(files), len(files))

    by_size: Dict[int, List[Dict[str, Any]]] = {}
    for entry in files:
        by_size.setdefault(entry["size"], []).append(entry)
    candidates = [group for group in by_size.values() if len(group) > 1]

    # Bytes the full comparison could have to read, for an honest progress bar.
    total = sum(entry["size"] for group in candidates for entry in group)
    done = 0

    def advance(amount: int) -> None:
        nonlocal done
        done += amount
        if progress:
            progress("compare", done, total)

    groups: List[Dict[str, Any]] = []
    for group in candidates:
        if should_stop():
            break
        by_edges: Dict[str, List[Dict[str, Any]]] = {}
        for entry in group:
            try:
                by_edges.setdefault(_edges(entry["_real"], entry["size"]), []).append(entry)
            except OSError:
                continue
        for same_edges in by_edges.values():
            if len(same_edges) < 2:
                # Told apart by its ends: never read in full, counted as done.
                advance(sum(entry["size"] for entry in same_edges))
                continue
            by_hash: Dict[str, List[Dict[str, Any]]] = {}
            for entry in same_edges:
                if should_stop():
                    break
                try:
                    value = full_hash(entry["_real"], entry["size"], entry["_mtime_ns"], advance)
                except OSError:
                    continue
                by_hash.setdefault(value, []).append(entry)
            for value, same in by_hash.items():
                if len(same) > 1:
                    groups.append({
                        "hash": value,
                        "size": same[0]["size"],
                        "files": [_public(entry) for entry in same],
                    })

    groups.sort(key=lambda group: group["size"] * (len(group["files"]) - 1), reverse=True)
    return {
        "roots": list(roots),
        "kinds": sorted(kinds or list(KINDS)),
        "scanned": len(files),
        "truncated": truncated,
        "stopped": should_stop(),
        "groups": groups,
        "seconds": round(time.monotonic() - started, 2),
    }


def _public(entry: Dict[str, Any]) -> Dict[str, Any]:
    return {key: value for key, value in entry.items() if not key.startswith("_")}


def _identity(root_key: str, relative: str) -> Tuple[str, int, int]:
    path = resolve(root_key, relative)
    if not os.path.isfile(path) or os.path.islink(path):
        raise DuplicateError("That is not a file.")
    real = os.path.realpath(path)
    info = os.stat(real)
    return real, int(info.st_size), int(info.st_mtime_ns)


def remove_copies(requests: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Remove each named copy, but only if the copy it is kept for is still identical.

    Each request is `{"root", "path", "keep": {"root", "path"}}`. A file named
    for removal can never also be the one kept, in this request or another in
    the same batch, so a batch cannot remove every copy of something.
    """
    if not isinstance(requests, list):
        raise DuplicateError("Say which copies to remove.")
    removing: Dict[str, Dict[str, Any]] = {}
    for request in requests:
        try:
            real, _, _ = _identity(str(request.get("root") or ""), str(request.get("path") or ""))
        except (BrowseError, DuplicateError, OSError, AttributeError):
            continue
        removing[real] = request

    removed: List[Dict[str, str]] = []
    skipped: List[Dict[str, str]] = []
    for request in requests:
        name = {"root": str(request.get("root") or ""), "path": str(request.get("path") or "")}
        keep = request.get("keep") if isinstance(request, dict) else None
        try:
            if not isinstance(keep, dict):
                raise DuplicateError("No copy to keep was named.")
            real, size, mtime = _identity(name["root"], name["path"])
            kept_real, kept_size, kept_mtime = _identity(str(keep.get("root") or ""),
                                                         str(keep.get("path") or ""))
            if kept_real == real:
                raise DuplicateError("That is the copy being kept.")
            if kept_real in removing:
                raise DuplicateError("The copy to keep is being removed too.")
            if kept_size != size:
                raise DuplicateError("The two files are no longer the same size.")
            if full_hash(real, size, mtime) != full_hash(kept_real, kept_size, kept_mtime):
                raise DuplicateError("The two files are no longer identical.")
            os.remove(real)
            removed.append(name)
        except (BrowseError, DuplicateError, OSError) as exc:
            skipped.append({**name, "reason": str(exc)})
    return {"removed": removed, "skipped": skipped}


class ScanJob:
    """The one scan that runs at a time, in a thread, with its progress readable."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._thread: Optional[threading.Thread] = None
        self._stop = threading.Event()
        self.state: Dict[str, Any] = {"state": "idle"}

    def status(self) -> Dict[str, Any]:
        with self._lock:
            return dict(self.state)

    def start(self, root_keys: Optional[List[str]], kinds: Optional[List[str]]) -> Dict[str, Any]:
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return dict(self.state)
            available = allowed_roots()
            unknown = [key for key in (root_keys or []) if key not in available]
            if unknown:
                raise DuplicateError(f"Not a folder this server offers: {', '.join(unknown)}.")
            self._stop.clear()
            self.state = {"state": "running", "stage": "walk", "done": 0, "total": 0,
                          "startedAt": time.time()}
            self._thread = threading.Thread(target=self._run, args=(root_keys, kinds),
                                            name="comfyllama-duplicates", daemon=True)
            self._thread.start()
            return dict(self.state)

    def cancel(self) -> Dict[str, Any]:
        self._stop.set()
        return self.status()

    def wait(self, timeout: Optional[float] = None) -> None:
        thread = self._thread
        if thread is not None:
            thread.join(timeout)

    def forget(self, removed: List[Dict[str, str]]) -> None:
        """Take removed files out of the last result, dropping groups left with one."""
        gone = {(entry["root"], entry["path"]) for entry in removed}
        with self._lock:
            result = self.state.get("result")
            if not result:
                return
            groups = []
            for group in result["groups"]:
                files = [entry for entry in group["files"]
                         if (entry["root"], entry["path"]) not in gone]
                if len(files) > 1:
                    groups.append({**group, "files": files})
            self.state = {**self.state, "result": {**result, "groups": groups}}

    def _run(self, root_keys: Optional[List[str]], kinds: Optional[List[str]]) -> None:
        def progress(stage: str, done: int, total: int) -> None:
            with self._lock:
                self.state = {**self.state, "stage": stage, "done": done, "total": total}

        try:
            result = find_duplicates(root_keys, kinds, progress, self._stop.is_set)
            final = "cancelled" if self._stop.is_set() else "done"
            with self._lock:
                self.state = {"state": final, "result": result, "finishedAt": time.time()}
        except Exception as exc:  # reported, not raised: a thread has nobody to raise to
            with self._lock:
                self.state = {"state": "failed", "error": str(exc)}


JOB = ScanJob()
