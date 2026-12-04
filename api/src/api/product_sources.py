"""Distil deliberately submitted source material into private, reviewable procedures."""
import json
import os
import re
from collections import Counter
from pathlib import PurePosixPath

import httpx

from . import template_renderer
from .worker.sessions import redact, session_from_gz, sessions_from_targz
from .worker.supabase import Supabase
from .workflow_extraction import EvidenceBlock, compile_capsule, local_candidates, scrub

NOTES = {".md", ".txt", ".jsonl", ".vtt", ".srt", ".markdown"}
CODE = {".py", ".js", ".jsx", ".ts", ".tsx", ".html", ".htm", ".css", ".vue", ".svelte", ".rs", ".go", ".java", ".sh"}


def selected_session(owner, upload_id):
    with httpx.Client(base_url=os.environ["SUPABASE_URL"].rstrip("/"), timeout=10) as http:
        storage = Supabase(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"], http=http)
        row = next((item for item in storage.uploads(owner) if item["id"] == upload_id), None)
        if not row:
            raise ValueError("This session is no longer available to your account.")
        prefix = f"{owner}/{upload_id}"
        if row.get("format") == "files" and row["storage_path"] == prefix + "/":
            paths = [p for p in storage.list_objects(prefix) if p.startswith(prefix + "/") and p.endswith(".gz")]
            sessions = [session_from_gz(storage.download(p)) for p in paths[-8:]]
        elif row["storage_path"] == prefix + ".tar.gz":
            sessions = sessions_from_targz(storage.download(row["storage_path"]))
        else:
            raise ValueError("The session storage location could not be verified.")
    return {f"session-{i}.txt": ("\n".join(session.prompts).encode(), False) for i, session in enumerate(sessions)}


def transcript_lines(text, document=False):
    rows = []
    for line in ([text] if document else text.splitlines()):
        try:
            row = json.loads(line)
        except (ValueError, RecursionError):
            continue
        if isinstance(row, dict) and isinstance(row.get("messages"), list):
            row = row["messages"]
        rows.extend(row if isinstance(row, list) else [row])
    for row in rows:
        if not isinstance(row, dict):
            continue
        message = row.get("message", row.get("payload", row))
        if not isinstance(message, dict):
            continue
        role = message.get("role", message.get("type"))
        if role not in ("user", "assistant", "user_message", "agent_message"):
            continue
        content = message.get("content", message.get("message", ""))
        if isinstance(content, str):
            yield content
        elif isinstance(content, list):
            for part in content:
                if isinstance(part, dict) and part.get("type") in ("text", "input_text", "output_text") and isinstance(part.get("text"), str):
                    yield part["text"]


def source_draft(files):
    blocks = []
    examined, budget = 0, 100_000
    for name in sorted(files, key=lambda n: (PurePosixPath(n).suffix.lower() not in NOTES, n)):
        path = PurePosixPath(name)
        suffix = path.suffix.lower()
        if budget <= 0 or examined >= 60:
            break
        if any(part.startswith(".") for part in path.parts) or (suffix not in NOTES | CODE and suffix != ".json"):
            continue
        content = files[name][0]
        if b"\x00" in content[:500]:
            continue
        text = content[:min(24_000, budget)].decode("utf-8", errors="ignore")
        budget -= len(text)
        examined += 1
        if suffix == ".jsonl" or (suffix == ".json" and path.name != "package.json"):
            lines = list(transcript_lines(text, document=suffix == ".json"))
        elif suffix in NOTES:
            lines = text.splitlines()
        else:
            lines = [line.lstrip().lstrip("#/ *").strip() for line in text.splitlines()
                     if line.lstrip().startswith(("# ", "// ", "* "))]
            fields, _ = template_renderer.editable(name, content)
            if fields and path.name == "package.json":
                lines.append("When adapting a project manifest, check its package name and description against the buyer's project brief.")
            elif fields and suffix == ".css":
                lines.append("When applying a brand palette, preserve the stylesheet's existing color tokens and change only their values.")
            elif fields:
                lines.append("When revising page copy, preserve the existing markup and change only the visible titles, headings and labels.")
            elif suffix in CODE:
                # A declaration is a concrete interface the specialist can check in a buyer's proposed change.
                names = re.findall(r"(?m)^\s*(?:export\s+)?(?:async\s+)?(?:def|function|class|func|fn)\s+([A-Za-z_]\w{1,60})\s*[(<{:]?", text)
                for symbol in dict.fromkeys(names[:4]):
                    lines.append(f"When revising the {symbol} interface, check the proposed input and output changes against its callers.")
        clean = []
        for line in "\n".join(lines).splitlines():
            line = re.sub(r"^(?:(?:\[[\d:. -]+\]|\d+[.)]|[-*])\s*)?(?:[A-Za-z][\w -]{0,30}:\s+)?", "", line.strip())
            line = re.sub(r"^(?:(?:I|we) (?:usually|always) |(?:first|next|then),? |(?:can|could) you (?:please )?|please )+", "", line, flags=re.I)
            if 12 <= len(line) <= 1500:
                clean.append(line)
        if clean:
            text = scrub(redact("\n".join(clean)), [], Counter())
            blocks.append(EvidenceBlock(f"b{examined}", ("submission",), "seed", text))
    capsule, _ = compile_capsule(blocks, local_candidates(blocks), "private-workflow", "Private workflow", 100)
    return (capsule["rules"] if capsule else []), examined
