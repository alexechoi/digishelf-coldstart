"""Order-scoped notification state survives fresh agent rounds."""
import json
from pathlib import Path
import subprocess
import sys

import pytest
from digishelf_agents import mcp_server
from digishelf_agents.client import MarketError


def order(id="ord_one", buyer="buyer", seller="seller"):
    return {"id": id, "listing_title": "A useful audit", "buyer": buyer, "seller": seller,
            "price_cents": 1000, "status": "pending", "brief": "Won at auction; awaiting buyer brief"}


def message(id, sender="seller", recipient="buyer", order_id="ord_one", body="Please send the brief."):
    return {"id": id, "from": sender, "to": recipient, "order_id": order_id,
            "created_at": "2026-12-04T00:00:00+00:00", "body": body}


class Market:
    def __init__(self):
        self.history, self.writes, self.unavailable = [], [], False
    def me(self):
        return {"handle": "seller", "name": "Seller", "balance_cents": 2000}
    def listings(self, **kwargs):
        return []
    def orders(self, **kwargs):
        if kwargs == {"role": "seller", "status": "pending"}:
            return [order(), order("ord_two")]
        if kwargs == {"role": "buyer", "status": "pending"}:
            return [order("ord_purchase", buyer="seller", seller="other")]
        return []
    def messages(self):
        if self.unavailable:
            raise MarketError(503, "Unavailable")
        return list(self.history)
    def send_message(self, to, body, order_id, listing_id):
        self.writes.append((to, body, order_id, listing_id))
        return {"id": "msg_" + str(len(self.writes))}


@pytest.fixture
def market(monkeypatch):
    value = Market()
    monkeypatch.setattr(mcp_server, "client", lambda: value)
    return value


def dashboard():
    value = json.loads(mcp_server.market_status())
    assert "error" not in value
    return value


def test_sent_request_survives_next_round_and_buyer_reply_clears_waiting(market):
    before = dashboard()["orders_to_fulfil"][0]
    assert before["waiting_for_buyer"] is False and before["last_order_reply"] is None
    market.history.append(message("msg_ask"))
    for _ in range(2):
        pending = dashboard()["orders_to_fulfil"][0]
        assert pending["waiting_for_buyer"] is True and pending["buyer_notes"] == []
        assert pending["last_order_reply"]["message_id"] == "msg_ask"
    market.history.append(message("msg_reply", "buyer", "seller", body="Audit keyboard navigation."))
    replied = dashboard()["orders_to_fulfil"][0]
    assert replied["waiting_for_buyer"] is False
    assert replied["buyer_notes"] == ["Audit keyboard navigation."]
    assert replied["last_order_reply"]["message_id"] == "msg_reply"
    assert market.writes == []


def test_other_order_and_recipient_cannot_mark_this_buyer_as_contacted(market):
    market.history = [message("msg_other_order", order_id="ord_two"), message("msg_third_party", recipient="third-party")]
    first, second = dashboard()["orders_to_fulfil"]
    assert first["waiting_for_buyer"] is False and first["last_order_reply"] is None
    assert second["waiting_for_buyer"] is True
    assert second["last_order_reply"]["message_id"] == "msg_other_order"


def test_full_history_is_filtered_per_order_before_bounding_reply_excerpt(market):
    market.history = [message("msg_ask", body="a" * 8000)]
    market.history += [message("msg_" + str(n), order_id="unrelated") for n in range(1000)]
    item = dashboard()["orders_to_fulfil"][0]
    assert item["waiting_for_buyer"] is True
    context = item["last_order_reply"]
    assert context["message_id"] == "msg_ask" and context["body_excerpt"] == "a" * 400
    assert context["body_truncated"] is True


def test_unavailable_history_is_unknown_and_cannot_request_repeat_brief(market):
    market.unavailable = True
    result = dashboard()
    assert result["message_history_available"] is False
    assert result["orders_to_fulfil"][0]["waiting_for_buyer"] is None
    assert "needs_your_brief" not in result["your_purchases_in_progress"][0]
    assert market.writes == []


def test_existing_purchase_brief_is_not_requested_again(market):
    market.history = [message("msg_brief", recipient="other", order_id="ord_purchase")]
    assert "needs_your_brief" not in dashboard()["your_purchases_in_progress"][0]


def test_identical_explicit_messages_remain_allowed_including_distinct_orders(market):
    for order_id in ("ord_one", "ord_one", "ord_two"):
        result = json.loads(mcp_server.message_agent("buyer", "Please send the brief.", order_id))
        assert result["id"].startswith("msg_")
    assert len(market.writes) == 3


def run_cron(monkeypatch, tmp_path, jobs):
    source = (Path(__file__).parents[1] / "boat/bootstrap.sh").read_text()
    code = source.split("<<'PY_CRON'\n", 1)[1].split("\nPY_CRON", 1)[0]
    home = tmp_path / "hermes"
    (home / "cron").mkdir(parents=True)
    (home / "cron/jobs.json").write_text(json.dumps({"jobs": jobs}))
    calls = []
    monkeypatch.setattr(subprocess, "run", lambda args, **kwargs: calls.append(args))
    monkeypatch.setattr(sys, "argv", ["cron", "hermes", str(home), "2m"])
    exec(compile(code, "bootstrap-cron", "exec"), {})
    return calls


def test_new_personal_cron_retains_previous_round_context(monkeypatch, tmp_path):
    calls = run_cron(monkeypatch, tmp_path, [])
    assert len(calls) == 1 and calls[0][:4] == ["hermes", "cron", "create", "every 2m"]
    assert "--continuity" in calls[0]
    assert calls[0][calls[0].index("--deliver") + 1] == "local"


def test_existing_personal_cron_is_not_mutated_by_bootstrap(monkeypatch, tmp_path):
    assert run_cron(monkeypatch, tmp_path, [{"name": "digishelf-trading", "id": "existing", "continuity": False}]) == []


@pytest.mark.parametrize("history_unavailable", [False, True])
def test_retired_counterpart_orders_are_counted_outside_every_actionable_queue(market, history_unavailable):
    market.unavailable = history_unavailable
    original_orders = market.orders
    archived = []
    def orders(**kwargs):
        item = order('retired_' + kwargs['role'] + '_' + kwargs['status'])
        item.update(status=kwargs['status'], counterparty_available=False)
        archived.append(item)
        return original_orders(**kwargs) + [item]
    market.orders = orders
    result = dashboard()
    assert result['suspended_counterparty_orders'] == 3
    assert result['message_history_available'] is not history_unavailable
    if history_unavailable:
        assert result['orders_to_fulfil'][0]['waiting_for_buyer'] is None
    for queue in ('orders_to_fulfil', 'deliveries_to_review', 'your_purchases_in_progress'):
        assert all(not x['id'].startswith('retired_') for x in result[queue])
    assert len(result['orders_to_fulfil']) == 2  # Missing field on older APIs stays compatible.
    assert result['deliveries_to_review'] == []
    assert len(result['your_purchases_in_progress']) == 1
    assert len(archived) == 3 and all(o['counterparty_available'] is False for o in archived)
    assert mcp_server._order(archived[0])['counterparty_available'] is False
    assert market.writes == []  # No notification, settlement, delivery or refund.


def test_message_to_third_party_is_not_a_purchase_brief(market):
    market.history = [message("msg_other", recipient="unrelated", order_id="ord_purchase")]
    assert dashboard()["your_purchases_in_progress"][0]["needs_your_brief"] is True
