"""Offline extraction shared by the owner CLI and the nightly product worker."""
from collections import Counter
from dataclasses import dataclass
from difflib import SequenceMatcher
import math
import re


@dataclass
class EvidenceBlock:
    block_id: str
    group: tuple
    kind: str
    text: str


SECRET = re.compile(r"-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|\Z)|"
                    r"\b(?:sk-|ghp_|sb_secret_|dst_|dsk_)[\w-]+|\bAKIA[0-9A-Z]{16}\b|"
                    r"\beyJ[\w-]+\.[\w-]+\.[\w-]+")
EMAIL = re.compile(r"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}")
OPAQUE = re.compile(r"(?<![\w/-])[A-Za-z0-9_.=+-]{28,}(?![\w/-])")


def scrub(value, terms, counts):
    def hit(category):
        counts[category] += 1
        return f"[redacted-{category}]"
    value = SECRET.sub(lambda _: hit("secrets"), value)
    value = EMAIL.sub(lambda _: hit("emails"), value)
    for term in sorted(filter(None, (t.strip() for t in terms)), key=len, reverse=True):
        value = re.sub(re.escape(term), lambda _: hit("entities"), value, flags=re.I)
    def entropy(m):
        token = m[0]
        probabilities = (n / len(token) for n in Counter(token).values())
        return hit("secrets") if -sum(p * math.log2(p) for p in probabilities) >= 4.2 else token
    return OPAQUE.sub(entropy, value)


# Conservative offline compilation. A local model can recover more varied procedures.
# These relations are generic editing operations. No original examples enter their rendering.
RELATIONS = [
    (r"\b(?:measur\w*|observ\w*|achiev\w*|baseline)\b", r"\b(?:plan\w*|target\w*|projected|propos\w*|actually)\b",
     "A draft presents an outcome as observed", "Compare the stated outcome with the documented measurement and its status",
     "Describe prospective outcomes as targets and report only documented observations"),
    (r"\b(?:scope|across|all|every)\b", r"\b(?:sample|only|subset|site\w*|group\w*)\b",
     "A statement generalizes beyond a sample", "Compare the stated population with the population actually observed",
     "Restrict the statement to the evidenced population"),
    (r"\b(?:source\w*|citat\w*|evidence|attribut\w*)\b", r"\b(?:check|verify|cite|replace|remove|support\w*)\b",
     "A factual assertion depends on an external source", "Check that the cited material supports the precise assertion",
     "Remove or qualify the assertion until it has supporting material"),
]
ACTIONS = ("check|verify|separate|distinguish|compare|replace|remove|ask|clarify|preserve|inspect|group|summari[sz]e|"
           "draft|outline|label|write|organi[sz]e|extract|prioriti[sz]e|format|identify|rank|sort|classify|rewrite|list|"
           "translate|calculate|convert|structure|generate|create|design|build")
PROCEDURE = re.compile(r"\b(?:" + ACTIONS + r"|measure\w*|instead|should|only)\b", re.I)


