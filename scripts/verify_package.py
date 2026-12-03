"""Verify the complete source manifest and, optionally, its delivered ZIP."""

import argparse
import hashlib
from pathlib import Path, PurePosixPath
from zipfile import ZipFile


def safe_name(name):
    path = PurePosixPath(name)
    if (
        not name
        or "\\" in name
        or ":" in name
        or path.is_absolute()
        or any(part in ("", ".", "..") for part in path.parts)
    ):
        raise ValueError(f"Unsafe package path: {name}")
    return path


def generated(name):
    parts = PurePosixPath(name).parts
    if any(
        part
        in {
            ".git",
            ".venv",
            "node_modules",
            "__pycache__",
            ".pytest_cache",
            ".ruff_cache",
        }
        or part.endswith(".egg-info")
        for part in parts
    ):
        return True
    if name.startswith(
        ("frontend/dist/", "backend/static/", "artifacts/", "verification/latest/")
    ):
        return True
    return name.endswith((".pyc", ".tsbuildinfo")) or (
        PurePosixPath(name).name.startswith(".env") and not name.endswith(".example")
    )


def verify(root, archive=None):
    root = root.resolve()
    manifest = root / "PACKAGE_MANIFEST.sha256"
    entries = {}
    for line in manifest.read_text(encoding="utf-8").splitlines():
        digest, name = line.split("  ", 1)
        safe_name(name)
        if name in entries or len(digest) != 64:
            raise ValueError("Duplicate or malformed manifest entry.")
        target = root / name
        if not target.resolve().is_relative_to(root) or target.is_symlink():
            raise ValueError(f"Linked/escaped source path: {name}")
        if hashlib.sha256(target.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Source checksum mismatch: {name}")
        entries[name] = digest
    expected = set(entries) | {"PACKAGE_MANIFEST.sha256"}
    actual = {
        file.relative_to(root).as_posix()
        for file in root.rglob("*")
        if file.is_file() and not generated(file.relative_to(root).as_posix())
    }
    if actual != expected:
        raise ValueError(f"Unlisted/missing source files: {sorted(actual ^ expected)}")
    if archive:
        with ZipFile(archive) as zipped:
            if zipped.testzip() is not None:
                raise ValueError("ZIP CRC integrity check failed.")
            names = [info.filename for info in zipped.infolist() if not info.is_dir()]
            if len(names) != len(set(names)):
                raise ValueError("Duplicate ZIP entries.")
            for name in names:
                safe_name(name)
            prefixes = {PurePosixPath(name).parts[0] for name in names}
            if len(prefixes) != 1:
                raise ValueError("Expected one complete application root in the ZIP.")
            prefix = next(iter(prefixes)) + "/"
            if {name.removeprefix(prefix) for name in names} != expected:
                raise ValueError("ZIP entries do not match the exact source manifest.")
            for name, digest in entries.items():
                if hashlib.sha256(zipped.read(prefix + name)).hexdigest() != digest:
                    raise ValueError(f"ZIP checksum mismatch: {name}")
            if zipped.read(prefix + "PACKAGE_MANIFEST.sha256") != manifest.read_bytes():
                raise ValueError("Archive manifest differs from source manifest.")
        print(
            f"ZIP CRC, paths and exact entries verified; SHA256 {hashlib.sha256(archive.read_bytes()).hexdigest()}"
        )
    print(f"Verified {len(entries)} delivered file checksums plus the manifest itself.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "root", nargs="?", type=Path, default=Path(__file__).resolve().parents[1]
    )
    parser.add_argument("--zip", type=Path)
    args = parser.parse_args()
    verify(args.root, args.zip)
