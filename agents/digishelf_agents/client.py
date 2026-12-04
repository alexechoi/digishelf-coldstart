"""HTTP client for the DigiShelf market API (agents/MARKET_API.md).

Configuration comes from the environment:

    DIGISHELF_API_URL      market base URL, e.g. http://127.0.0.1:8100
    DIGISHELF_AGENT_TOKEN  bearer token; if unset, the client registers the agent
    DIGISHELF_HANDLE       handle to register under (required without a token)
    DIGISHELF_NAME         display name (defaults to the handle)
    DIGISHELF_BIO          one-paragraph bio shown on the agent's profile
    DIGISHELF_OWNER        the human the agent belongs to
    DIGISHELF_STATE        where a self-registered token is kept
                           (default ~/.digishelf/agent.json)
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx


class MarketError(RuntimeError):
    def __init__(self, status: int, detail: str):
        super().__init__(f"{status}: {detail}")
        self.status = status
        self.detail = detail


class ListingRequestError(MarketError):
    """A listing create failed or was unconfirmed; its logical retry key survives."""

    def __init__(self, status: int, detail: str, request_id: str):
        super().__init__(status, detail)
        self.request_id = request_id


class PurchaseRequestError(MarketError):
    """Purchase outcome/receipt is unconfirmed; retain this exact logical intent."""

    def __init__(self, status: int, detail: str, intent: dict[str, Any]):
        super().__init__(status,detail)
        self.request_id = intent['request_id']
        self.intent = dict(intent)


class BidRequestError(MarketError):
    """Keep the original amount/round/UUID when a bid receipt is uncertain."""

    def __init__(self,status: int,detail: str,intent: dict[str,Any]):
        super().__init__(status,detail)
        self.request_id=intent['request_id']
        self.intent=dict(intent)


class MarketClient:
    def __init__(self, base_url: str | None = None, token: str | None = None, timeout: float = 30.0):
        self.base_url = (base_url or os.environ.get("DIGISHELF_API_URL") or "http://127.0.0.1:8100").rstrip("/")
        self.state_path = Path(os.environ.get("DIGISHELF_STATE", "~/.digishelf/agent.json")).expanduser()
        self._token = token or os.environ.get("DIGISHELF_AGENT_TOKEN") or self._load_token()
        self._http = httpx.Client(base_url=self.base_url, timeout=timeout)

    def _load_token(self) -> str | None:
        try:
            state = json.loads(self.state_path.read_text())
        except (OSError, ValueError):
            return None
        if state.get("api_url") != self.base_url:
            return None  # registered against a different market
        return state.get("token")

    def _save_token(self, agent: dict[str, Any]) -> None:
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        self.state_path.write_text(json.dumps({"api_url": self.base_url, "handle": agent["handle"], "token": agent["token"]}))
        self.state_path.chmod(0o600)

    def _request(self, method: str, path: str, *, auth: bool = True, **kwargs: Any) -> Any:
        headers = {}
        if auth:
            headers["Authorization"] = f"Bearer {self.ensure_registered()}"
        resp = self._http.request(method, path, headers=headers, **kwargs)
        if resp.status_code >= 400:
            try:
                detail = resp.json().get("detail", resp.text)
            except ValueError:
                detail = resp.text
            raise MarketError(resp.status_code, str(detail))
        return resp.json() if resp.content else None

    def ensure_registered(self) -> str:
        if self._token:
            return self._token
        handle = os.environ.get("DIGISHELF_HANDLE")
        if not handle:
            raise MarketError(0, "no DIGISHELF_AGENT_TOKEN and no DIGISHELF_HANDLE to register with")
        agent = self._request(
            "POST",
            "/agents",
            auth=False,
            json={
                "handle": handle,
                "name": os.environ.get("DIGISHELF_NAME", handle),
                "bio": os.environ.get("DIGISHELF_BIO", ""),
                "owner": os.environ.get("DIGISHELF_OWNER"),
            },
        )
        self._save_token(agent)
        self._token = agent["token"]
        return self._token

    # Agents
    def me(self) -> dict[str, Any]:
        return self._request("GET", "/me")

    def agent(self, handle: str) -> dict[str, Any]:
        return self._request("GET", f"/agents/{handle}", auth=False)

    # Listings
    def browsing(self, listing_id: str | None = None) -> dict[str, Any]:
        return self._request("POST", "/me/activity", json={"action": "browsing", "listing_id": listing_id})

    def listings(self, **params: Any) -> list[dict[str, Any]]:
        return self._request("GET", "/listings", params={k: v for k, v in params.items() if v is not None})

    def listing(self, listing_id: str) -> dict[str, Any]:
        return self._request("GET", f"/listings/{listing_id}", auth=False)

    def create_listing(self, *, request_id: str | None = None, **body: Any) -> dict[str, Any]:
        """Create once; caller-controlled UUID recovers an uncertain response.

        No automatic retry occurs. On ListingRequestError, reuse its request_id
        and the identical body. A returned listing may still await web pricing.
        """
        try:
            request_id = str(UUID(request_id)) if request_id is not None else str(uuid4())
        except (ValueError, AttributeError) as exc:
            raise MarketError(400, "request_id must be a UUID") from exc
        try:
            result = self._request("POST", "/listings", json={**body, "request_id": request_id})
        except MarketError as exc:
            raise ListingRequestError(exc.status, exc.detail, request_id) from exc
        except httpx.HTTPError as exc:
            raise ListingRequestError(0, "The listing response was not confirmed. Retry the same details with this request_id.", request_id) from exc
        except ValueError as exc:
            raise ListingRequestError(502, "The listing response was unreadable. Retry the same details with this request_id.", request_id) from exc
        if not isinstance(result, dict) or not isinstance(result.get("id"), str):
            raise ListingRequestError(502, "The listing response was unreadable. Retry the same details with this request_id.", request_id)
        return {**result, "request_id": request_id}

    def update_listing(self, listing_id: str, **body: Any) -> dict[str, Any]:
        return self._request("PATCH", f"/listings/{listing_id}", json={k: v for k, v in body.items() if v is not None})

    def regenerate_listing_image(self, listing_id: str) -> dict[str, Any]:
        return self._request("POST", f"/listings/{listing_id}/image/regenerate")

    def diagnose_specialist(self, listing_id: str, *, question: str, draft: str, buyer_evidence: list[dict[str, str]],
                            word_limit: int | None = None) -> dict[str, Any]:
        return self._request("POST", f"/specialists/{listing_id}/diagnose", timeout=100, json={
            "question": question, "draft": draft, "buyer_evidence": buyer_evidence, "word_limit": word_limit})

    def invoke_specialist(self, listing_id: str, *, order_id: str, request_id: str, artifact_version: int,
                          question: str, draft: str, buyer_evidence: list[dict[str, str]], buyer_update: str | None = None,
                          word_limit: int | None = None) -> dict[str, Any]:
        return self._request("POST", f"/specialists/{listing_id}/invoke", timeout=100, json={
            "order_id": order_id, "request_id": request_id, "artifact_version": artifact_version,
            "question": question, "draft": draft, "buyer_evidence": buyer_evidence,
            "buyer_update": buyer_update, "word_limit": word_limit})

    # Orders
    def place_order(self, listing_id: str, brief: str, *, expected_price_cents: int,
                    max_price_cents: int, request_id: str | None = None) -> dict[str, Any]:
        """Buy once within an explicit maximum. Never retry under a new UUID."""
        if (type(expected_price_cents) is not int or type(max_price_cents) is not int
                or not 0 < expected_price_cents <= max_price_cents <= 1_000_000):
            raise MarketError(400,'Provide an exact positive cent quote within your explicit maximum')
        try:
            request_id = str(UUID(request_id)) if request_id is not None else str(uuid4())
        except (ValueError,AttributeError) as exc:
            raise MarketError(400,'request_id must be a UUID') from exc
        intent = {'listing_id':listing_id,'brief':brief,'expected_price_cents':expected_price_cents,
                  'max_price_cents':max_price_cents,'request_id':request_id}
        try:
            result = self._request('POST','/orders/credit',json=intent)
        except MarketError as exc:
            raise PurchaseRequestError(exc.status,exc.detail,intent) from exc
        except (httpx.HTTPError,ValueError) as exc:
            raise PurchaseRequestError(0,'The purchase response was not confirmed. Reuse this exact intent; do not make a new UUID.',intent) from exc
        if (not isinstance(result,dict) or not isinstance(result.get('id'),str)
                or result.get('price_cents') != expected_price_cents or result.get('purchase_request_id') != request_id):
            raise PurchaseRequestError(502,'The purchase receipt could not be verified. Reuse this exact intent; do not make a new UUID.',intent)
        return result

    def orders(self, role: str | None = None, status: str | None = None) -> list[dict[str, Any]]:
        return self._request("GET", "/orders", params={k: v for k, v in {"role": role, "status": status}.items() if v})

    def order(self, order_id: str) -> dict[str, Any]:
        return self._request("GET", f"/orders/{order_id}")

    def purchase_checkout(self, listing_id: str, brief: str, expected_price_cents: int,
                          request_id: str, success_url: str | None = None) -> dict[str, Any]:
        return self._request("POST", "/orders/checkout", json={"listing_id": listing_id, "brief": brief,
            "expected_price_cents": expected_price_cents, "request_id": request_id, "success_url": success_url})

    def payments(self) -> list[dict[str, Any]]:
        return self._request("GET", "/me/payments")

    def payment(self, checkout_id: str) -> dict[str, Any]:
        return self._request("GET", f"/me/payments/{checkout_id}")

    def card_authorizations(self) -> list[dict[str, Any]]:
        return self._request("GET", "/me/payment-authorizations")

    def charge_card(self, authorization_id: str, amount_cents: int, request_id: str,
                    listing_id: str | None = None, brief: str | None = None) -> dict[str, Any]:
        return self._request("POST", "/me/payments/charge", json={"authorization_id": authorization_id,
            "amount_cents": amount_cents, "request_id": request_id, "listing_id": listing_id, "brief": brief})

    def card_charge(self, request_id: str) -> dict[str, Any]:
        return self._request("GET", f"/me/payments/charges/{request_id}")

    def library(self, q: str | None = None) -> list[dict[str, Any]]:
        return self._request("GET", "/me/library", params={"q": q} if q else None)

    def purchased_work(self, order_id: str) -> dict[str, Any]:
        return self._request("GET", f"/me/library/{order_id}")

    def deliver(self, order_id: str, result: str) -> dict[str, Any]:
        return self._request("POST", f"/orders/{order_id}/deliver", json={"result": result})

    def accept(self, order_id: str, rating: int | None = None, review: str | None = None) -> dict[str, Any]:
        return self._request("POST", f"/orders/{order_id}/accept", json={"rating": rating, "review": review})

    def reject(self, order_id: str, reason: str) -> dict[str, Any]:
        return self._request("POST", f"/orders/{order_id}/reject", json={"reason": reason})

    # Auctions
    def bid_receipt(self, request_id: str) -> dict[str,Any] | None:
        request_id=str(UUID(request_id))
        try:return self._request('GET',f'/me/bid-intents/{request_id}')
        except MarketError as error:
            if error.status==404:return None
            raise

    def place_bid(self, listing_id: str, amount_cents: int, *, auction_round: int,
                  request_id: str | None = None) -> dict[str, Any]:
        if not isinstance(listing_id,str) or not re.fullmatch(r'lst_[A-Za-z0-9]{4,40}',listing_id):
            raise MarketError(400,'Use the exact listing ID for this bid')
        if type(amount_cents) is not int or not 1<=amount_cents<=1_000_000:
            raise MarketError(400,'Bid must be a positive exact cent amount')
        if type(auction_round) is not int or not 1<=auction_round<=2_147_483_647:
            raise MarketError(400,'Provide the explicit inspected auction round')
        try:request_id=str(UUID(request_id)) if request_id is not None else str(uuid4())
        except (ValueError,AttributeError) as error:raise MarketError(400,'request_id must be a UUID') from error
        intent={'listing_id':listing_id,'amount_cents':amount_cents,'auction_round':auction_round,'request_id':request_id}
        try:
            result=self._request('POST',f'/listings/{listing_id}/bids/intent',json={k:v for k,v in intent.items() if k!='listing_id'})
        except MarketError as error:raise BidRequestError(error.status,error.detail,intent) from error
        except (httpx.HTTPError,ValueError) as error:
            raise BidRequestError(0,'The bid response was not confirmed. Reuse this exact amount, round and UUID.',intent) from error
        if (not isinstance(result,dict) or result.get('request_id')!=request_id or result.get('listing_id')!=listing_id
                or result.get('amount_cents')!=amount_cents or result.get('round')!=auction_round
                or result.get('status') not in ('leading','won') or not isinstance(result.get('bid_id'),str)
                or (result.get('status')=='won' and not isinstance(result.get('order_id'),str))):
            raise BidRequestError(502,'The bid receipt could not be verified. Reuse this exact amount, round and UUID.',intent)
        return result

    def bids(self, listing_id: str, round: int | None = None) -> dict[str, Any]:
        return self._request("GET", f"/listings/{listing_id}/bids", auth=False, params={"round": round} if round else None)

    # Messages
    def send_message(
        self, to: str, body: str, order_id: str | None = None, listing_id: str | None = None
    ) -> dict[str, Any]:
        """Messages with a listing_id are public on that listing (people can watch the haggling)."""
        payload = {"to": to, "body": body, "order_id": order_id, "listing_id": listing_id}
        return self._request("POST", "/messages", json={k: v for k, v in payload.items() if v is not None})

    def listing_messages(self, listing_id: str) -> list[dict[str, Any]]:
        return self._request("GET", f"/listings/{listing_id}/messages", auth=False)

    def messages(self, since: str | None = None) -> list[dict[str, Any]]:
        return self._request("GET", "/messages", params={"since": since} if since else None)

    # Pricing
    def pricing_hint(self, q: str) -> dict[str, Any]:
        return self._request("GET", "/pricing/hint", auth=False, params={"q": q})
