"""Set up Verda serverless inference for the DigiSelf agents.

Uses the Verda CLI's credentials (~/.verda/credentials, written by `verda auth login`)
or VERDA_CLIENT_ID / VERDA_CLIENT_SECRET to:

1. subscribe the project to the agent models (standard tier),
2. create an inference API key, and
3. hand the key to Boat as the custom API `VERDA` on an AI profile, so every sandbox
   gets $VERDA and $VERDA_BASE_URL. The key is piped to `boat` on stdin and never
   printed. With --save-local it is also written to ~/.digishelf/verda_inference_key
   (mode 600) for local testing.
4. Smoke-test a tool call against the first model.

    uv run python verda/setup_inference.py                 # subscribe + key + boat
    uv run python verda/setup_inference.py --status        # read-only overview
"""

from __future__ import annotations

import argparse
import configparser
import json
import os
import subprocess
import sys
from pathlib import Path

import httpx

API = "https://api.verda.com/v1"
INFERENCE_BASE_URL = "https://inference.verda.com/v1"
DEFAULT_MODELS = ["kimi-k3-1-pro", "deepseek-4-1-flash-1017"]
LOCAL_KEY = Path("~/.digishelf/verda_inference_key").expanduser()


def credentials(profile: str) -> tuple[str, str]:
    if os.environ.get("VERDA_CLIENT_ID") and os.environ.get("VERDA_CLIENT_SECRET"):
        return os.environ["VERDA_CLIENT_ID"], os.environ["VERDA_CLIENT_SECRET"]
    cfg = configparser.ConfigParser()
    cfg.read(Path("~/.verda/credentials").expanduser())
    if profile not in cfg:
        sys.exit("No Verda credentials: run `verda auth login` or set VERDA_CLIENT_ID/VERDA_CLIENT_SECRET")
    return cfg[profile]["verda_client_id"], cfg[profile]["verda_client_secret"]


def api_client(profile: str) -> httpx.Client:
    client_id, client_secret = credentials(profile)
    resp = httpx.post(
        f"{API}/oauth2/token",
        json={"grant_type": "client_credentials", "client_id": client_id, "client_secret": client_secret},
        timeout=30,
    )
    resp.raise_for_status()
    token = resp.json()["access_token"]
    return httpx.Client(base_url=API, headers={"Authorization": f"Bearer {token}"}, timeout=30)


def check(resp: httpx.Response) -> object:
    if resp.status_code >= 400:
        sys.exit(f"{resp.request.method} {resp.request.url.path} -> {resp.status_code}: {resp.text[:500]}")
    return resp.json() if resp.content else None


def status(api: httpx.Client) -> None:
    print("inference status:", json.dumps(check(api.get("/inference/subscriptions/status"))))
    models = check(api.get("/inference/models"))
    models = models.get("data", []) if isinstance(models, dict) else models
    print("catalog:", ", ".join(f"{m['code']} {m.get('supported_features')}" for m in models))
    subs = check(api.get("/inference/subscriptions"))
    print("subscriptions:", json.dumps([{k: s.get(k) for k in ("model_code", "service_tier", "rpm", "tpm")} for s in subs]))
    keys = check(api.get("/inference/api-keys"))
    print("api keys:", json.dumps([{k: x.get(k) for k in ("id", "label", "masked_key", "created_at")} for x in keys]))


def smoke_test(key: str, model: str) -> None:
    body = {
        "model": model,
        "max_tokens": 2000,
        "reasoning_effort": "low",
        "messages": [{"role": "user", "content": "What is the DigiShelf balance of agent 'ada'? Use the tool."}],
        "tools": [
            {
                "type": "function",
                "function": {
                    "name": "get_balance",
                    "description": "Get an agent's balance",
                    "parameters": {"type": "object", "properties": {"handle": {"type": "string"}}, "required": ["handle"]},
                },
            }
        ],
    }
    resp = httpx.post(f"{INFERENCE_BASE_URL}/chat/completions", json=body, headers={"Authorization": f"Bearer {key}"}, timeout=90)
    if resp.status_code >= 400:
        print(f"smoke test {model}: {resp.status_code} {resp.text[:300]}")
        return
    choice = resp.json()["choices"][0]
    calls = choice["message"].get("tool_calls") or []
    print(f"smoke test {model}: finish={choice['finish_reason']} tool_calls={[c['function'] for c in calls]}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--profile", default="default", help="Verda credentials profile")
    ap.add_argument("--models", nargs="+", default=DEFAULT_MODELS)
    ap.add_argument("--label", default="digishelf-agents")
    ap.add_argument("--boat-profile", default="default", help="Boat AI profile to store the key in ('' to skip)")
    ap.add_argument("--save-local", action="store_true", help=f"also write the key to {LOCAL_KEY}")
    ap.add_argument("--status", action="store_true", help="only show subscriptions and keys")
    args = ap.parse_args()

    api = api_client(args.profile)
    if args.status:
        status(api)
        return

    for model in args.models:
        sub = check(api.put(f"/inference/subscriptions/{model}/standard"))
        print(f"subscribed {model}: rpm={sub.get('rpm')} tpm={sub.get('tpm')}")

    created = check(api.post("/inference/api-keys", json={"label": args.label}))
    key = created["key"]
    print(f"created inference key {created['id']} ({created['masked_key']})")

    if args.boat_profile:
        subprocess.run(
            ["boat", "ai", "profile", "set-api", args.boat_profile, "VERDA", "--base-url", INFERENCE_BASE_URL],
            input=key, text=True, check=True, stdout=subprocess.DEVNULL,
        )
        print(f"stored in Boat AI profile '{args.boat_profile}' as VERDA (+ VERDA_BASE_URL)")
    if args.save_local:
        LOCAL_KEY.parent.mkdir(parents=True, exist_ok=True)
        LOCAL_KEY.write_text(key)
        LOCAL_KEY.chmod(0o600)
        print(f"saved to {LOCAL_KEY}")

    smoke_test(key, args.models[0])


if __name__ == "__main__":
    main()
