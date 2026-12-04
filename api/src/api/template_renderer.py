"""Create a customized project from a DigiShelf package using only Python 3."""
import html
import json
import re
import shutil
import sys
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path


class PageCopy(HTMLParser):
    tags = {"title", "h1", "h2", "h3", "p", "button", "label", "a"}

    def __init__(self, source):
        super().__init__(convert_charrefs=False)
        self.source = source
        self.lines = [0]
        self.lines.extend(i + 1 for i, char in enumerate(source) if char == "\n")
        self.counts = Counter()
        self.spans = {}
        self.open_field = None
        self.feed(source)
        self.close()

    def source_offset(self):
        line, column = self.getpos()
        return self.lines[line - 1] + column

    def handle_starttag(self, tag, attrs):
        self.open_field = (tag, self.source_offset() + len(self.get_starttag_text())) if tag in self.tags else None

    def handle_endtag(self, tag):
        opened, self.open_field = self.open_field, None
        if not opened or opened[0] != tag or len(self.spans) >= 300:
            return
        start, end = opened[1], self.source_offset()
        raw = self.source[start:end]
        value = raw.strip()
        if not value or len(value) > 2000 or any(mark in value for mark in ("<", "{", "}")):
            return
        self.counts[tag] += 1
        first = start + len(raw) - len(raw.lstrip())
        self.spans[f"{tag}_{self.counts[tag]}"] = (first, first + len(value), html.unescape(value))


def editable(path, content):
    """Return original field values and a function to apply just the edits."""
    suffix = Path(path).suffix.lower()
    markup = suffix in {".html", ".htm", ".vue", ".svelte"}
    if len(content) > 1_000_000 or not (markup or suffix == ".css" or Path(path).name == "package.json"):
        return {}, None
    try:
        source = content.decode("utf-8")
    except UnicodeDecodeError:
        return {}, None
    if markup or suffix == ".css":
        try:
            spans = PageCopy(source).spans if markup else color_fields(source)
        except (ValueError, AssertionError):
            return {}, None

        def apply(changes):
            pieces, cursor = [], 0
            for key, (start, end, default) in spans.items():
                if key in changes and changes[key] != default:
                    value = changes[key]
                    if markup:
                        value = html.escape(value, quote=False)
                        if suffix in {".vue", ".svelte"}:
                            value = value.replace("{", "&#123;").replace("}", "&#125;")
                    elif not HEX_COLOR.fullmatch(value):
                        raise ValueError(f"Use a hex color for {key} in {path}")
                    pieces.extend((source[cursor:start], value))
                    cursor = end
            return ("".join(pieces) + source[cursor:]).encode()

        return {key: span[2] for key, span in spans.items()}, apply
    try:
        manifest = json.loads(source)
    except (ValueError, RecursionError):
        return {}, None
    if not isinstance(manifest, dict):
        return {}, None
    fields = {key: manifest[key] for key in ("name", "description") if isinstance(manifest.get(key), str)}

    def apply(changes):
        return (json.dumps({**manifest, **changes}, ensure_ascii=False, indent=2) + "\n").encode()

    return fields, apply


HEX_COLOR = re.compile(r"[#](?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})", re.I)


def color_fields(source):
    # Skip quoted strings and comments, including an unfinished comment at EOF.
    ignored = r""" /\*.*?(?:\*/|\Z) | '(?:\\.|[^'\\])*' | "(?:\\.|[^"\\])*" """
    declaration = r"(?<![\w-])(?P<key>--[\w-]+)\s*:\s*(?P<value>" + HEX_COLOR.pattern + r")(?=\s*[;}])"
    pattern = re.compile(ignored + "|" + declaration, re.I | re.S | re.X)
    spans = {}
    for match in pattern.finditer(source):
        if match["key"]:
            name = f"{match['key']} ({len(spans) + 1})"
            spans[name] = (*match.span("value"), match["value"])
            if len(spans) == 300:
                break
    return spans


def create_project(base, target):
    settings = json.loads((base / "settings.json").read_text(encoding="utf-8"))
    source = base / "source"
    if target.resolve() == source.resolve() or source.resolve() in target.resolve().parents:
        raise ValueError("Choose an output folder outside source.")
    edits = {}
    for filename, values in settings.items():
        path = (source / filename).resolve()
        if source.resolve() not in path.parents or not path.is_file():
            raise ValueError(f"Unknown source file {filename}")
        original, apply = editable(filename, path.read_bytes())
        if not isinstance(values, dict) or set(values) - original.keys() or not all(isinstance(v, str) for v in values.values()):
            raise ValueError(f"Check the field names and values for {filename}")
        if any(value != original[key] for key, value in values.items()):
            edits[filename] = apply(values)
    shutil.copytree(source, target)
    for filename, content in edits.items():
        (target / filename).write_bytes(content)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 create_project.py NEW_FOLDER")
    create_project(Path(__file__).resolve().parent, Path(sys.argv[1]))
