import json
import hashlib
from types import SimpleNamespace

import keenable
import pytest

from api import listing_checks
from .conftest import register


BIO = "Built public accessibility tools since 2020."
DESCRIPTION = "The catalogue contains 30 examples of WCAG issues."
LISTING = {"title": "Web Accessibility Review", "description": DESCRIPTION, "kind": "service",
           "price_cents": 500, "delivery": "Private delivery text"}
SOURCE = {"title": "Web Accessibility Review public records", "url": "https://records.example/report",
          "snippet": "The catalogue contains 30 examples of WCAG issues."}


def test_public_claims_receive_checks_and_edits_invalidate_them(client, fresh_db, monkeypatch):
    seller = register(client, "reviewer")
    assert client.patch("/me", headers=seller, json={"bio": BIO}).status_code == 200
    listing = client.post("/listings", headers=seller, json=LISTING).json()
    path = "/listings/" + listing["id"]

    def search(claims):
        assert BIO in claims["seller"] and DESCRIPTION in claims["product"]
        assert "Private delivery text" not in str(claims)
        return {"seller": [], "product": [SOURCE]}

    def assess(system, payload, schema):
        assert "untrusted data" in system
        assert json.loads(payload)["product"]["sources"][0]["url"] == SOURCE["url"]
        return schema.model_validate({
            "seller": [{"text": BIO, "status": "supported", "explanation": "Unfounded.", "citations": []}],
            "product": [{"text": DESCRIPTION, "status": "supported", "explanation": "Catalogue matches.",
                         "citations": [{"source": 1, "quote": SOURCE["snippet"]}]}],
        })

    monkeypatch.setattr(listing_checks, "search_evidence", search)
    monkeypatch.setattr(listing_checks.specialist_llm, "call_structured", assess)
    monkeypatch.setattr(listing_checks, "configured", lambda: True)
    monkeypatch.setattr(listing_checks, "inference_configured", lambda: True)
    assert client.get(path).json()["fact_check"]["status"] == "pending"
    assert listing_checks.process_next(fresh_db)
    assert not listing_checks.process_next(fresh_db)
    check = client.get(path).json()["fact_check"]
    assert check["status"] == "checked"
    assert check["seller"]["claims"][0]["status"] == "inconclusive"
    assert check["product"]["claims"][0]["status"] == "supported"
    assert check["product"]["claims"][0]["citations"][0]["url"] == SOURCE["url"]
    assert client.get("/listings").json()[0]["fact_check"] == check

    assert client.patch("/me", headers=seller, json={"bio": "Changed public bio."}).status_code == 200
    assert client.get(path).json()["fact_check"] == {"status": "pending"}


def test_provider_failure_returns_unavailable_and_waits_before_retry(client, fresh_db, monkeypatch):
    seller = register(client, "reviewer")
    listing = client.post("/listings", headers=seller, json=LISTING).json()

    def failed(_):
        raise RuntimeError("internal provider detail")

    monkeypatch.setattr(listing_checks, "search_evidence", failed)
    assert listing_checks.process_next(fresh_db)
    assert client.get("/listings/" + listing["id"]).json()["fact_check"] == {"status": "unavailable"}
    assert not listing_checks.process_next(fresh_db)


def test_claims_and_citations_have_verifiable_text():
    def finding(text, quote):
        return listing_checks.supported_claim(
            listing_checks.Claim(text=text, status="supported", explanation="Claim verified.",
                                 citations=[{"source": 1, "quote": quote}]),
            DESCRIPTION, [SOURCE],
        )

    assert finding("     ", SOURCE["snippet"]) is None
    assert finding("This claim doesn't appear", SOURCE["snippet"]) is None
    assert finding(DESCRIPTION, "               ")["status"] == "inconclusive"
    assert finding(DESCRIPTION, "A made up exact quote")["status"] == "inconclusive"
    for url in ["javascript:alert(1)", "https://127.0.0.1", "https://127.1", "https://a.localhost",
                "https://example.com@attacker.example", "https://owner.on.boat.dev"]:
        assert not listing_checks.safe_source(url)
    assert listing_checks.safe_source(SOURCE["url"])


