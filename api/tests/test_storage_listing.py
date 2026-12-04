"""Bound the real service-role listing method using only MockTransport."""
import json
from types import SimpleNamespace

import httpx
import pytest

from api.worker import supabase
from api.worker.supabase import Supabase


def storage(handler):
    http = httpx.Client(base_url="https://storage.invalid", transport=httpx.MockTransport(handler))
    return http, Supabase("https://storage.invalid", "synthetic-service-key", http=http)


def test_full_folder_page_advances_to_files_then_empty_terminator():
    offsets = []

    def handler(request):
        body = json.loads(request.content)
        offsets.append(body["offset"])
        assert body == {"prefix": "owner/upload", "limit": 1000, "offset": offsets[-1],
                        "sortBy": {"column": "name", "order": "asc"}}
        page = ([{"name": f"folder-{i:04d}", "id": None} for i in range(1000)] if body["offset"] == 0
                else [{"name": f"session-{i:04d}.jsonl.gz", "id": f"file-{i}"} for i in range(1000)] if body["offset"] == 1000
                else [])
        assert len(offsets) <= 3, "folder-only pages must not repeat offset zero"
        return httpx.Response(200, json=page)

    http, sb = storage(handler)
    with http:
        assert sb.list_objects("/owner/upload/") == [f"owner/upload/session-{i:04d}.jsonl.gz" for i in range(1000)]
    assert offsets == [0, 1000, 2000]


def test_mixed_pages_advance_by_raw_entries_without_overlapping_files():
    offsets = []
    entries = [{"name": f"item-{i:04d}", "id": f"file-{i}" if i % 3 else None} for i in range(2003)]

    def handler(request):
        offset = json.loads(request.content)["offset"]
        offsets.append(offset)
        return httpx.Response(200, json=entries[offset:offset+1000])

    http, sb = storage(handler)
    with http:
        names = sb.list_objects("owner/upload")
    assert offsets == [0, 1000, 2000]
    assert names == [f"owner/upload/{item['name']}" for item in entries if item["id"]]
    assert len(names) == len(set(names))


def test_literal_unicode_names_remain_raw_until_the_download_route_quotes_them():
    name = "José family #1?.jsonl.gz"
    requests = []

    def handler(request):
        requests.append(request)
        if request.method == "POST":
            assert json.loads(request.content)["prefix"] == "owner/私のアップロード"
            return httpx.Response(200, json=[{"name": name, "id": "file"}, {"name": "empty folder", "id": None}])
        return httpx.Response(200, content=b"synthetic session")

    http, sb = storage(handler)
    with http:
        names = sb.list_objects("owner/私のアップロード")
        assert names == [f"owner/私のアップロード/{name}"]
        assert sb.download(names[0]) == b"synthetic session"
    assert requests[1].url.raw_path.endswith(b"/Jos%C3%A9%20family%20%231%3F.jsonl.gz")
    assert not requests[1].url.query and not requests[1].url.fragment


@pytest.mark.parametrize("page", [None, {}, ["not an entry"], [{"id": "file"}], [{"id": "file", "name": 42}], [{"id": "file", "name": ""}], [{"name": "folder"}]*1001])
def test_malformed_listing_pages_fail_without_another_request(page):
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(200, json=page) if page is not None else httpx.Response(200, content=b"null")

    http, sb = storage(handler)
    with http, pytest.raises(RuntimeError, match="invalid listing"):
        sb.list_objects("owner/upload")
    assert len(requests) == 1


@pytest.mark.parametrize("limit", ["entries", "pages"])
def test_neverending_pages_are_bounded_including_folder_rows(monkeypatch, limit):
    monkeypatch.setattr(supabase, "_LIST_MAX_ENTRIES", 2000 if limit == "entries" else 100_000)
    monkeypatch.setattr(supabase, "_LIST_MAX_PAGES", 10 if limit == "entries" else 3)
    offsets = []

    def handler(request):
        offset = json.loads(request.content)["offset"]
        offsets.append(offset)
        return httpx.Response(200, json=[{"name": f"folder-{offset+i}", "id": None} for i in range(1000)])

    http, sb = storage(handler)
    with http, pytest.raises(RuntimeError, match="too many entries" if limit == "entries" else "page limit"):
        sb.list_objects("owner/upload")
    assert offsets == [0, 1000, 2000]


def test_exact_entry_limit_can_finish_with_an_empty_terminator(monkeypatch):
    monkeypatch.setattr(supabase, "_LIST_MAX_ENTRIES", 2000)
    monkeypatch.setattr(supabase, "_LIST_MAX_PAGES", 3)
    offsets = []

    def handler(request):
        offset = json.loads(request.content)["offset"]
        offsets.append(offset)
        return httpx.Response(200, json=[{"name": f"folder-{i}", "id": None} for i in range(1000)] if offset < 2000 else [])

    http, sb = storage(handler)
    with http:
        assert sb.list_objects("owner/upload") == []
    assert offsets == [0, 1000, 2000]


def test_oversized_listing_body_is_rejected_before_json_parsing(monkeypatch):
    monkeypatch.setattr(supabase, "_LIST_MAX_PAGE_BYTES", 128)
    http, sb = storage(lambda _: httpx.Response(200, content=b" "*129))
    with http, pytest.raises(RuntimeError, match="page is too large"):
        sb.list_objects("owner/upload")


def test_continuous_drip_cannot_evade_wallclock_and_stream_is_closed(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(supabase, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    reads = []
    closed = []

    class Drip(httpx.SyncByteStream):
        def __iter__(self):
            while True:
                clock[0] += 16
                reads.append(clock[0])
                yield b" "

        def close(self):
            closed.append(True)

    def handler(request):
        assert all(0 < value <= 10 for value in request.extensions["timeout"].values())
        return httpx.Response(200, stream=Drip())

    http, sb = storage(handler)
    with http, pytest.raises(RuntimeError, match="time limit"):
        sb.list_objects("owner/upload")
    assert reads == [16.0, 32.0] and closed == [True]


def test_budget_exhaustion_stops_before_another_page_request(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(supabase, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    calls = []

    def handler(request):
        calls.append(request)
        clock[0] = 31.0
        return httpx.Response(200, json=[{"name": "folder", "id": None}]*1000)

    http, sb = storage(handler)
    with http, pytest.raises(RuntimeError, match="time limit"):
        sb.list_objects("owner/upload")
    assert len(calls) == 1


def test_each_request_timeout_uses_the_remaining_scan_budget(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(supabase, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    timeouts = []

    def handler(request):
        timeouts.append(request.extensions["timeout"])
        if len(timeouts) == 1:
            clock[0] = 27.0
            return httpx.Response(200, json=[{"name": "folder", "id": None}]*1000)
        return httpx.Response(200, json=[])

    http, sb = storage(handler)
    with http:
        assert sb.list_objects("owner/upload") == []
    assert list(timeouts[0].values()) == [10.0]*4
    assert list(timeouts[1].values()) == [3.0]*4


def test_http_errors_keep_existing_error_context_under_response_bounds():
    http, sb = storage(lambda _: httpx.Response(503, content=b"temporarily unavailable"))
    with http, pytest.raises(RuntimeError, match="supabase POST /storage/v1/object/list/sessions: 503 temporarily unavailable"):
        sb.list_objects("owner/upload")
