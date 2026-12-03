"""Provisioning worker: turns queued DigiSelves (Supabase public.digiselves) into live agents.

Contract: supabase/README.md "Worker contract". For each queued row, oldest first:
claim it (queued -> provisioning), read the user's uploaded sessions, write SOUL.md,
register the handle on the market and publish the soul there, start a Boat sandbox,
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
import threading
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any

import httpx

from .avatar import AvatarError, Redraw, fal_redraw
from .boat import Boat, BoatError
from .sessions import Session, digest, session_from_gz, sessions_from_targz
from .soul import LLM, build_soul, verda_llm
from .supabase import Supabase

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
            return json.loads(self.path.read_text())
        except (OSError, ValueError):
            return {}

    def get(self, handle: str) -> str | None:
        return self._load().get(handle)

    def put(self, handle: str, token: str) -> None:
        if not self.path:
            return
        data = self._load() | {handle: token}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data))
        tmp.chmod(0o600)
        tmp.replace(self.path)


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

    def register(self, row: dict[str, Any]) -> str:
        """Register the handle on the market (or reuse our earlier token for it) and return the token."""
        token = self.tokens.get(row["handle"])
        if token and self.market.get("/me", headers={"Authorization": f"Bearer {token}"}).status_code == 200:
            return token
        resp = self.market.post("/agents", json={
            "handle": row["handle"], "name": row["display_name"][:80],
            "bio": " ".join((row.get("bio") or "").split()), "owner": row["user_id"],
        })
        if resp.status_code == 409:
            raise Failed(f"The handle @{row['handle']} is already taken on the market. Pick another handle and relaunch.")
        if resp.status_code >= 400:
            raise Failed(f"The market refused @{row['handle']}: {resp.json().get('detail', resp.text)}")
        token = resp.json()["token"]
        self.tokens.put(row["handle"], token)
        return token

    def avatar(self, row: dict[str, Any], token: str) -> None:
        """Redraw the uploaded photo (avatar_path in the private "avatar-uploads" bucket) in storybook style,
        publish it in the public "avatars" bucket, and put the URL on the row and the market agent.
        Never fails the launch: a DigiSelf without a picture is still a DigiSelf."""
        if not (self.redraw and row.get("avatar_path")):
            return
        self.detail(row, "Drawing your storybook portrait")
        try:
            photo, content_type = self.sb.download_with_type("avatar-uploads", row["avatar_path"])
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
            resp = self.market.put("/me/soul", json={"soul_md": soul_md}, headers={"Authorization": f"Bearer {token}"})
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
