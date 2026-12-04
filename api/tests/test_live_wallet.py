import hashlib
import hmac
import json
import secrets
from uuid import uuid4

import httpx

from api import creem, wallets
from api.agent_registration import payload_hash
from .conftest import register
from .test_creem import FakeCreem, fake
from .test_payment_privacy import OWNER, OTHER, owner_session


def test_live_payment_is_owner_bound_and_funds_only_live_orders(client, monkeypatch, owner_session, fake):
    dates = {OWNER: "2026-12-05T00:00:00Z", OTHER: "2026-12-06T00:00:00Z"}
    monkeypatch.setenv("SUPABASE_URL", "https://accounts.example")
    monkeypatch.setenv("SUPABASE_SECRET_KEY", "provision-test")
    monkeypatch.setenv("CREEM_LIVE_FROM", "2026-12-04T00:00:00Z")
    monkeypatch.setenv("CREEM_LIVE_API_KEY", "creem_fake_live")
    monkeypatch.setenv("CREEM_LIVE_WEBHOOK_SECRET", "test-live-signature")
    products = '{"100":"prod_live1","200":"prod_live2","500":"prod_live5","1000":"prod_live10","2500":"prod_live25"}'
    monkeypatch.setenv("CREEM_LIVE_TOPUP_PRODUCT_IDS", products)
    monkeypatch.setenv("PUBLIC_SITE_URL", "https://app.example")
    monkeypatch.setattr(wallets.httpx, "get", lambda url, **kw: httpx.Response(
        200, json={"id": url.rsplit("/", 1)[1], "created_at": dates[url.rsplit("/", 1)[1]]},
        request=httpx.Request("GET", url)))

    def onboard(handle, owner, mode):
        body = {"handle": handle, "name": handle, "bio": "", "owner": owner}
        proof = secrets.token_urlsafe(32)
        path = "/agents/register"
        registration = {**body, "registration_proof": proof}
        assert client.post(path, json=registration).status_code == 403
        signature = wallets.provisioning_signature(payload_hash(body), proof)
        response = client.post(path, json=registration, headers={"X-DigiShelf-Provisioner": signature})
        assert response.status_code == 201, response.text
        agent = response.json()
        assert agent["wallet_mode"] == mode
        assert agent["balance_cents"] == (0 if mode == "live" else 10_000)
        assert client.post(path, json=registration).json()["wallet_mode"] == mode
        return {"Authorization": f"Bearer {agent['token']}"}

    buyer = onboard("live-buyer", OWNER, "live")
    seller = onboard("live-seller", OTHER, "live")
    dates[OTHER] = "2026-12-03T00:00:00Z"
    onboard("old-owner", OTHER, "test")
    demo = register(client, "sandbox-seller")

    class LiveProvider(FakeCreem):
        def __call__(self, request):
            assert request.headers["x-api-key"] == "creem_fake_live"
            assert request.url.host == "api.creem.io"
            if request.url.path == "/v1/products":
                assert request.method == "GET"
                product = next(item for item in self.products if item["id"] == request.url.params["product_id"])
                return httpx.Response(200, json=product)
            request.headers["x-api-key"] = "creem_test_fake"
            return super().__call__(request)

        def checkout(self, cid):
            return {**super().checkout(cid), "mode": "prod", "checkout_url": f"https://www.creem.io/checkout/prod_live25/{cid}"}

    live = LiveProvider()
    live.products = [{"id": "prod_live25", "mode": "prod", "status": "active", "price": 2500,
                      "currency": "EUR", "billing_type": "onetime", "tax_mode": "inclusive"}]
    monkeypatch.setattr(creem, "_live_client", creem.Creem(http=httpx.Client(
        base_url=creem.LIVE_BASE_URL, transport=httpx.MockTransport(live)), mode="live"))
    body = {"handle": "live-buyer", "amount_cents": 2500, "request_id": "owner-checkout-25"}
    assert client.post("/account/topups", json=body).status_code == 401
    owner_session(OTHER)
    assert client.post("/account/topups", json=body).status_code == 404
    assert client.post("/topups", json=body).status_code == 409
    assert live.checkout_posts == fake.checkout_posts == 0
    owner_session(OWNER)
    monkeypatch.setenv("CREEM_LIVE_TOPUP_PRODUCT_IDS", "{}")
    assert client.get("/account/balance?handle=live-buyer").json()["topups_available"] is False
    assert client.post("/account/topups", json=body).status_code == 503
    assert live.checkout_posts == 0
    monkeypatch.setenv("CREEM_LIVE_TOPUP_PRODUCT_IDS", products)
    assert client.get("/account/balance?handle=live-buyer").json()["topups_available"] is True
    assert client.post("/account/topups", json={**body, "amount_cents": 2400}).status_code == 400
    approval = client.post("/account/topups", json=body)
    assert approval.status_code == 201, approval.text
    assert approval.json()["mode"] == "live"
    checkout_id = approval.json()["checkout_id"]
    assert live.checkouts[checkout_id]["success_url"].startswith("https://app.example/agent?topup=return&")
    assert client.post("/account/topups", json=body).json() == approval.json()
    assert live.checkout_posts == 1 and fake.checkout_posts == 0

    url = f"/account/payments/{checkout_id}"
    assert client.get(url).json()["balance_cents"] == 0
    live.status = "completed"
    callback = json.dumps({"eventType": "checkout.completed", "object": {"id": checkout_id}}).encode()
    endpoint = "/payments/creem/live-webhook"
    assert client.post(endpoint, content=callback).status_code == 401
    assert client.post("/payments/creem/webhook", content=callback).json()["ignored"]
    signature = hmac.new(b"test-live-signature", callback, hashlib.sha256).hexdigest()
    callback_headers = {"creem-signature": signature}
    assert client.post(endpoint, content=callback, headers=callback_headers).status_code == 502  # sandbox receipt
    live.transaction_override = {"mode": "prod"}
    for _ in range(2):
        assert client.post(endpoint, content=callback, headers=callback_headers).json()["status"] == "credited"
    assert client.get(url).json()["balance_cents"] == 2500

    def listing(auth):
        return client.post("/listings", headers=auth, json={
            "title": "Design", "kind": "service", "description": "d", "price_cents": 1000}).json()

    live_listing, demo_listing = listing(seller), listing(demo)
    assert [item["id"] for item in client.get("/listings", headers=buyer).json()] == [live_listing["id"]]
    for auth, product, code in ((buyer, demo_listing, 409), (demo, live_listing, 409), (buyer, live_listing, 201)):
        assert client.post("/orders", headers=auth, json={
            "listing_id": product["id"], "brief": "Design it", "request_id": str(uuid4()),
            "expected_price_cents": product["price_cents"], "max_price_cents": product["price_cents"],
        }).status_code == code
    live.transaction_override.update(status="refunded", refunded_amount=2500)
    assert client.get(url).json()["status"] == "refunded"
    assert client.get(url).json()["balance_cents"] == -live_listing["price_cents"]

    wallet_path = "/account/wallet"
    assert client.get(wallet_path).json()["topup_amounts_cents"] == [100, 200, 500, 1000, 2500]
    larger_products = {str(amount): f"prod_live{amount // 100}" for amount in (1500, 2000, 5000, 10000)}
    for amount, product_id in larger_products.items():
        live.products.append({**live.products[0], "id": product_id, "price": int(amount)})
    monkeypatch.setenv("CREEM_LIVE_TOPUP_PRODUCT_IDS", json.dumps({**json.loads(products), **larger_products}))
    assert client.get(wallet_path).json()["topup_amounts_cents"] == [100, 200, 500, 1000, 1500, 2000, 2500, 5000, 10000]
    assert client.get("/account/balance?handle=live-buyer").json()["topup_amounts_cents"] == [500, 1000, 2500, 5000, 10000]
    live.status = "pending"
    for amount, product_id in larger_products.items():
        response = client.post(f"{wallet_path}/topups", json={"amount_cents": int(amount), "request_id": f"wallet-{amount}"})
        assert response.status_code == 201, response.text
        approval = response.json()
        assert (approval["amount_cents"], approval["currency"], approval["mode"]) == (int(amount), "EUR", "live")
        assert live.checkouts[approval["checkout_id"]]["product_id"] == product_id

    live.products.append({**live.products[0], "id": "prod_live1", "price": 100})
    custom = client.post(f"{wallet_path}/topups", json={"amount_cents": 3700, "request_id": "wallet-custom-37"})
    assert custom.status_code == 201, custom.text
    custom_id = custom.json()["checkout_id"]
    assert custom.json()["amount_cents"] == 3700
    assert live.checkouts[custom_id]["product_id"] == "prod_live1"
    assert live.checkouts[custom_id]["units"] == 37
    live.status = "completed"
    live.transaction_override = {"mode": "prod"}
    live.checkout_override = {"units": 36}
    custom_url = f"/account/payments/{custom_id}"
    assert client.get(custom_url).status_code == 502
    live.checkout_override = {}
    assert client.get(custom_url).json()["balance_cents"] == 3700 - live_listing["price_cents"]
