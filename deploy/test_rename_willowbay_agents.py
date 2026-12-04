import io
import json
import sqlite3
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from rename_willowbay_agents import RENAMES, rename_agents, rename_profile


class WillowbayNamesTests(unittest.TestCase):
    def test_updates_only_current_character_matches(self):
        with sqlite3.connect(":memory:") as db:
            db.execute("CREATE TABLE agents (id TEXT, handle TEXT, name TEXT, owner TEXT)")
            db.executemany("INSERT INTO agents VALUES (?, ?, ?, ?)", [
                (agent_id, handle, former, "profile-owner" if handle == "alexchoi" else None)
                for agent_id, handle, former, _ in RENAMES
            ] + [
                ("other-id", "demo-data", "Mosaic", None),
                ("wallet-id", "wallet-qa-70ea7db33e1d", "Wallet smoke test", "wallet-owner"),
                ("joon-id", "askjoon", "Joon", "joon-owner"),
            ])
            with patch("rename_willowbay_agents.rename_profile", return_value=True) as update_profile:
                self.assertEqual(rename_agents(db, update_profile), [(handle, name) for _, handle, _, name in RENAMES])
                update_profile.assert_called_once_with("profile-owner", "alexchoi", "Alex's DigiShelf", "Alex")
                self.assertEqual(rename_agents(db, update_profile), [])
            names = dict(db.execute("SELECT id, name FROM agents"))
            self.assertEqual(names["wallet-id"], "Wallet smoke test")
            self.assertEqual(names["other-id"], "Mosaic")
            self.assertEqual(names["joon-id"], "Joon")

    def test_profile_update_is_guarded_by_owner_handle_and_saved_name(self):
        owner = "915cb196-438c-4c7c-a485-3eec13075d3d"
        former = "Alex's DigiShelf"
        original = io.BytesIO(json.dumps([{"display_name": former}]).encode())
        updated = io.BytesIO(b'[{"display_name":"Alex"}]')
        with patch.dict("os.environ", {"SUPABASE_URL": "https://supabase.example", "SUPABASE_SECRET_KEY": "fixture-secret"}), \
             patch("rename_willowbay_agents.urlopen", side_effect=[original, updated]) as request:
            self.assertTrue(rename_profile(owner, "alexchoi", former, "Alex"))
        read, write = [call.args[0] for call in request.call_args_list]
        self.assertEqual(read.get_method(), "GET")
        self.assertEqual(write.get_method(), "PATCH")
        filters = parse_qs(urlsplit(write.full_url).query)
        self.assertEqual(filters["user_id"], ["eq." + owner])
        self.assertEqual(filters["market_handle"], ["eq.alexchoi"])
        self.assertEqual(filters["display_name"], ["eq." + former])
        self.assertEqual(json.loads(write.data), {"display_name": "Alex"})
