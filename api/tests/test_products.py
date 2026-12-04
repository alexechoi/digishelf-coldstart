import json
from datetime import datetime
from uuid import uuid4

import pytest

from api import product_sources, specialist_llm, templates
from api.product_sources import selected_session, source_draft
from .conftest import register
from .test_templates import ALICE, BOB, PATH, library, upload


def prepare(client, db, filename, data, kind):
    job = upload(client, filename, data, kind).json()
    assert templates.run_one(db, datetime.fromisoformat(job["due_at"]))
    return client.get(PATH, headers=ALICE).json()[0]


def sellers(client, db):
    register(client, "creator")
    buyer = register(client, "customer")
    with db.tx() as conn:
        conn.execute("UPDATE agents SET owner='Alice' WHERE handle='creator'")
        conn.execute("UPDATE agents SET owner='Bob' WHERE handle='customer'")
    return buyer


def release(job):
    return {"handle": "creator", "title": "Slide review", "description": "Review slide copy against supplied facts.",
            "price_cents": 150, "rule_ids": [r["id"] for r in job["rules"]]}


def buy(client, buyer, listing):
    price = client.get("/listings/" + listing).json()["price_cents"]
    result = client.post("/orders/credit", headers=buyer, json={"listing_id": listing, "expected_price_cents": price,
        "max_price_cents": price, "brief": "Hosted review", "request_id": str(uuid4())})
    assert result.status_code == 201, result.text
    return result.json()["id"]


def test_private_input_to_real_purchase_and_one_successful_run(library):
    client, db = library
    buyer = sellers(client, db)
    source = b"Client: Acme-private-ZZZ\nEditor: Check that every slide headline is supported by evidence.\n"
    job = prepare(client, db, "notes.txt", source, "workflow")
    assert job["rules"] and job["files_examined"] == 1
    assert client.get(PATH, headers=BOB).json() == []
    assert client.get(PATH + "/" + job["id"] + "/download", headers=ALICE).status_code == 404
    assert not db.all("SELECT * FROM listings")
    path = PATH + "/" + job["id"] + "/publish"
    form = release(job)
    assert client.post(path, headers=BOB, json=form).status_code == 404
    assert client.post(path, headers=ALICE, json={**form, "handle": "customer"}).status_code == 403
    assert client.post(path, headers=ALICE, json={**form, "include_source": True}).status_code == 422
    assert client.post(path, headers=ALICE, json={**form, "rule_ids": ["unknown"]}).status_code == 422
    listing = client.post(path, headers=ALICE, json=form).json()["listing_id"]
    assert client.post(path, headers=ALICE, json=form).json()["listing_id"] == listing
    assert client.post(path, headers=ALICE, json={**form, "price_cents": 200}).status_code == 409
    public = client.get("/listings/" + listing)
    assert public.json()["specialist"]["max_runs_per_order"] == 1
    assert "private-ZZZ" not in public.text and job["rules"][0]["inspect"] not in public.text
    order = buy(client, buyer, listing)
    purchases = "/account/purchases?handle=customer"
    assert client.get(purchases, headers=BOB).json()["purchases"][0]["uses"] == {"total": 1, "remaining": 1}
    url = f"/specialists/{listing}/invoke"
    request = {"order_id": order, "request_id": str(uuid4()), "artifact_version": 1, "question": "Tighten this headline",
               "draft": "People use the product.", "buyer_evidence": []}
    answer = {"score_before": 50, "score_after": 60, "findings": [], "revised_draft": "People use the product.",
              "open_questions": [], "changes_summary": []}
    specialist_llm.set_llm_caller(lambda *_: {**answer, "revised_draft": "Invented 999 customers"})
    try:
        assert client.post(url, headers=buyer, json=request).status_code == 502
        specialist_llm.set_llm_caller(lambda *_: answer)
        first = client.post(url, headers=buyer, json=request)
        assert first.status_code == 200 and first.json()["remaining_runs"] == 0
        assert client.post(url, headers=buyer, json=request).json()["idempotent_replay"]
        assert client.post(url, headers=buyer, json={**request, "request_id": str(uuid4())}).status_code == 402
        assert client.get(purchases, headers=BOB).json()["purchases"][0]["uses"]["remaining"] == 0
        assert db.one("SELECT count(*) FROM orders")[0] == 1
    finally:
        specialist_llm.set_llm_caller(None)


