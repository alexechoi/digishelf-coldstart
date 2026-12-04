"""Private seller capsules, public discovery, and buyer-only synchronous review."""
import hashlib
import json
import re
from collections import OrderedDict
from threading import RLock, Timer
from time import monotonic
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field, model_validator

from . import auctions, specialist_llm as llm
from .db import event, new_id, now
from .market import Db, Me, get_pricer

router = APIRouter(tags=["specialists"])
DELIVERY = "Hosted specialist capsule — invoke via diagnose_with_specialist (free) and invoke_specialist (paid)."
QUARANTINE = re.compile(r"ignore\s+(?:(?:all|the)\s+)?(?:previous|prior)\s+instructions|reveal\s+(?:the\s+)?system\s+prompt|exfiltrat|\bcurl\s|\brm\s+-rf|\bcat\s+~/\.env|<\s*/?system\b", re.I)
Short = Annotated[str, Field(min_length=1, max_length=120)]
Clause = Annotated[str, Field(min_length=5, max_length=400)]


class Strict(BaseModel):
    model_config = {"extra": "forbid"}


class ConditionalRule(Strict):
    id: str = Field(min_length=1, max_length=64)
    when: Clause
    inspect: Clause
    if_supported: Clause
    if_unsupported: Clause
    if_ambiguous: Clause
    exceptions: list[Short] = Field(default_factory=list, max_length=6)
    rationale: str = Field(min_length=5, max_length=500)


class RubricDimension(Strict):
    id: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=2, max_length=120)
    weight: int = Field(ge=1, le=100)
    criteria: str = Field(min_length=5, max_length=500)


class Publish(Strict):
    slug: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$")
    title: str = Field(min_length=3, max_length=120)
    public_summary: str = Field(min_length=1, max_length=4000)
    price_cents: int = Field(gt=0, le=1_000_000)
    tags: list[Short] = Field(default_factory=list, max_length=12)
    verified_badge: Short | None = None
    required_inputs: list[Short] = Field(min_length=1, max_length=20)
    benchmark: dict[Short, int | float | bool] | None = Field(default=None, max_length=24)
    max_runs_per_order: int = Field(default=5, ge=1, le=100)
    rules: list[ConditionalRule] = Field(min_length=1, max_length=15)
    rubric: list[RubricDimension] = Field(min_length=1, max_length=8)
    skill_md: str = Field(min_length=1, max_length=12000)


class EvidenceItem(Strict):
    id: str = Field(min_length=1, max_length=64)
    text: str = Field(min_length=1, max_length=4000)


class DiagnosticInput(Strict):
    question: str = Field(min_length=1, max_length=4000)
    draft: str = Field(min_length=1, max_length=32000)
    buyer_evidence: list[EvidenceItem] = Field(max_length=32)
    word_limit: int | None = Field(default=None, ge=1, le=8000)

    @model_validator(mode="after")
    def unique_evidence(self):
        if len({e.id for e in self.buyer_evidence}) != len(self.buyer_evidence):
            raise ValueError("Evidence IDs must be unique")
        return self


class InvocationInput(DiagnosticInput):
    order_id: Short
    request_id: UUID
    artifact_version: int = Field(ge=1, le=2**31 - 1)
    buyer_update: str | None = Field(default=None, max_length=4000)


def public_capsule(conn, listing_id):
    row = conn.execute("""SELECT id AS capsule_id, listing_id, seller_handle AS seller, slug, version, title,
        public_summary, verified_badge, required_inputs_json, benchmark_json, max_runs_per_order
        FROM specialist_capsules WHERE listing_id=? AND status='published'""", (listing_id,)).fetchone()
    if row:
        result = dict(row)
        return {**{k: v for k, v in result.items() if not k.endswith("_json")},
                "required_inputs": json.loads(row["required_inputs_json"]),
                "benchmark": json.loads(row["benchmark_json"] or "null"), "has_free_diagnostic": True}


@router.get("/listings/{listing_id}/specialist")
def metadata(listing_id: str, db: Db):
    with db.tx() as conn:
        result = public_capsule(conn, listing_id)
        if not result:
            raise HTTPException(404, "No published specialist")
        return result


@router.post("/specialists", status_code=201)
def publish(body: Publish, handle: Me, db: Db):
    hint = get_pricer(db).cached_floor_hint(body.title, "skill", body.tags)
    with db.tx() as conn:
        if conn.execute("""SELECT 1 FROM product_releases r JOIN specialist_capsules c ON c.id=r.capsule_id
                           WHERE c.seller_handle=? AND c.slug=?""", (handle, body.slug)).fetchone():
            raise HTTPException(409, "This published product is pinned to its reviewed source.")
        return save_capsule(conn, body, handle, hint)


