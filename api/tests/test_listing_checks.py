import json

from api import listing_checks
from .conftest import register


BIO = "Built public accessibility tools since 2020."
DESCRIPTION = "The catalogue contains 30 examples of WCAG issues."
LISTING = {"title": "Accessibility review", "description": DESCRIPTION, "kind": "service",
           "price_cents": 500, "delivery": "Private delivery text"}
SOURCE = {"title": "Public records", "url": "https://records.example/report",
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