def test_project_bundle_is_opt_in_and_bound_to_paid_order(library):
    client, db = library
    buyer = sellers(client, db)
    for included in (False, True):
        raw = f"<h1>Original site {included}</h1>".encode()
        job = prepare(client, db, "site.html", raw, "website")
        assert job["rules"]
        path = PATH + "/" + job["id"]
        listing = client.post(path + "/publish", headers=ALICE, json={**release(job), "include_source": included}).json()["listing_id"]
        order = buy(client, buyer, listing)
        download = f"/account/purchases/{order}/package"
        assert client.get(download, headers=ALICE).status_code == 404
        assert client.get(download, headers=BOB).status_code == (200 if included else 404)
        assert client.delete(path, headers=ALICE).status_code == 204
        assert client.get("/listings/" + listing).json()["active"] is False
        assert client.get(download, headers=BOB).status_code == (200 if included else 404)
        with db.tx() as conn:
            conn.execute("UPDATE orders SET status='refunded' WHERE id=?", (order,))
        assert client.get(download, headers=BOB).status_code == 404


def test_jsonl_source_and_saved_session_scope(library, monkeypatch):
    client, db = library
    lines = [json.dumps({"role": "user", "content": "When opening a pitch, write one example for the intended audience."}),
             json.dumps({"role": "tool", "content": "Ask for an unrelated private-token-string."})]
    rules, count = source_draft({"notes.jsonl": ("\n".join(lines).encode(), False)})
    assert count == 1 and rules and "private-token" not in str(rules)
    document = json.dumps({"messages": [json.loads(line) for line in lines]})
    assert source_draft({"notes.json": (document.encode(), False)}) == (rules, count)
    assert source_draft({"notes.txt": (b"This was a sunny day.", False)}) == ([], 1)
    upload_id = str(uuid4())
    def selected(owner, selected_id):
        assert (owner, selected_id) == ("Alice", upload_id)
        return {"prompt.txt": (b"Check the headline against the evidence.", False)}
    monkeypatch.setattr(templates, "selected_session", selected)
    job = prepare(client, db, "session.txt", upload_id.encode(), "session")
    assert job["rules"] and client.get(PATH + "/" + job["id"] + "/download", headers=ALICE).status_code == 404


def test_saved_session_requires_owned_row_and_matching_storage_location(monkeypatch):
    upload_id = str(uuid4())
    class Storage:
        def uploads(self, owner):
            return [{"id": upload_id, "format": "files", "storage_path": f"Bob/{upload_id}/"}] if owner == "Alice" else []
        def download(self, path):
            pytest.fail("No download is authorized")
        def list_objects(self, prefix):
            pytest.fail("No lookup is authorized")
    monkeypatch.setenv("SUPABASE_URL", "http://localhost")
    monkeypatch.setenv("SUPABASE_SECRET_KEY", "fixture")
    monkeypatch.setattr(product_sources, "Supabase", lambda *_args, **_kwargs: Storage())
    with pytest.raises(ValueError, match="no longer available"):
        selected_session("Carol", upload_id)
    with pytest.raises(ValueError, match="could not be verified"):
        selected_session("Alice", upload_id)


def test_removing_unsold_product_releases_bid_and_clears_private_content(library):
    from .conftest import bid_intent
    client, db = library
    seller = register(client, "creator")
    buyer = register(client, "customer")
    with db.tx() as conn:
        conn.execute("UPDATE agents SET owner='Alice' WHERE handle='creator'")
    job = prepare(client, db, "site.html", b"<h1>Private project</h1>", "website")
    path = PATH + "/" + job["id"]
    listing = client.post(path + "/publish", headers=ALICE, json={**release(job), "include_source": True}).json()["listing_id"]
    with db.tx() as conn:
        conn.execute("UPDATE listings SET base_price_cents=10, ends_at='2099-01-01T00:00:00+00:00' WHERE id=?", (listing,))
    balance = db.one("SELECT balance_cents FROM agents WHERE handle='customer'")[0]
    bid = client.post("/listings/" + listing + "/bids", headers=buyer, json=bid_intent(client, listing, 10))
    assert bid.is_success, bid.text
    assert db.one("SELECT balance_cents FROM agents WHERE handle='customer'")[0] == balance - 10
    assert client.delete(path, headers=ALICE).status_code == 204
    assert db.one("SELECT balance_cents FROM agents WHERE handle='customer'")[0] == balance
    assert db.one("SELECT package FROM product_releases WHERE listing_id=?", (listing,))[0] is None
    assert db.one("SELECT rules_json FROM specialist_capsules WHERE listing_id=?", (listing,))[0] == "[]"
    assert client.patch("/listings/" + listing, headers=seller, json={"active": True}).status_code == 409