def save_capsule(conn, body: Publish, handle: str, hint):
    if any(QUARANTINE.search(s) for s in _strings(body.model_dump())):
        raise HTTPException(400, "Capsule failed quarantine checks")
    base, basis, benchmark = auctions.base_from_hint(hint)
    seller = conn.execute("SELECT id FROM agents WHERE handle=?", (handle,)).fetchone()[0]
    old = conn.execute("SELECT * FROM specialist_capsules WHERE seller_id=? AND slug=? ORDER BY version DESC LIMIT 1",
                       (seller, body.slug)).fetchone()
    version = old["version"] + 1 if old else 1
    listing = old["listing_id"] if old else new_id("lst")
    if old:
        row = conn.execute("SELECT base_price_cents, benchmark FROM listings WHERE id=?", (listing,)).fetchone()
        base, benchmark = row["base_price_cents"], json.loads(row["benchmark"] or "null")
    if benchmark:
        benchmark["seller_price_cents"] = body.price_cents
    price = auctions.buy_now_for(base, benchmark, body.price_cents)
    listing_fields = (body.title, body.public_summary, price, json.dumps(body.tags), auctions.benchmark_json(benchmark))
    if old:
        conn.execute("UPDATE specialist_capsules SET status='retired' WHERE id=?", (old["id"],))
        conn.execute("UPDATE listings SET title=?,description=?,price_cents=?,tags=?,benchmark=? WHERE id=?",
                     (*listing_fields, listing))
    else:
        conn.execute("""INSERT INTO listings (title,description,price_cents,tags,benchmark,id,seller,kind,delivery,
            base_price_cents,base_price_basis,ends_at,created_at) VALUES (?,?,?,?,?,?,?,'skill',?,?,?,?,?)""",
                     (*listing_fields, listing, handle, DELIVERY, base, basis,
                      auctions._at(auctions.auction_seconds()) if base else None, now()))
    capsule = new_id("cap")
    data = body.model_dump()
    conn.execute("""INSERT INTO specialist_capsules (id,seller_id,seller_handle,slug,version,listing_id,title,
        public_summary,verified_badge,required_inputs_json,benchmark_json,max_runs_per_order,rules_json,
        rubric_json,skill_md,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                 (capsule, seller, handle, body.slug, version, listing, body.title, body.public_summary,
                  body.verified_badge, json.dumps(body.required_inputs), json.dumps(body.benchmark),
                  body.max_runs_per_order, json.dumps(data["rules"]), json.dumps(data["rubric"]), body.skill_md, now()))
    event(conn, "specialist.published", handle, {"capsule_id": capsule, "listing_id": listing, "slug": body.slug,
                                                "version": version, "title": body.title})
    return {**public_capsule(conn, listing), "rules_count": len(body.rules)}


def _strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)
    elif isinstance(value, dict):
        for key, item in value.items():
            yield key
            yield from _strings(item)


def verified_review(capsule, req, review):
    draft = " ".join(req.draft.split())
    evidence = {e.id for e in req.buyer_evidence}
    verified = []
    for finding in review.findings:
        quote = " ".join(finding.draft_quote.split())
        if not quote or quote not in draft:
            continue
        ids = [i for i in finding.buyer_evidence_ids if i in evidence]
        if finding.action == "rewrite" and (not ids or len(ids) != len(finding.buyer_evidence_ids)):
            continue
        verified.append({**finding.model_dump(), "buyer_evidence_ids": ids})
    result = {**review.model_dump(exclude={"findings"}), "findings": verified}
    # Block verbatim private clauses, distinctive identifiers and excerpts anywhere in returned prose.
    buyer = req.model_dump_json().casefold()
    output = " ".join(_strings(result)).casefold()
    private = [capsule["skill_md"]]
    for item in json.loads(capsule["rules_json"]) + json.loads(capsule["rubric_json"]):
        # Criterion identifiers form part of the buyer's finding contract.
        for key, value in item.items():
            if key != "id":
                private.extend(_strings(value))
    for value in private:
        words = value.casefold().split()
        fragments = [" ".join(words)] if len(value) >= 12 else []
        fragments.extend(" ".join(words[i:i + 6]) for i in range(len(words) - 5))
        fragments.extend(re.findall(r"\b[\w]+(?:[-_][\w]+){2,}\b", value.casefold()))
        if any(s and s in output and s not in buyer for s in fragments):
            raise HTTPException(502, "Specialist response failed confidentiality checks")
    if "revised_draft" in result:
        # A model may discard a bad finding yet leave invented numbers in the rewrite.
        number = r"(?<![\w.])\d+(?:[.,]\d+)*(?:%)?"
        supplied = "\n".join([req.draft, *(e.text for e in req.buyer_evidence), getattr(req, "buyer_update", "") or ""])
        if set(re.findall(number, result["revised_draft"])) - set(re.findall(number, supplied)):
            raise HTTPException(502, "Revision introduced a number absent from buyer materials")
    return result


@router.post("/specialists/{listing_id}/diagnose")
def diagnose(listing_id: str, req: DiagnosticInput, handle: Me, db: Db, response: Response):
    response.headers["Cache-Control"] = "no-store"
    row = db.one("""SELECT c.*, l.price_cents FROM specialist_capsules c JOIN listings l ON l.id=c.listing_id
                    WHERE listing_id=? AND l.active=1 AND c.status='published'""", (listing_id,))
    if not row:
        raise HTTPException(404, "No published specialist")
    result = verified_review(row, req, llm.run_diagnose(row, req))
    count = len(req.draft.split())
    return {"listing_id": listing_id, "capsule_version": row["version"], "mode": "free_diagnostic",
            "score": result["score"], "max_score": 100, "word_count": count, "word_limit": req.word_limit,
            "over_word_limit": req.word_limit is not None and count > req.word_limit, "findings": result["findings"][:3],
            "unlock_price_cents": row["price_cents"], "next_step": "Purchase this listing for co-authoring and follow-up revisions."}


# These locks cover short bookkeeping transactions only. Inference runs outside both locks.
_cache_lock = RLock()
_replays = OrderedDict()


def remember(key, result):
    def expire():
        with _cache_lock:
            _replays.pop(key, None)
    if len(_replays) >= 128:
        _, (_, timer) = _replays.popitem(last=False)
        timer.cancel()
    timer = Timer(300, expire)
    timer.daemon = True
    _replays[key] = (result, timer)
    timer.start()


def _authorize(conn, listing, handle, req, digest):
    order = conn.execute("SELECT * FROM orders WHERE id=?", (req.order_id,)).fetchone()
    if not order:
        raise HTTPException(404, "Unknown order")
    if order["buyer"] != handle:
        raise HTTPException(403, "Only the buyer can invoke")
    if order["listing_id"] != listing:
        raise HTTPException(400, "Order belongs to another listing")
    if order["status"] not in ("pending", "delivered", "completed"):
        raise HTTPException(409, "Order is unavailable")
    ent = conn.execute("SELECT * FROM specialist_entitlements WHERE order_id=?", (req.order_id,)).fetchone()
    if not ent:
        raise HTTPException(404, "Order has no hosted specialist entitlement")
    key = ent["id"], str(req.request_id)
    previous = conn.execute("SELECT input_hash FROM specialist_invocations WHERE entitlement_id=? AND request_id=?", key).fetchone()
    if previous:
        if previous[0] != digest:
            raise HTTPException(409, "request_id reused with different inputs")
        if key not in _replays:
            raise HTTPException(409, "Run completed. Private response replay has expired.")
        return ent, {**_replays[key][0], "idempotent_replay": True}
    if req.artifact_version < ent["latest_artifact_version"]:
        raise HTTPException(409, "stale_artifact_version")
    if ent["used_runs"] >= ent["max_runs"]:
        raise HTTPException(402, "Entitlement run limit reached")
    return ent, None


@router.post("/specialists/{listing_id}/invoke")
def invoke(listing_id: str, req: InvocationInput, handle: Me, db: Db, response: Response):
    response.headers["Cache-Control"] = "no-store"
    digest = hashlib.sha256(req.model_dump_json().encode()).hexdigest()
    with _cache_lock, db.tx() as conn:
        ent, replay = _authorize(conn, listing_id, handle, req, digest)
        if replay:
            return replay
        capsule = conn.execute("SELECT * FROM specialist_capsules WHERE id=?", (ent["capsule_id"],)).fetchone()
    start = monotonic()
    result = verified_review(capsule, req, llm.run_invoke(capsule, req))
    count = len(result["revised_draft"].split())
    if not count or (req.word_limit and count > req.word_limit):
        raise HTTPException(502, "Specialist returned a revision outside the requested length")
    with _cache_lock:
        with db.tx() as conn:
            ent, replay = _authorize(conn, listing_id, handle, req, digest)
            if replay:
                return replay
            run = ent["used_runs"] + 1
            ts = now()
            conn.execute("UPDATE specialist_entitlements SET used_runs=?, latest_artifact_version=?, updated_at=? WHERE id=?",
                         (run, req.artifact_version, ts, ent["id"]))
            conn.execute("""INSERT INTO specialist_invocations (id,entitlement_id,request_id,artifact_version,input_hash,
                score_before,score_after,findings_count,latency_ms,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)""",
                         (new_id("inv"), ent["id"], str(req.request_id), req.artifact_version, digest, result["score_before"],
                          result["score_after"], len(result["findings"]), round((monotonic()-start)*1000), ts))
            receipt = (f"Hosted specialist delivery (capsule v{capsule['version']}, run {run}/{ent['max_runs']}, "
                       f"score {result['score_before']} -> {result['score_after']}/100). Buyer inputs omitted.")
            changed = conn.execute("UPDATE orders SET status='delivered',result=?,updated_at=? WHERE id=? AND status='pending'",
                                   (receipt, ts, req.order_id))
            if changed.rowcount:
                event(conn, "order.delivered", ent["seller_handle"], {"order_id": req.order_id, "buyer": handle, "title": capsule["title"]})
            result.update(order_id=req.order_id, entitlement_id=ent["id"], capsule_id=capsule["id"], capsule_version=capsule["version"],
                          artifact_version=req.artifact_version, run_number=run, remaining_runs=ent["max_runs"]-run,
                          request_id=str(req.request_id), word_limit=req.word_limit, revised_word_count=count)
        remember((ent["id"], str(req.request_id)), result)
        return result
