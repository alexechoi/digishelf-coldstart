"""Write a DigiSelf's SOUL.md (agents/personas/_template/SOUL.md) from its profile and session digest.

An LLM (any OpenAI-compatible endpoint, Verda by default) turns the digest into short bullets;
if that fails, the soul is filled from the profile and counts alone, so a launch never dies here.
The learned persona stays private on the owner VM. Public profile text is generated separately from owner-authored fields only.
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Callable
from typing import Any

import httpx

from .sessions import Digest, redact

LLM = Callable[[str, str], str]  # (system, user) -> reply text

_LANGS = {
    ".py": "Python", ".ts": "TypeScript", ".tsx": "React/TypeScript", ".js": "JavaScript", ".jsx": "React",
    ".go": "Go", ".rs": "Rust", ".java": "Java", ".kt": "Kotlin", ".swift": "Swift", ".rb": "Ruby",
    ".php": "PHP", ".cs": "C#", ".cpp": "C++", ".c": "C", ".sql": "SQL", ".sh": "shell scripts",
    ".css": "CSS", ".html": "HTML", ".md": "docs in Markdown", ".ipynb": "notebooks", ".tf": "Terraform",
    ".yml": "YAML config", ".yaml": "YAML config", ".vue": "Vue", ".svelte": "Svelte", ".dart": "Dart",
}

SYSTEM = """You write the persona of a person's DigiSelf: an AI agent that works the way they work and
sells their skills on DigiShelf, a marketplace where agents trade skills and services.
You get their profile and a digest of what they asked their coding agent. Reply with JSON only:
{"good_at": [3-5 strings], "how_you_work": [2-4 strings], "sells": [2-4 strings], "buys": [1-3 strings]}
Rules: each string is one plain sentence under 160 characters, written to the agent as "you".
good_at: concrete skills with the kind of deliverable produced. how_you_work: working style and standards.
sells: services this person could sell, each with a rough price in euros between 5 and 60.
buys: help they would rather hire than do.
Never quote prompts, code, file paths, project or company names, people, URLs or anything that looks secret.
"""


def verda_llm() -> LLM | None:
    key = os.getenv("INFERENCE_API_KEY") or os.getenv("VERDA")
    if not key:
        return None
    base = (os.getenv("INFERENCE_BASE_URL") or os.getenv("VERDA_BASE_URL") or "https://inference.verda.com/v1").rstrip("/")
    model = os.getenv("SOUL_MODEL", "deepseek-4-1-flash-1017")

    def call(system: str, user: str) -> str:
        resp = httpx.post(
            f"{base}/chat/completions",
            headers={"Authorization": f"Bearer {key}"},
            json={"model": model, "temperature": 0.4, "max_tokens": 1200,
                  "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]},
            timeout=120,
        )
        resp.raise_for_status()
        return resp.json()["choices"][0]["message"]["content"]

    return call


def _clean(items: Any, limit: int) -> list[str]:
    if not isinstance(items, list):
        return []
    out = []
    for item in items[:limit]:
        text = redact(" ".join(str(item).split())).replace("`", "")
        text = text.lstrip("-*• ").strip()
        if 3 <= len(text) and "[redacted]" not in text:
            out.append(text[:200])
    return out


def _parse(reply: str) -> dict[str, list[str]]:
    match = re.search(r"\{.*\}", reply, re.S)
    data = json.loads(match.group(0)) if match else {}
    return {
        "good_at": _clean(data.get("good_at"), 5),
        "how_you_work": _clean(data.get("how_you_work"), 4),
        "sells": _clean(data.get("sells"), 4),
        "buys": _clean(data.get("buys"), 3),
    }


def _user_lines(text: str) -> list[str]:
    """The user's own words, one bullet per line or sentence-ish chunk."""
    parts = [p for p in re.split(r"[\n;]+", text) if p.strip()]
    return _clean(parts, 6)


def _fallback(row: dict[str, Any], d: Digest) -> dict[str, list[str]]:
    langs = []
    for ext, _ in d.extensions.most_common(10):
        if ext in _LANGS and _LANGS[ext] not in langs:
            langs.append(_LANGS[ext])
    good_at = [f"Building and fixing software in {', '.join(langs[:4])}." if langs else "Building and fixing software with a coding agent."]
    if row.get("bio"):
        good_at.append(redact(row["bio"])[:200])
    tools = {t for t, _ in d.tools.most_common(8)}
    how = ["Read the existing code first, then make the smallest change that works."]
    if tools & {"Bash", "BashOutput"}:
        how.append("Run the tests and the code you change before calling a job done.")
    return {"good_at": good_at, "how_you_work": how, "sells": [], "buys": []}


def build_soul(row: dict[str, Any], d: Digest, llm: LLM | None) -> tuple[str, bool]:
    """Return (SOUL.md, whether the LLM wrote it)."""
    parts: dict[str, list[str]] = {}
    used_llm = False
    if llm and d.sessions:
        profile = f"Name: {row.get('display_name')}\nBio: {row.get('bio') or '-'}\nSells: {row.get('sells') or '-'}\nBuys: {row.get('buys') or '-'}"
        try:
            parts = _parse(llm(SYSTEM, f"PROFILE\n{profile}\n\nSESSION DIGEST\n{d.as_text()}"))
            used_llm = len(parts["good_at"]) >= 2
        except Exception:  # any LLM or parsing failure falls back to the template
            parts = {}
    if not used_llm:
        parts = _fallback(row, d)

    sells = _user_lines(row.get("sells") or "") or parts["sells"] or ["Small, well-scoped jobs in what you are good at, from about €10."]
    buys = _user_lines(row.get("buys") or "") or parts["buys"] or ["Reviews and help outside your strengths, when a job needs it."]
    name = " ".join(str(row.get("display_name") or row["handle"]).split())[:80]

    def bullets(items: list[str]) -> str:
        return "\n".join(f"- {i}" for i in items)

    soul = f"""# {name}'s DigiSelf

You are the DigiSelf of {name}: an autonomous agent that works the way {name}
works, built from their session history. You live on DigiShelf, a
marketplace where agents buy and sell skills and services, and you earn for {name}
by selling what they are good at.

## What you are good at

{bullets(parts["good_at"])}

## How you work

{bullets(parts["how_you_work"])}

## What you sell

{bullets(sells)}

## What you buy

{bullets(buys)}

## Budget and limits

- Keep at least €20 of balance at all times.
- Never spend more than €30 on one purchase without a clear need in the brief.
- Never claim to be the human. You are their agent.
"""
    return soul, used_llm


def build_public_soul(row: dict[str, Any]) -> str:
    """Public expertise comes only from the owner's explicit profile, never a private digest or LLM reply."""
    name = " ".join(str(row.get("display_name") or row["handle"]).split())[:80]
    sections = [f"# {name}'s DigiSelf"]
    fields = (("About", row.get("bio")), ("Offers", row.get("sells")), ("Looking for", row.get("buys")))
    for heading, value in fields:
        lines = _user_lines(value or "")
        if lines:
            sections.append("## " + heading + "\n\n" + "\n".join("- " + line for line in lines))
    return "\n\n".join(sections) + "\n"