def local_candidates(blocks):
    out = []
    for group in dict.fromkeys(b.group for b in blocks):
        lane = [b for b in blocks if b.group == group]
        before = next((b for b in lane if b.kind == "draft_before"), None)
        after = next((b for b in lane if b.kind == "draft_after"), None)
        if before and after and before.text.strip() == after.text.strip():
            continue
        for b in lane:
            if b.kind not in ("feedback", "seed", "user"):
                continue
            seen = set()
            for line in re.split(r"(?<=[.!?])\s+|\n+", b.text):
                line = line.strip()
                if line in seen:
                    continue
                seen.add(line)
                conditional = re.match(r"^[-*\s]*(?:when|if) (.{5,150}?),\s*(.{5,240}?)[.!]?$", line, re.I)
                if len(line) < 12 or not (PROCEDURE.search(line) or conditional):
                    continue
                context = line + (" " + before.text + " " + after.text if before and after else "")
                matched_relation = False
                for a, z, when, inspect, correction in RELATIONS:
                    if not (re.search(a, context, re.I) and re.search(z, context, re.I)
                            and (re.search(a, line, re.I) or re.search(z, line, re.I))):
                        continue
                    quotes = [{"block_id": b.block_id, "exact_quote": line[:200]}]
                    matched_relation = True
                    if before and after:
                        quotes += [{"block_id": item.block_id, "exact_quote": item.text[:160]} for item in (before, after)]
                    out.append({"when": when, "inspect": inspect, "if_supported": "Preserve the evidenced statement.",
                                "if_unsupported": correction, "if_ambiguous": "Ask which evidence resolves the discrepancy.",
                                "rationale": "The wording must match the strength of the available evidence.",
                                "verdict": "supported_decision" if before and after else "candidate_needs_owner",
                                "source_quotes": quotes})
                # A seed is an explicit procedure. Changed text plus relevant criticism can also
                # support an owner-reviewed rule even when the subject is outside the relations above.
                imperative = re.match(r"^[-*\s]*(" + ACTIONS + r")\s+(.{5,220})", line, re.I)
                if imperative and not matched_relation:
                    quotes = [{"block_id": b.block_id, "exact_quote": line}]
                    if before and after:
                        matcher = SequenceMatcher(None, before.text.split(), after.text.split(), autojunk=False)
                        changed = " ".join(" ".join(after.text.split()[start:end]) for op, _, _, start, end in matcher.get_opcodes() if op != "equal")
                        terms = lambda text: set(re.findall(r"[a-z]{4,}", text.casefold()))
                        if not terms(imperative[2]) & terms(changed):
                            continue
                        quotes.extend({"block_id": x.block_id, "exact_quote": x.text[:160]} for x in (before, after))
                    elif b.kind != "seed":
                        continue
                    out.append({"when": "The draft addresses " + imperative[2].strip(".")[:140],
                                "inspect": imperative[0].strip("-* "), "if_supported": "Retain the evidenced wording.",
                                "if_unsupported": "Revise the passage to meet the stated check.",
                                "if_ambiguous": "Request the material needed to perform the check.",
                                "rationale": "The owner identified this check as relevant to the revision.",
                                "source_quotes": quotes, "verdict": "candidate_needs_owner"})
                # Preserve explicit, reusable seed procedures outside the built-in relations.
                if conditional:
                    out.append({"when": conditional[1], "inspect": conditional[2], "if_supported": "Keep the supported result.",
                                "if_unsupported": "Apply the stated correction.", "if_ambiguous": "Ask for the missing evidence.",
                                "rationale": "Use the procedure only where its condition holds.", "source_quotes":
                                [{"block_id": b.block_id, "exact_quote": line}], "verdict": "candidate_needs_owner"})
    return out


def compile_capsule(blocks, candidates, slug, title, price_cents, badge=None):
    from api.specialists import ConditionalRule, Publish
    from pydantic import ValidationError
    sources = {b.block_id: b for b in blocks}
    rules, proofs, used = [], [], set()
    for item in candidates:
        quotes = item.get("source_quotes", [])
        if item.get("verdict") not in ("supported_decision", "candidate_needs_owner") or not quotes:
            continue
        if not all(q.get("block_id") in sources and q.get("exact_quote", "").strip()
                   and q["exact_quote"] in sources[q["block_id"]].text for q in quotes):
            continue
        if len({sources[q["block_id"]].group for q in quotes}) != 1:
            continue
        try:
            fields = {k: item[k] for k in ("when", "inspect", "if_supported", "if_unsupported", "if_ambiguous", "rationale")}
            rule = ConditionalRule(id=f"rule-{len(rules)+1}", **fields).model_dump()
        except (KeyError, ValidationError):
            continue
        fingerprint = (rule["when"], rule["inspect"])
        if fingerprint in used:
            continue
        used.add(fingerprint)
        rules.append(rule)
        proofs.append((item["verdict"], quotes))
        if len(rules) == 8:
            break
    if not rules:
        return None, []
    summary = f"Reviews a draft against buyer evidence using {len(rules)} owner-approved procedures."
    skill = f"---\nname: {slug}\ndescription: {summary}\n---\n\n"
    # A byte budget is a conservative token bound, including for non-ASCII text.
    rendered = []
    for r in rules:
        line = f"- {r['when']}: {r['inspect']}. If unsupported, {r['if_unsupported']}.\n"
        if len((skill + "".join(rendered) + line).encode()) > 1500:
            break
        rendered.append(line)
    if not rendered:
        return None, []
    skill += "".join(rendered)
    rules, proofs = rules[:len(rendered)], proofs[:len(rendered)]
    summary = f"Reviews a draft against buyer evidence using {len(rules)} owner-approved procedures."
    capsule = Publish(slug=slug, title=title, price_cents=price_cents, verified_badge=badge, public_summary=summary,
                      tags=["review"], required_inputs=["question", "draft", "buyer_evidence"], rules=rules,
                      rubric=[{"id": "grounding", "label": "Evidence grounding", "weight": 100,
                               "criteria": "Each material assertion matches the evidence and its scope."}], skill_md=skill)
    return capsule.model_dump(), proofs
