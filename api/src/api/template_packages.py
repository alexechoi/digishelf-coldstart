"""Build portable source packages entirely in memory. Uploaded code is never executed."""
import json
import re
import stat
import zlib
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile, ZipInfo

from . import template_renderer

MIB = 1024 * 1024
MAX_UPLOAD = 5 * MIB
MAX_EXPANDED = 16 * MIB
SKIP_DIRS = {".git", ".next", "node_modules", "__pycache__", "__macosx", ".venv"}
RESERVED = re.compile(r"(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", re.I)


def check_name(name):
    parts = name.split("/")
    if len(name) > 400 or any(not part or part in {".", ".."} or part.endswith((" ", "."))
                              or RESERVED.match(part) or re.search(r'[\\:<>"|?*\x00-\x1f\x7f]', part) for part in parts):
        raise ValueError("Use regular files with portable relative paths.")
    return parts


def read_files(filename, raw):
    if not filename.lower().endswith(".zip"):
        return {filename: (raw, False)}
    files, directories = {}, set()
    seen = set()
    total = 0
    try:
        with ZipFile(BytesIO(raw)) as archive:
            if len(archive.infolist()) > 1000:
                raise ValueError("Use a source ZIP with at most 1,000 entries.")
            for entry in archive.infolist():
                name = entry.orig_filename.removesuffix("/")
                parts = check_name(name)
                if any(part.lower() in SKIP_DIRS for part in parts) or parts[-1] == ".DS_Store":
                    continue
                mode = entry.external_attr >> 16
                if stat.S_IFMT(mode) not in {0, stat.S_IFREG, stat.S_IFDIR} or entry.flag_bits & 1:
                    raise ValueError("ZIP files must contain ordinary, unencrypted files.")
                if entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED):
                    raise ValueError("Save the ZIP using standard Deflate or Store compression.")
                key = name.casefold()
                parents = {"/".join(parts[:end]).casefold() for end in range(1, len(parts))}
                if parents & seen or key in seen or (key in directories and not entry.is_dir()):
                    raise ValueError("The ZIP has conflicting file paths.")
                directories.update(parents)
                if entry.is_dir():
                    directories.add(key)
                    continue
                total += entry.file_size
                if total > MAX_EXPANDED or len(files) >= 250:
                    raise ValueError("Use at most 250 source files and 16 MiB unpacked.")
                with archive.open(entry) as source:
                    data = bytearray()
                    while chunk := source.read(64 * 1024):
                        data.extend(chunk)
                        if len(data) > entry.file_size:
                            raise ValueError("ZIP file exceeds its declared size.")
                files[name] = (bytes(data), bool(mode & 0o111))
                seen.add(key)
    except (BadZipFile, NotImplementedError, RuntimeError, EOFError, OSError, zlib.error) as exc:
        raise ValueError("Upload a readable, unencrypted project ZIP.") from exc
    if not files:
        raise ValueError("The ZIP has no project files.")
    return files


def package(filename, raw, title, kind):
    return build_package(read_files(filename, raw), title, kind)


def build_package(files, title, kind):
    settings = {}
    out = BytesIO()
    with ZipFile(out, "w", compression=ZIP_DEFLATED, compresslevel=3) as archive:
        for path, (content, executable) in files.items():
            entry = ZipInfo("source/" + path)
            entry.external_attr = (stat.S_IFREG | (0o755 if executable else 0o644)) << 16
            archive.writestr(entry, content, compress_type=ZIP_DEFLATED, compresslevel=3)
            fields, _ = template_renderer.editable(path, content)
            if fields:
                settings[path] = fields
        archive.writestr("settings.json", json.dumps(settings, indent=2, ensure_ascii=False) + "\n")
        archive.writestr("create_project.py", Path(template_renderer.__file__).read_bytes())
        guide = [
            title, "Website template" if kind == "website" else "Software project", "",
            "source/ contains your original project files. Use the project's own instructions to run it.",
            "Edit settings.json to customize detected page copy, CSS color variables, or package.json metadata.",
            "Run python3 create_project.py my-project to create a fresh copy using your settings.",
            "Open or edit the resulting files in my-project/. You can repeat this with another folder name.",
        ]
        if not settings:
            guide.append("This project has no automatically detected fields. Customize the source files directly.")
        archive.writestr("README.txt", "\n".join(guide) + "\n")
    return out.getvalue()
