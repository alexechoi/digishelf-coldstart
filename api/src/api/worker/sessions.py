"""Turn uploaded Claude Code and Codex transcripts into a small, redacted digest for writing a persona.

Transcripts can hold code, file contents and pasted secrets. Only the human's own prompts
(shortened and redacted) and counts (tools, file types, projects) leave this module, and
nothing from it is copied verbatim into the public SOUL.md: the LLM only sees the digest.
"""

from __future__ import annotations

import gzip
import io
import json
import re
import tarfile
from collections import Counter
from dataclasses import dataclass, field
from pathlib import PurePosixPath

MAX_SESSIONS = 40  # newest first
MAX_BYTES_PER_SESSION = 4 * 1024 * 1024  # decompressed bytes read from each transcript
MAX_PROMPTS_PER_SESSION = 25
MAX_PROMPT_CHARS = 280
MAX_DIGEST_CHARS = 30_000

_SECRETS = [
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(-----END [A-Z ]*PRIVATE KEY-----|$)", re.S),
    re.compile(r"\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}"),
    re.compile(r"\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}"),
    re.compile(r"\b(sb_secret|sb_publishable|dst|dsk|xox[abprs])[-_][A-Za-z0-9_-]{8,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}"),
    re.compile(r"(?i)\b(api[_-]?key|secret|token|password|passwd|bearer)\b(\s*[:=]\s*|\s+)['\"]?[^\s'\"]{6,}"),
    re.compile(r"\b[A-Za-z0-9+/_-]{40,}={0,2}"),  # long opaque strings
    re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),
    re.compile(r"https?://\S+"),
]


def redact(text: str) -> str:
    for pattern in _SECRETS:
        text = pattern.sub("[redacted]", text)
    return text


@dataclass
class Session:
    prompts: list[str] = field(default_factory=list)
    tools: Counter[str] = field(default_factory=Counter)
    extensions: Counter[str] = field(default_factory=Counter)
    project: str = ""
    last_seen: str = ""


@dataclass
class Digest:
    sessions: int = 0
    prompts: list[str] = field(default_factory=list)
    tools: Counter[str] = field(default_factory=Counter)
    extensions: Counter[str] = field(default_factory=Counter)
    projects: Counter[str] = field(default_factory=Counter)

    def as_text(self) -> str:
        lines = [
            f"Sessions read: {self.sessions}",
            "Tools used most: " + ", ".join(f"{t} ({n})" for t, n in self.tools.most_common(12)),
            "File types touched most: " + ", ".join(f"{e} ({n})" for e, n in self.extensions.most_common(12)),
            "Projects: " + ", ".join(p for p, _ in self.projects.most_common(10)),
            "",
            "Things they asked their coding agent (newest first, shortened, secrets redacted):",
        ]
        budget = MAX_DIGEST_CHARS - sum(len(x) for x in lines)
        for prompt in self.prompts:
            if budget - len(prompt) < 0:
                break
            lines.append(f"- {prompt}")
            budget -= len(prompt) + 3
        return "\n".join(lines)


def _text_parts(content: object) -> list[str]:
    if isinstance(content, str):
        return [content]
    if isinstance(content, list):
        return [p.get("text", "") for p in content if isinstance(p, dict) and p.get("type") == "text"]
    return []


def _project_name(cwd: str) -> str:
    return PurePosixPath(cwd).name if cwd else ""


def _add_prompt(s: Session, text: str) -> None:
    text = " ".join(text.split())
    if not text or len(s.prompts) >= MAX_PROMPTS_PER_SESSION:
        return
    if text.startswith(("<", "Caveat:", "[Request interrupted", "# AGENTS.md")):
        return  # slash-command wrappers, system reminders, injected context, interruptions
    s.prompts.append(redact(text)[:MAX_PROMPT_CHARS])


def _add_path(s: Session, path: object) -> None:
    if isinstance(path, str) and "." in PurePosixPath(path).name:
        s.extensions[PurePosixPath(path).suffix.lower()[:10]] += 1


_PATCH_FILE = re.compile(r"^\*\*\* (?:Add|Update|Delete) File: (.+)$", re.M)


def _claude_record(s: Session, rec: dict) -> None:
    """One line of a Claude Code transcript (~/.claude/projects/<project>/<session>.jsonl)."""
    s.project = s.project or _project_name(str(rec.get("cwd") or ""))
    msg = rec.get("message") if isinstance(rec.get("message"), dict) else {}
    if rec.get("type") == "user" and not rec.get("isMeta"):
        for text in _text_parts(msg.get("content")):
            _add_prompt(s, text)
    elif rec.get("type") == "assistant":
        for part in msg.get("content") or []:
            if isinstance(part, dict) and part.get("type") == "tool_use":
                s.tools[str(part.get("name", "?"))[:40]] += 1
                if isinstance(part.get("input"), dict):
                    _add_path(s, part["input"].get("file_path"))


def _codex_record(s: Session, rec: dict, payload: dict) -> None:
    """One line of a Codex rollout (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl)."""
    kind, ptype = rec.get("type"), payload.get("type")
    if kind in ("session_meta", "turn_context"):
        s.project = s.project or _project_name(str(payload.get("cwd") or ""))
    elif kind == "event_msg" and ptype == "user_message":
        _add_prompt(s, str(payload.get("message") or ""))
    elif kind == "response_item" and ptype in ("function_call", "custom_tool_call", "local_shell_call"):
        name = str(payload.get("name") or ptype)[:40]
        s.tools[name] += 1
        args = str(payload.get("arguments") or payload.get("input") or "")
        for path in _PATCH_FILE.findall(args):
            _add_path(s, path.strip())


def parse_transcript(raw: bytes) -> Session:
    """Claude Code or Codex JSONL; the format is recognised per line."""
    s = Session()
    for line in raw.decode("utf-8", "replace").splitlines():
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if not isinstance(rec, dict):
            continue
        s.last_seen = max(s.last_seen, str(rec.get("timestamp") or ""))
        if isinstance(rec.get("payload"), dict):
            _codex_record(s, rec, rec["payload"])
        else:
            _claude_record(s, rec)
    return s


def _read_limited(stream: io.BufferedIOBase | gzip.GzipFile) -> bytes:
    data = stream.read(MAX_BYTES_PER_SESSION)
    return data[: data.rfind(b"\n") + 1] if len(data) == MAX_BYTES_PER_SESSION else data


def _is_appledouble(name: str) -> bool:
    """macOS tar adds `._<file>` xattr entries next to each file: binary, not transcripts."""
    return PurePosixPath(name).name.startswith("._")


def sessions_from_targz(blob: bytes) -> list[Session]:
    out = []
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
        members = [m for m in tar.getmembers()
                   if m.isfile() and m.name.endswith(".jsonl") and not _is_appledouble(m.name)]
        for member in sorted(members, key=lambda m: m.mtime, reverse=True)[:MAX_SESSIONS]:
            f = tar.extractfile(member)  # read in memory only; nothing is written to disk
            if f is not None:
                out.append(parse_transcript(_read_limited(f)))
    return out


def session_from_gz(blob: bytes) -> Session:
    with gzip.GzipFile(fileobj=io.BytesIO(blob)) as f:
        return parse_transcript(_read_limited(f))


def digest(sessions: list[Session]) -> Digest:
    d = Digest()
    for s in sorted(sessions, key=lambda s: s.last_seen, reverse=True)[:MAX_SESSIONS]:
        if not (s.prompts or s.tools):
            continue
        d.sessions += 1
        d.prompts += s.prompts
        d.tools += s.tools
        d.extensions += s.extensions
        if s.project:
            d.projects[s.project] += 1
    return d