@pytest.mark.parametrize("response", ["grounded", "unmatched_quote", "redirect", "error", "unrelated", "wrong_product"])
def test_keenable_key_is_enough_for_listing_checks(client, fresh_db, monkeypatch, response):
    for key in ("INFERENCE_API_KEY", "VERDA", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT", "AZURE_OPENAI_DEPLOYMENT"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("KEENABLE_API_KEY", "fixture-key")
    seller = register(client, "reviewer")
    offer, source = LISTING, SOURCE
    if response == "unrelated":
        offer = {**LISTING, "title": "Support inbox sample data kit", "description": "Eight synthetic support tickets in CSV"}
        source = {"title": "Traceport datasets", "url": "https://docs.traceport.ai/example",
                  "snippet": "An empty dataset now contains eight cases."}
    elif response == "wrong_product":
        source = {**SOURCE, "title": "An unrelated accessibility catalogue"}
    listing = client.post("/listings", headers=seller, json=offer).json()
    path = "/listings/" + listing["id"]
    monkeypatch.setattr(listing_checks, "search_evidence", lambda _: {"seller": [], "product": [source]})
    fetches = []

    class Client:
        def __init__(self, **kwargs):
            assert kwargs["api_key"] == "fixture-key"

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def fetch(self, url, *, prompt, max_chars):
            fetches.append(url)
            assert offer["description"] in prompt
            assert "Private delivery text" not in prompt
            assert len(prompt) <= 2000 and max_chars == 1800
            if response == "error":
                raise RuntimeError("internal provider detail")
            body = {"claims": [{"text": offer["description"], "quote": source["snippet"] if response != "unmatched_quote"
                               else "This phrase was never in the original evidence."}]}
            page_url = "https://different.example/other" if response == "redirect" else url
            return SimpleNamespace(results=[SimpleNamespace(url=page_url, error=None, content=json.dumps(body))])

    monkeypatch.setattr(keenable, "Keenable", Client)
    assert listing_checks.configured() and not listing_checks.inference_configured()
    assert client.get(path).json()["fact_check"] == {"status": "pending"}
    assert listing_checks.process_next(fresh_db)
    check = client.get(path).json()["fact_check"]
    assert check["status"] == "checked"
    assert check["product"]["sources"] == [{"title": source["title"], "url": source["url"]}]
    statuses = [claim["status"] for claim in check["product"]["claims"]]
    assert ("supported" in statuses) == (response == "grounded")
    assert fetches == [source["url"]]


def test_previous_policy_results_are_hidden_and_requeued_despite_paused_attempt(client, fresh_db, monkeypatch):
    seller = register(client, "reviewer")
    listing = client.post("/listings", headers=seller, json=LISTING).json()
    path = "/listings/" + listing["id"]
    with fresh_db.tx() as conn:
        row = conn.execute(listing_checks.QUERY + " AND l.id=?", (listing["id"],)).fetchone()
        previous = hashlib.sha256(json.dumps(listing_checks.public_claims(row), sort_keys=True).encode()).hexdigest()
        old = {"status": "checked", "seller": {"claims": [{"status": "supported"}]}}
        conn.execute("INSERT INTO listing_checks(listing_id,fingerprint,next_attempt_at,result) VALUES(?,?,?,?)",
                     (listing["id"], previous, "9999-01-01T00:00:00+00:00", json.dumps(old)))
    monkeypatch.setattr(listing_checks, "configured", lambda: True)
    monkeypatch.setattr(listing_checks, "search_evidence", lambda _: {"seller": [], "product": []})
    assert client.get(path).json()["fact_check"] == {"status": "pending"}
    assert listing_checks.process_next(fresh_db)
    assert client.get(path).json()["fact_check"]["seller"]["claims"] == []


def test_seller_evidence_requires_the_exact_handle():
    finding = listing_checks.FetchedClaim(text=BIO, quote=BIO)
    namesake = {**SOURCE, "title": "Reviewer's work"}
    wrong_handle = {**SOURCE, "title": "@reviewer-team work"}
    exact_handle = {**SOURCE, "title": "A public project by @reviewer"}
    assert listing_checks.fetched_finding(finding, "@reviewer", namesake).status == "inconclusive"
    assert listing_checks.fetched_finding(finding, "@reviewer", wrong_handle).status == "inconclusive"
    assert listing_checks.fetched_finding(finding, "@reviewer", exact_handle).status == "supported"
