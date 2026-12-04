"""Just enough of Supabase (PostgREST and Storage over HTTP) for the provisioning worker.

Uses the secret (service-role) key, which bypasses row-level security: keep it server-side.
"""

from __future__ import annotations

import re
import time
from typing import Any
from urllib.parse import quote

import httpx

_LIST_PAGE_SIZE = 1000
_LIST_MAX_ENTRIES = 20_000  # folders count too, as in the archive entry budget
_LIST_MAX_PAGES = 21  # includes the empty terminator after 20 full pages
_LIST_MAX_SECONDS = 30.0
_LIST_MAX_PAGE_BYTES = 4 * 1024 * 1024


def canonical_storage_key(path: str, *, owner_id: str | None = None) -> str:
    """Validate a literal object key before a service-role request can normalize it.

    These keys are raw names, not pre-encoded URLs. Encoded separators/dot segments
    and noncanonical paths are rejected rather than decoded or repaired.
    """
    if (not isinstance(path, str) or not path or "\\" in path or "%" in path
            or any(ord(char) < 32 or ord(char) == 127 for char in path)):
        raise ValueError("Invalid storage object key")
    parts = path.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise ValueError("Noncanonical storage object key")
    if owner_id is not None and (len(parts) < 2 or parts[0] != owner_id):
        raise ValueError("Storage object does not belong to this account")
    return path


def object_route(bucket: str, path: str) -> str:
    if not isinstance(bucket, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", bucket):
        raise ValueError("Invalid storage bucket")
    canonical_storage_key(path)
    return f"/storage/v1/object/{quote(bucket, safe='')}/" + "/".join(quote(part, safe="") for part in path.split("/"))


class Supabase:
    def __init__(self, url: str, secret_key: str, *, http: httpx.Client | None = None):
        headers = {"apikey": secret_key}
        if secret_key.startswith("eyJ"):  # legacy service_role JWT; new sb_secret_ keys go in apikey only
            headers["Authorization"] = f"Bearer {secret_key}"
        self._http = http or httpx.Client(base_url=url.rstrip("/"), timeout=60)
        self._http.headers.update(headers)

    def _check(self, resp: httpx.Response) -> httpx.Response:
        if resp.status_code >= 400:
            raise RuntimeError(f"supabase {resp.request.method} {resp.request.url.path}: {resp.status_code} {resp.text[:300]}")
        return resp

    # ------------------------------------------------------------------ digiselves

    def oldest_queued(self) -> dict[str, Any] | None:
        rows = self._check(self._http.get(
            "/rest/v1/digiselves",
            params={"status": "eq.queued", "order": "launch_requested_at.asc", "limit": "1", "select": "*"},
        )).json()
        return rows[0] if rows else None

    def claim(self, digiself_id: str) -> dict[str, Any] | None:
        """queued -> provisioning, only if still queued. None means another worker took it."""
        rows = self._check(self._http.patch(
            "/rest/v1/digiselves",
            params={"id": f"eq.{digiself_id}", "status": "eq.queued"},
            json={"status": "provisioning", "status_detail": "Starting"},
            headers={"Prefer": "return=representation"},
        )).json()
        return rows[0] if rows else None

    def provisioning(self) -> list[dict[str, Any]]:
        return self._check(self._http.get(
            "/rest/v1/digiselves", params={"status": "eq.provisioning", "select": "*"})).json()

    def requeue(self, digiself_id: str, launch_requested_at: str) -> bool:
        """provisioning -> queued, only if still provisioning."""
        rows = self._check(self._http.patch(
            "/rest/v1/digiselves",
            params={"id": f"eq.{digiself_id}", "status": "eq.provisioning"},
            json={"status": "queued", "status_detail": "Restarting after a server restart",
                  "launch_requested_at": launch_requested_at, "boat_sandbox_id": None},
            headers={"Prefer": "return=representation"},
        )).json()
        return bool(rows)

    def update(self, digiself_id: str, **fields: Any) -> None:
        self._check(self._http.patch("/rest/v1/digiselves", params={"id": f"eq.{digiself_id}"}, json=fields))

    # ------------------------------------------------------------------ sessions

    def uploads(self, user_id: str) -> list[dict[str, Any]]:
        return self._check(self._http.get(
            "/rest/v1/session_uploads",
            params={"user_id": f"eq.{user_id}", "status": "eq.uploaded", "order": "created_at.desc",
                    "select": "id,storage_path,format,created_at"},
        )).json()

    def list_objects(self, prefix: str) -> list[str]:
        """Object names in name order; fail a bounded scan rather than truncate it."""
        prefix = prefix.strip("/")
        names: list[str] = []
        offset = 0
        deadline = time.monotonic() + _LIST_MAX_SECONDS
        for _ in range(_LIST_MAX_PAGES):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise RuntimeError("Storage listing exceeded its time limit")
            # A normal post reads the entire body before returning. Stream it
            # so continuous small chunks cannot bypass the wall-clock budget.
            with self._http.stream("POST", "/storage/v1/object/list/sessions",
                    json={"prefix": prefix, "limit": _LIST_PAGE_SIZE, "offset": offset,
                          "sortBy": {"column": "name", "order": "asc"}},
                    timeout=min(10.0, remaining)) as response:
                body = bytearray()
                for chunk in response.iter_bytes():
                    if time.monotonic() >= deadline:
                        raise RuntimeError("Storage listing exceeded its time limit")
                    if len(body) + len(chunk) > _LIST_MAX_PAGE_BYTES:
                        raise RuntimeError("Storage listing page is too large")
                    body.extend(chunk)
                # Preserve the client's normal HTTP error handling without
                # allowing an error response to escape the same body bounds.
                page = self._check(httpx.Response(response.status_code, content=bytes(body), request=response.request)).json()
            if time.monotonic() >= deadline:
                raise RuntimeError("Storage listing exceeded its time limit")
            if not isinstance(page, list) or len(page) > _LIST_PAGE_SIZE:
                raise RuntimeError("Storage returned an invalid listing page")
            offset += len(page)  # advance over folders as well as file objects
            if offset > _LIST_MAX_ENTRIES:
                raise RuntimeError("Storage listing contains too many entries")
            for item in page:
                if not isinstance(item, dict) or not isinstance(item.get("name"), str) or not item["name"]:
                    raise RuntimeError("Storage returned an invalid listing entry")
                if item.get("id"):  # folders have no id; preserve literal object names
                    names.append(f"{prefix}/{item['name']}")
            if len(page) < _LIST_PAGE_SIZE:
                return names
        raise RuntimeError("Storage listing exceeded its page limit")

    def download(self, path: str, bucket: str = "sessions") -> bytes:
        return self._check(self._http.get(object_route(bucket, path))).content

    def download_with_type(self, bucket: str, path: str) -> tuple[bytes, str]:
        resp = self._check(self._http.get(object_route(bucket, path)))
        return resp.content, resp.headers.get("content-type", "application/octet-stream").split(";")[0]

    def upload_public(self, bucket: str, path: str, data: bytes, content_type: str) -> str:
        """Write (or overwrite) an object in a public bucket and return its public URL."""
        route = object_route(bucket, path)
        self._check(self._http.post(route, content=data,
                                    headers={"Content-Type": content_type, "x-upsert": "true", "Cache-Control": "max-age=300"}))
        return f"{str(self._http.base_url).rstrip('/')}/storage/v1/object/public/{route.removeprefix('/storage/v1/object/')}"
