"""Publish owner-selected procedures as one-use DigiSelf skills."""
import hashlib
import json
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from .db import Database, get_db
from .market import get_pricer
from .owner_auth import current_owner
from .specialists import Publish, save_capsule
from .template_packages import MIB

router = APIRouter(tags=["products"])
Owner = Annotated[str, Depends(current_owner)]
Db = Annotated[Database, Depends(get_db)]


class Release(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    handle: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,39}$")
    title: str = Field(min_length=3, max_length=100)
    description: str = Field(min_length=5, max_length=500)
    price_cents: int = Field(strict=True, gt=0, le=1_000_000)
    rule_ids: list[str] = Field(min_length=1, max_length=8)
    include_source: bool = False


@router.post("/account/templates/{job_id}/publish")
def publish_product(job_id: str, body: Release, owner: Owner, db: Db, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    terms_json = {**body.model_dump(), "rule_ids": sorted(body.rule_ids)}
    fingerprint = hashlib.sha256(json.dumps(terms_json, sort_keys=True).encode()).hexdigest()
    with db.tx() as conn:
        job = conn.execute("""SELECT j.kind, j.status, d.rules_json FROM template_jobs j
            LEFT JOIN product_drafts d ON j.id=d.job_id WHERE j.id=? AND j.owner=?""", (job_id, owner)).fetchone()
        if not job:
            raise HTTPException(404, "Submission not found.")
        if not conn.execute("SELECT id FROM agents WHERE handle=? AND owner=? AND token_hash IS NOT NULL", (body.handle, owner)).fetchone():
            raise HTTPException(403, "Publish with your own launched DigiSelf.")
        prior = conn.execute("SELECT listing_id, request_hash FROM product_releases WHERE job_id=?", (job_id,)).fetchone()
        if prior:
            if prior["request_hash"] != fingerprint:
                raise HTTPException(409, "This submission was already published with different terms.")
            return {"listing_id": prior["listing_id"]}
        if job["status"] != "ready" or not job["rules_json"]:
            raise HTTPException(409, "Your skill draft is not ready.")
        if body.include_source and job["kind"] not in ("software", "website"):
            raise HTTPException(422, "Workflow source material stays private.")
        chosen = set(body.rule_ids)
        rules = [rule for rule in json.loads(job["rules_json"]) if rule["id"] in chosen]
        if len(rules) != len(body.rule_ids):
            raise HTTPException(422, "Select procedures from this draft.")
        if body.include_source:
            retained = conn.execute("""SELECT COALESCE(SUM(length(r.package)),0) FROM product_releases r
                JOIN listings l ON l.id=r.listing_id JOIN agents a ON a.handle=l.seller WHERE a.owner=?""", (owner,)).fetchone()[0]
            size = conn.execute("SELECT length(artifact) FROM template_jobs WHERE id=?", (job_id,)).fetchone()[0]
            if retained + size > 64 * MIB:
                raise HTTPException(429, "Published project downloads can total up to 64 MiB per creator.")
        terms = "Includes one hosted use." + (" Includes the editable project ZIP." if body.include_source else "")
        capsule = Publish(slug="source-" + job_id.replace("_", "-"), title=body.title.strip(),
                          public_summary=body.description.strip() + " " + terms,
                          price_cents=body.price_cents, tags=["workflow", job["kind"]], max_runs_per_order=1,
                          required_inputs=["question", "draft", "buyer_evidence"], rules=rules,
                          rubric=[{"id": "application", "label": "Applying the method", "weight": 100,
                                   "criteria": "Apply the selected procedures to the buyer's draft and supplied evidence."}],
                          skill_md="Apply the approved procedures to the buyer's task. Ask for missing facts.")
        hint = get_pricer(db).cached_floor_hint(capsule.title, "skill", capsule.tags)
        saved = save_capsule(conn, capsule, body.handle, hint)
        conn.execute("""INSERT INTO product_releases (job_id, listing_id, capsule_id, request_hash, package)
            SELECT id, ?, ?, ?, CASE WHEN ? THEN artifact END FROM template_jobs WHERE id=?""",
            (saved["listing_id"], saved["capsule_id"], fingerprint, body.include_source, job_id))
        if body.include_source:
            conn.execute("INSERT INTO listing_skill_artifacts VALUES (?,?)",
                         (saved["listing_id"], "Your project ZIP is in Purchased. This order also includes one hosted workflow use."))
        return {"listing_id": saved["listing_id"]}


@router.get("/account/purchases/{order_id}/package")
def purchased_package(order_id: str, owner: Owner, db: Db):
    row = db.one("""SELECT r.package FROM orders o JOIN agents a ON a.handle=o.buyer
        JOIN specialist_entitlements e ON e.order_id=o.id JOIN product_releases r ON r.capsule_id=e.capsule_id
        WHERE o.id=? AND a.owner=? AND o.status IN ('delivered','completed') AND r.package IS NOT NULL""", (order_id, owner))
    if not row:
        raise HTTPException(404, "No project download is available for this order.")
    return Response(row["package"], media_type="application/zip", headers={
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        "Content-Disposition": f'attachment; filename="purchased-{order_id}.zip"'})
