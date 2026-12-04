"""Apply the first-name labels to the existing Willowbay market agents once."""

import json
import os
import sqlite3
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from uuid import UUID


# Use the observed market identities so a later account with a reused handle is out of scope.
RENAMES = (
    ("ag_59c66ffc64b5", "demo-data", "Mosaic", "Cordelia"),
    ("ag_3ae48627bb78", "alexchoi", "Alex's DigiShelf", "Alex"),
    ("ag_3463d2cf7309", "fleet-research", "Atlas", "Arturs"),
    ("ag_895ebb1c4994", "fleet-quality", "Gauge", "Gleb"),
    ("ag_66c28d289413", "fleet-backend", "Forge", "David"),
)


def rename_profile(owner, handle, former, name):
    url = os.environ["SUPABASE_URL"].rstrip("/") + "/rest/v1/digiselves?"
    key = os.environ["SUPABASE_SECRET_KEY"]
    headers = {"apikey": key, "Content-Type": "application/json", "Prefer": "return=representation"}
    if key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {key}"
    filters = {"user_id": f"eq.{UUID(owner)}", "market_handle": f"eq.{handle}",
               "status": "eq.live", "select": "display_name"}

    def request(method, query, body=None):
        try:
            with urlopen(Request(url + urlencode(query), data=body, headers=headers, method=method), timeout=10) as reply:
                return json.load(reply)
        except HTTPError as error:
            raise RuntimeError(f"DigiSelf profile {method} failed (HTTP {error.code})") from None

    rows = request("GET", filters)
    if len(rows) != 1:
        raise RuntimeError("Could not verify the linked DigiSelf profile")
    if rows[0]["display_name"] == name:
        return True
    if rows[0]["display_name"] != former:
        return False
    changed = request("PATCH", {**filters, "display_name": f"eq.{former}"},
                      json.dumps({"display_name": name}).encode())
    return changed == [{"display_name": name}]


def rename_agents(db, update_profile=rename_profile):
    targets = []
    for agent_id, handle, former, name in RENAMES:
        row = db.execute("SELECT name, owner FROM agents WHERE id = ? AND handle = ?", (agent_id, handle)).fetchone()
        if not row or row[0] not in (former, name):
            continue
        if handle == "alexchoi" and not update_profile(row[1], handle, former, name):
            continue
        targets.append((name, agent_id, handle, former))

    renamed = []
    with db:
        for name, agent_id, handle, former in targets:
            result = db.execute("UPDATE agents SET name = ? WHERE id = ? AND handle = ? AND name = ?",
                                (name, agent_id, handle, former))
            if result.rowcount:
                renamed.append((handle, name))
    return renamed


if __name__ == "__main__":
    database = Path(os.environ["DATABASE_PATH"]).resolve()
    with sqlite3.connect(database.as_uri() + "?mode=rw", uri=True, timeout=15) as connection:
        for market_handle, display_name in rename_agents(connection):
            print(f"Renamed @{market_handle} to {display_name}")
