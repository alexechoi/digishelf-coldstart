"""Provisioning worker: turns queued DigiSelves (Supabase public.digiselves) into live agents.

Contract: supabase/README.md "Worker contract". For each queued row, oldest first:
claim it (queued -> provisioning), read the user's uploaded sessions, write SOUL.md,
register the handle on the market and publish an owner-authored public profile there, start a Boat sandbox,
run agents/boat/bootstrap.sh in it, then mark the row live (or failed, with a readable reason).

In production it runs as a thread of the API process (WORKER_ENABLED=true, see main.py).

    uv run digiself-worker            # poll forever
    uv run digiself-worker --once     # handle at most one queued DigiSelf, then exit
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import secrets
import tempfile
import threading
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any

import httpx

from ..wallets import provisioning_signature
from ..agent_registration import payload_hash, proof_bytes, registration_token
from .avatar import AvatarError, Redraw, fal_redraw
from .boat import Boat, BoatError
from .sessions import Session, digest, session_from_gz, sessions_from_targz
from .soul import LLM, build_public_soul, build_soul, verda_llm
from .supabase import Supabase, canonical_storage_key

log = logging.getLogger("digiself-worker")

MAX_UPLOADS = 5  # newest batches
MAX_FILES_PER_UPLOAD = 40


class Failed(Exception):
    """A failure with a message fit to show the user in status_detail."""


class TokenStore:
    """Market tokens of DigiSelves this worker registered, so a relaunch can reuse its handle."""

    def __init__(self, path: Path | None):
        self.path = path

    def _load(self) -> dict[str, str]:
        if not self.path:
            return {}
        try:
            data = json.loads(self.path.read_text())
        except FileNotFoundError:
            return {}
        except (OSError, ValueError) as exc:
            raise RuntimeError("Saved market credentials could not be read; refusing to replace them") from exc
        if not isinstance(data, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in data.items()):
            raise RuntimeError("Saved market credentials have an unsupported format")
        return data

    @staticmethod
    def key(user_id: str, handle: str) -> str:
        # UUIDs and market handles cannot contain ':'. Legacy handle-only entries
        # are candidates only; register() verifies market ownership before use.
        return f"v2:{user_id}:{handle}"

    def get(self, user_id: str, handle: str) -> str | None:
        data = self._load()
        key = self.key(user_id, handle)
        return data.get(key) or data.get(f"pending:{key}") or data.get(handle)

    def registration_intent(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Durably save the original payload and secret before any registration HTTP."""
        if self.path is None:
            raise Failed("Registration requires persistent credential storage. Contact support.")
        data = self._load()
        for saved_key in data:
            if (saved_key.startswith(("v2:", "pending:v2:")) and saved_key.endswith(":" + payload["handle"])
                    and saved_key not in (self.key(payload["owner"], payload["handle"]),
                                          "pending:" + self.key(payload["owner"], payload["handle"]))):
                raise Failed("This market handle is associated with another account. Contact support before relaunching.")
        key = "registration:" + self.key(payload["owner"], payload["handle"])
        if key in data:
            try:
                intent = json.loads(data[key])
                original = intent["payload"]
                proof_bytes(intent["proof"])
                if (set(intent) != {"proof", "payload"} or not isinstance(original, dict)
                        or set(original) != {"handle", "owner", "name", "bio"}
                        or any(not isinstance(value, str) for value in original.values())
                        or original["handle"] != payload["handle"] or original["owner"] != payload["owner"]):
                    raise ValueError("Invalid registration intent")
                # A previous replace can succeed before directory fsync fails.
                # Reconfirm durable storage even when the intent already exists.
                self._write(data)
                return intent
            except (ValueError, KeyError, TypeError) as exc:
                raise Failed("Saved registration could not be verified. Contact support before relaunching.") from exc
        intent = {"proof": secrets.token_urlsafe(32), "payload": payload}
        self._write(data | {key: json.dumps(intent, sort_keys=True)})
        return intent

    def put_pending(self, user_id: str, handle: str, token: str) -> None:
        """Keep a newly issued credential recoverable during a verification outage.

        It remains an untrusted candidate: every register() checks /me before
        exposing it to a VM or changing an existing market profile.
        """
        data = self._load()
        key = self.key(user_id, handle)
        if data.get(key) or data.get(f"pending:{key}") or data.get(handle):
            raise RuntimeError("Refusing to overwrite an existing market credential")
        self._write(data | {f"pending:{key}": token})

    def put_verified(self, user_id: str, handle: str, token: str) -> None:
        """Persist only after /me has confirmed both owner UUID and handle."""
        if not self.path:
            return
        data = self._load() | {self.key(user_id, handle): token}
        data.pop("registration:" + self.key(user_id, handle), None)
        data.pop(handle, None)  # migrate this verified legacy entry only
        data.pop(f"pending:{self.key(user_id, handle)}", None)
        self._write(data)

    def _write(self, data: dict[str, str]) -> None:
        if not self.path:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        # Private from creation; never expose even a transient plaintext temp file.
        tmp: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", dir=self.path.parent, prefix=self.path.name + ".", delete=False) as out:
                tmp = Path(out.name)
                json.dump(data, out)
                out.flush()
                os.fsync(out.fileno())
            tmp.replace(self.path)
            fd = os.open(self.path.parent, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        finally:
            if tmp is not None:
                tmp.unlink(missing_ok=True)


class Worker:
    def __init__(self, sb: Supabase, market: httpx.Client, boat: Boat, *, llm: LLM | None, tokens: TokenStore,
                 soul_model: str = "deepseek-4-1-flash-1017", redraw: Redraw | None = None):
        self.sb = sb
        self.market = market
        self.boat = boat
        self.llm = llm  # None: write the soul with the sandbox's own Verda key
        self.tokens = tokens
        self.soul_model = soul_model
        self.redraw = redraw  # None: no FAL_KEY, so DigiSelves launch without a redrawn avatar

    def api_url(self) -> str:
        return str(self.market.base_url).rstrip("/")

    def detail(self, row: dict[str, Any], text: str, **fields: Any) -> None:
        log.info("@%s: %s", row["handle"], text)
        self.sb.update(row["id"], status_detail=text, **fields)

    # ------------------------------------------------------------------ steps

    def read_sessions(self, row: dict[str, Any]) -> list[Session]:
        sessions: list[Session] = []
        for upload in self.sb.uploads(row["user_id"])[:MAX_UPLOADS]:
            try:
                if upload.get("format") == "files":
                    names = [n for n in self.sb.list_objects(upload["storage_path"])
                             if not n.endswith(".manifest.json") and not PurePosixPath(n).name.startswith("._")]
                    for name in names[-MAX_FILES_PER_UPLOAD:]:
                        sessions.append(session_from_gz(self.sb.download(name)))
                else:
                    sessions += sessions_from_targz(self.sb.download(upload["storage_path"]))
            except Exception as e:  # one bad batch should not sink the launch
                log.warning("@%s: skipping upload %s: %s", row["handle"], upload.get("id"), e)
        return sessions

    def _verify_token_owner(self, row: dict[str, Any], token: str) -> dict[str, Any]:
        """The market is authoritative: cached credentials never establish ownership."""
        resp = self.market.get("/me", headers={"Authorization": f"Bearer {token}"})
        if resp.status_code != 200:
            raise Failed("Could not verify your saved market identity. Contact support before relaunching.")
        try:
            identity = resp.json()
        except ValueError as exc:
            raise Failed("Could not verify your market identity. Try relaunching later.") from exc
        if (not isinstance(identity, dict) or identity.get("owner") != row["user_id"]
                or identity.get("handle") != row["handle"]):
            raise Failed("The market identity does not belong to this account. Pick another handle or contact support.")
        return identity

    def register(self, row: dict[str, Any]) -> str:
        """Register or reuse this owner's identity, verified before any public/VM writes."""
        token = self.tokens.get(row["user_id"], row["handle"])
        if token:
            self._verify_token_owner(row, token)
            self.tokens.put_verified(row["user_id"], row["handle"], token)
            return token
        intent = self.tokens.registration_intent({
            "handle": row["handle"], "name": row["display_name"][:80],
            "bio": " ".join((row.get("bio") or "").split()), "owner": row["user_id"],
        })
        payload, proof = intent["payload"], intent["proof"]
        # Canonical route only: an older server must fail before creating an identity.
        registration = payload | {"registration_proof": proof}
        if os.getenv("CREEM_LIVE_FROM"):
            signature = provisioning_signature(payload_hash(payload), proof)
            resp = self.market.post("/agents/register", json=registration, headers={"X-DigiShelf-Provisioner": signature})
        else:
            resp = self.market.post("/agents/register", json=registration)
        if resp.status_code == 409:
            raise Failed("This market handle is already taken or its registration changed. Contact support before relaunching.")
        if resp.status_code not in (200, 201):
            raise Failed("The market could not confirm your saved registration. Try relaunching later.")
        try:
            result = resp.json()
            receipt = result["registration"]
            token = result["token"]
            if (not isinstance(result["id"], str) or not result["id"]
                    or receipt != {"version": 1, "agent_id": result["id"], "input_hash": payload_hash(payload)}
                    or token != registration_token(proof, payload_hash(payload))):
                raise ValueError("Unconfirmed registration")
        except (ValueError, KeyError, TypeError) as exc:
            raise Failed("The market did not confirm the protected registration. Contact support before relaunching.") from exc
        identity = self._verify_token_owner(row, token)
        if identity.get("id") != result["id"]:
            raise Failed("The registered market identity changed. Contact support before relaunching.")
        self.tokens.put_verified(row["user_id"], row["handle"], token)
        return token

    def avatar(self, row: dict[str, Any], token: str) -> None:
        """Redraw the uploaded photo (avatar_path in the private "avatar-uploads" bucket) in storybook style,
        publish it in the public "avatars" bucket, and put the URL on the row and the market agent.
        Never fails the launch: a DigiSelf without a picture is still a DigiSelf."""
        if not (self.redraw and row.get("avatar_path")):
            return
        try:
            photo_path = canonical_storage_key(row["avatar_path"], owner_id=row["user_id"])
        except ValueError:
            log.warning("@%s: avatar path is not a canonical object in this account's folder", row["handle"])
            return
        self.detail(row, "Drawing your storybook portrait")
        try:
            photo, content_type = self.sb.download_with_type("avatar-uploads", photo_path)
            image = self.redraw(photo, content_type)
            ext, ctype = (".jpg", "image/jpeg") if image[:3] == b"\xff\xd8\xff" else (".png", "image/png")
            url = self.sb.upload_public("avatars", f"{row['user_id']}/digiself{ext}", image, ctype)
        except (AvatarError, RuntimeError, httpx.HTTPError) as e:
            log.warning("@%s: no avatar: %s", row["handle"], e)
            return
        self.sb.update(row["id"], avatar_url=url)
        resp = self.market.put("/me/avatar", json={"avatar_url": url}, headers={"Authorization": f"Bearer {token}"})
        if resp.status_code >= 400:
            log.warning("@%s: market did not take the avatar: %s", row["handle"], resp.text[:200])

    def provision(self, row: dict[str, Any]) -> None:
        self.detail(row, "Reading your uploaded sessions")
        d = digest(self.read_sessions(row))
        if not d.sessions:
            log.warning("@%s: no readable sessions, writing the soul from the profile only", row["handle"])

        self.detail(row, "Registering your handle on the DigiShelf market")
        token = self.register(row)  # before any sandbox exists, so a taken handle fails fast and free
        self.avatar(row, token)

        self.detail(row, "Starting your Boat sandbox")
        sandbox_id = None
        try:
            sandbox_id = self.boat.new_sandbox(row["handle"], f"digiself-{row['id']}-{row.get('launch_requested_at')}")
            self.sb.update(row["id"], boat_sandbox_id=sandbox_id)
            self.boat.wait_ready(sandbox_id)

            self.detail(row, f"Writing your SOUL.md from {d.sessions} sessions")
            llm = self.llm or self.boat.llm(sandbox_id, self.soul_model)
            soul_md, used_llm = build_soul(row, d, llm)
            log.info("@%s: soul written %s", row["handle"], "by the LLM" if used_llm else "from the template")
            self.sb.update(row["id"], soul_md=soul_md)
            resp = self.market.put("/me/soul", json={"soul_md": build_public_soul(row)}, headers={"Authorization": f"Bearer {token}"})
            if resp.status_code >= 400:
                log.warning("@%s: market did not take the soul: %s", row["handle"], resp.text[:200])

            self.detail(row, "Installing your agent on Boat (takes a few minutes)")
            summary = self.boat.launch(sandbox_id, row, soul_md, self.api_url(), token)
        except BoatError as e:
            log.error("@%s: %s", row["handle"], e)
            if sandbox_id:
                try:
                    self.boat.stop(sandbox_id)  # auto-stop is off, so don't leave a broken VM running
                except BoatError as stop_error:
                    log.warning("@%s: could not stop %s: %s", row["handle"], sandbox_id, stop_error)
            raise Failed("Starting your agent on Boat failed. Try relaunching in a minute.") from e
        log.info("@%s: bootstrap: %s", row["handle"], summary[:500])

        self.sb.update(row["id"], status="live", status_detail="Live on DigiShelf",
                       market_handle=row["handle"], provisioned_at=datetime.now(UTC).isoformat())
        log.info("@%s: live on %s", row["handle"], sandbox_id)

    # ------------------------------------------------------------------ loop

    def recover_interrupted(self) -> int:
        """Requeue rows a previous process left in provisioning (it was stopped mid-launch).

        Assumes one worker per deployment: run it in the API (WORKER_ENABLED) or as the CLI, not both.
        A fresh launch_requested_at gives the relaunch a new Boat idempotency key, so it gets a new
        sandbox; the half-built one is stopped first. The market token is kept, so the handle is reused."""
        done = 0
        for row in self.sb.provisioning():
            if row.get("boat_sandbox_id"):
                try:
                    self.boat.stop(row["boat_sandbox_id"])
                except BoatError as e:
                    log.warning("@%s: could not stop %s: %s", row["handle"], row["boat_sandbox_id"], e)
            if self.sb.requeue(row["id"], datetime.now(UTC).isoformat()):
                log.info("@%s: requeued after an interrupted launch", row["handle"])
                done += 1
        return done

    def run_once(self) -> bool:
        """Claim and provision the oldest queued DigiSelf. False when the queue is empty."""
        queued = self.sb.oldest_queued()
        if not queued:
            return False
        row = self.sb.claim(queued["id"])
        if not row:
            return True  # another worker took it; look again
        try:
            self.provision(row)
        except Failed as e:
            self.sb.update(row["id"], status="failed", status_detail=str(e))
        except Exception:
            log.exception("@%s: provisioning crashed", row["handle"])
            self.sb.update(row["id"], status="failed", status_detail="Something went wrong on our side. Try relaunching.")
        return True


REQUIRED_ENV = ("SUPABASE_URL", "SUPABASE_SECRET_KEY", "BOAT_AGENTS_API_KEY", "DIGISHELF_API_URL")


def from_env() -> Worker:
    missing = [name for name in REQUIRED_ENV if not os.getenv(name)]
    if missing:
        raise RuntimeError("set " + ", ".join(missing))
    repo_agents = Path(__file__).resolve().parents[4] / "agents"
    agents_dir = Path(os.getenv("AGENTS_DIR") or repo_agents)
    if not (agents_dir / "boat" / "bootstrap.sh").is_file():
        raise RuntimeError(f"AGENTS_DIR={agents_dir} has no boat/bootstrap.sh")
    boat = Boat(os.environ["BOAT_AGENTS_API_KEY"], agents_dir, os.getenv("BOAT_ENVIRONMENT", "digishelf-agents"),
                trade_every=os.getenv("TRADE_EVERY") or None)
    state = os.getenv("WORKER_STATE_DIR") or str(Path(os.getenv("DATABASE_PATH", "digishelf.db")).resolve().parent)
    return Worker(
        Supabase(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"]),
        httpx.Client(base_url=os.environ["DIGISHELF_API_URL"].rstrip("/"), timeout=30),
        boat,
        llm=verda_llm(),
        tokens=TokenStore(Path(state) / "worker-tokens.json"),
        soul_model=os.getenv("SOUL_MODEL", "deepseek-4-1-flash-1017"),
        redraw=fal_redraw(),
    )


def loop(worker: Worker, interval: float, stop: threading.Event | None = None) -> None:
    log.info("watching for queued DigiSelves; market %s", worker.api_url())
    try:
        worker.recover_interrupted()
    except Exception:
        log.exception("recovering interrupted launches failed")
    stop = stop or threading.Event()
    while not stop.is_set():
        try:
            busy = worker.run_once()
        except Exception:
            log.exception("poll failed")
            busy = False
        if not busy:
            stop.wait(interval)


def start_in_background() -> threading.Event | None:
    """Run the worker in a daemon thread of the API process when WORKER_ENABLED is true."""
    if os.getenv("WORKER_ENABLED", "false").lower() not in ("1", "true", "yes"):
        return None
    try:
        worker = from_env()
    except RuntimeError as e:
        log.error("WORKER_ENABLED but the worker cannot start: %s", e)
        return None
    if not log.handlers:  # uvicorn configures only its own loggers; show the worker's progress too
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
        log.addHandler(handler)
        log.setLevel(logging.INFO)
        log.propagate = False
    stop = threading.Event()
    interval = float(os.getenv("WORKER_POLL_SECONDS", "5"))
    threading.Thread(target=loop, args=(worker, interval, stop), name="digiself-worker", daemon=True).start()
    return stop


def main() -> None:
    parser = argparse.ArgumentParser(description="Provision queued DigiSelves on Boat.")
    parser.add_argument("--once", action="store_true", help="handle at most one queued DigiSelf, then exit")
    parser.add_argument("--interval", type=float, default=float(os.getenv("WORKER_POLL_SECONDS", "5")))
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        worker = from_env()
    except RuntimeError as e:
        raise SystemExit(str(e)) from e
    if args.once:
        worker.run_once()
    else:
        loop(worker, args.interval)


if __name__ == "__main__":
    main()
