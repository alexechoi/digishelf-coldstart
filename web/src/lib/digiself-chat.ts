import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const BOAT = "https://boat.dev/api/v1";
const MAX_MESSAGE = 1600;
const MAX_OUTPUT = 12000;
export type ChatOwner = { userId: string; sandboxId: string; handle: string };
export class ChatError extends Error {
  constructor(message: string, public status = 502) { super(message); }
}

/** No client-selected model, sandbox, history, system prompt or command reaches Boat. */
export function readChatInput(value: unknown): { message: string; requestId: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ChatError("Send a message.", 400);
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((k) => !["message", "request_id"].includes(k))) throw new ChatError("Only message and request_id are accepted.", 400);
  if (typeof body.message !== "string" || !body.message.trim() || body.message.length > MAX_MESSAGE) throw new ChatError(`Use a message of 1–${MAX_MESSAGE} characters.`, 400);
  const requestId = body.request_id ?? randomUUID();
  if (typeof requestId !== "string" || !/^[a-f0-9-]{36}$/i.test(requestId)) throw new ChatError("Invalid request id.", 400);
  return { message: body.message.trim(), requestId };
}

function key() {
  const value = process.env.BOAT_AGENTS_API_KEY;
  if (!value) throw new ChatError("Chat is not configured on the server yet.", 503);
  return value;
}
function signature(value: string) { return createHmac("sha256", key()).update(`digiself-chat:v1:${value}`).digest("base64url"); }
export function signJob(owner: ChatOwner, processId: string): string {
  const body = Buffer.from(JSON.stringify({ u: owner.userId, s: owner.sandboxId, p: processId, e: Date.now() + 86400000 })).toString("base64url");
  return `${body}.${signature(body)}`;
}
export function verifyJob(owner: ChatOwner, token: string): string {
  if (token.length > 2000) throw new ChatError("Unknown chat task.", 404);
  const [body, mac, extra] = token.split(".");
  if (!body || !mac || extra) throw new ChatError("Unknown chat task.", 404);
  const expected = Buffer.from(signature(body));
  const actual = Buffer.from(mac);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new ChatError("Unknown chat task.", 404);
  let claim;
  try { claim = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { throw new ChatError("Unknown chat task.", 404); }
  if (claim.u !== owner.userId || claim.s !== owner.sandboxId || !Number.isFinite(claim.e) || claim.e < Date.now() || typeof claim.p !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(claim.p)) throw new ChatError("Unknown or expired chat task.", 404);
  return claim.p;
}

const lastStart = new Map<string, number>();
export function rateLimit(userId: string) {
  const now = Date.now();
  if (now - (lastStart.get(userId) ?? 0) < 5000) throw new ChatError("Wait a few seconds before sending another message.", 429);
  if (lastStart.size > 2000) for (const [id, at] of lastStart) if (now - at > 60000) lastStart.delete(id);
  lastStart.set(userId, now);
}

async function boat(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  let res;
  try {
    res = await fetch(BOAT + path, { ...init, headers: { Authorization: `Bearer ${key()}`, "Content-Type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(20000) });
  } catch (e) {
    if (e instanceof ChatError) throw e;
    throw new ChatError("Boat is unavailable. Try again in a moment.", 503);
  }
  if (!res.ok) throw new ChatError(res.status === 404 ? "Your agent’s Boat VM could not be found. Check its launch status." : "Boat could not contact your DigiSelf. Check that its VM is running.", 503);
  return res.json();
}
function shellQuote(value: string) { return "'" + value.replaceAll("'", "'\\''") + "'"; }

// Executed inside the user's VM. Inputs travel on stdin, not through shell interpolation.
// A VM-local lock and stored request receipts survive web deploys and prevent duplicate work.
export const CHAT_SCRIPT = String.raw`
import fcntl, json, os, re, shutil, subprocess, sys, time, urllib.request, urllib.error
from pathlib import Path
root = Path.home() / ".digishelf"
root.mkdir(mode=0o700, exist_ok=True)
req = json.load(sys.stdin)
message = str(req["message"]).strip()
rid = str(req["request_id"])
if not re.fullmatch(r"[a-fA-F0-9-]{36}", rid) or not 1 <= len(message) <= 1600:
    print(json.dumps({"status":"failed","error":"Invalid chat request."})); sys.exit(0)
receipts = root / "web-chat-receipts"
receipts.mkdir(mode=0o700, exist_ok=True)
receipt = receipts / (rid + ".json")
def emit(data):
    print(json.dumps(data), flush=True)
if receipt.exists():
    emit(json.loads(receipt.read_text())); sys.exit(0)
lock = (root / "web-chat.lock").open("a")
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    emit({"status":"failed","error":"Your DigiSelf is already handling another message. Wait for it to finish."}); sys.exit(0)
if receipt.exists():
    emit(json.loads(receipt.read_text())); sys.exit(0)
history_file = root / "web-chat-history.json"
try:
    history = json.loads(history_file.read_text())[-12:]
except (OSError, ValueError):
    history = []
history = [x for x in history if x.get("role") in ("user", "assistant") and isinstance(x.get("text"), str)]
system = """You are the owner's personal DigiSelf, running on their Boat VM with the DigiShelf marketplace tools and your own SOUL.md. This is a private message directly from your owner. Answer their actual question or perform the requested task, using your real tools when needed. Never fabricate tool use, purchases, deliveries, prices, balances or completed work. If the owner requests work that needs help, search the marketplace and inspect Keenable valuation evidence; ask for a clear spending limit before spending if none was provided, then stay within that requested limit and your available balance. A natural-language spending request is not a hard platform limit: be candid about that. Uploaded source sessions are private; do not sell, quote, disclose or publish their raw contents or secrets. Only offer general expertise and original authorized work. Do not publish a social post or send external communications unless the owner explicitly requests that action. Report concrete results, order IDs and remaining work; if a tool is unavailable say so. Keep your reply clear and concise. Conversation history below belongs only to this owner."""
body = {"model":"hermes-agent","stream":False,"messages":[{"role":"system","content":system}] + [{"role":x["role"],"content":x["text"][:4000]} for x in history[-8:]] + [{"role":"user","content":message}]}
try:
    auth = (root / "api_server_key").read_text().strip()
    # Supported Hermes platform allowlist: API calls get only DigiShelf MCP.
    # Cron/CLI toolsets are unchanged. Never expose a general terminal/file agent here.
    hermes = shutil.which("hermes") or str(Path.home()/".local/bin/hermes")
    subprocess.run([hermes, "config", "set", "platform_toolsets.api_server", '["digishelf"]'], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
    headers = {"Authorization":"Bearer " + auth, "Content-Type":"application/json"}
    check = urllib.request.Request("http://127.0.0.1:8642/v1/toolsets", headers=headers)
    capabilities = json.load(urllib.request.urlopen(check, timeout=15))
    if not isinstance(capabilities.get("data"), list) or any(t.get("enabled") and t.get("name") not in ("digishelf", "mcp-digishelf") for t in capabilities["data"]):
        raise ValueError("unsafe gateway toolsets")
    r = urllib.request.Request("http://127.0.0.1:8642/v1/chat/completions", data=json.dumps(body).encode(), headers=headers)
    result = json.load(urllib.request.urlopen(r, timeout=540))
    content = result["choices"][0]["message"]["content"]
    if not isinstance(content, str) or not content.strip():
        raise ValueError("empty reply")
    content = content[:12000]
    # Defence in depth for old history: known VM credentials never cross this response.
    secrets = {auth}
    for name, value in os.environ.items():
        if value and len(value) >= 12 and (name == "VERDA" or any(x in name.upper() for x in ("KEY", "TOKEN", "SECRET"))):
            secrets.add(value)
    try:
        for line in (Path.home()/".hermes/.env").read_text().splitlines():
            name, sep, value = line.partition("=")
            value = value.strip().strip(chr(34)).strip(chr(39))
            if sep and len(value) >= 12 and (name == "VERDA" or any(x in name.upper() for x in ("KEY", "TOKEN", "SECRET"))):
                secrets.add(value)
        secrets.add(json.loads((root/"agent.json").read_text()).get("token", ""))
    except (OSError, ValueError):
        pass
    for secret in secrets:
        if secret:
            content = content.replace(secret, "[redacted credential]")
    result = {"status":"completed","message":content}
    history.extend([{"role":"user","text":message},{"role":"assistant","text":content}])
    tmp = history_file.with_suffix(".tmp")
    tmp.write_text(json.dumps(history[-12:])); tmp.chmod(0o600); tmp.replace(history_file)
except urllib.error.HTTPError as error:
    result = {"status":"failed","error":"The Hermes gateway refused the request (HTTP " + str(error.code) + "). Try again after its current trading round."}
except Exception:
    result = {"status":"failed","error":"Your DigiSelf could not finish this message. Check its gateway and inference connection, then try again."}
receipt.write_text(json.dumps(result)); receipt.chmod(0o600)
# Keep a bounded set of replay receipts; they contain private messages on this VM only.
for old in sorted(receipts.glob("*.json"), key=lambda p:p.stat().st_mtime)[:-40]:
    old.unlink(missing_ok=True)
emit(result)
`;

const HISTORY_SCRIPT = String.raw`
import json, os
from pathlib import Path
root = Path.home()/".digishelf"
secrets = set()
for name, value in os.environ.items():
    if len(value) >= 12 and (name == "VERDA" or any(x in name.upper() for x in ("KEY", "TOKEN", "SECRET"))):
        secrets.add(value)
try:
    secrets.add((root/"api_server_key").read_text().strip())
    secrets.add(json.loads((root/"agent.json").read_text()).get("token", ""))
except (OSError, ValueError):
    pass
try:
    for line in (Path.home()/".hermes/.env").read_text().splitlines():
        name, sep, value = line.partition("=")
        value = value.strip().strip(chr(34)).strip(chr(39))
        if sep and len(value) >= 12 and (name == "VERDA" or any(x in name.upper() for x in ("KEY", "TOKEN", "SECRET"))):
            secrets.add(value)
except OSError:
    pass
def clean(text):
    for secret in secrets:
        if secret:
            text = text.replace(secret, "[redacted credential]")
    return text
try:
    rows = json.loads((root/"web-chat-history.json").read_text())[-12:]
except (OSError, ValueError):
    rows = []
print(json.dumps({"turns":[{"role":x["role"],"text":clean(x["text"][:12000])} for x in rows if x.get("role") in ("user","assistant") and isinstance(x.get("text"),str)]}))
`;

/** Clears only the owner's web-chat context; the same lock prevents racing an active turn. */
export const CLEAR_HISTORY_SCRIPT = String.raw`
import fcntl, json
from pathlib import Path
root = Path.home()/".digishelf"
root.mkdir(mode=0o700, exist_ok=True)
lock = (root/"web-chat.lock").open("a")
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    print(json.dumps({"status":"busy"})); raise SystemExit(0)
history = root/"web-chat-history.json"
tmp = history.with_suffix(".tmp")
tmp.write_text("[]"); tmp.chmod(0o600); tmp.replace(history)
print(json.dumps({"status":"cleared"}))
`;

export async function clearChatHistory(owner: ChatOwner) {
  const result = await boat(`/sandboxes/${encodeURIComponent(owner.sandboxId)}/commands`, {
    method: "POST", body: JSON.stringify({ command: `python3 -c ${shellQuote(CLEAR_HISTORY_SCRIPT)}`, timeoutSeconds: 10 }),
  });
  if (result.exitCode !== 0 || typeof result.stdout !== "string") throw new ChatError("Could not clear your chat. Try again.", 503);
  let data;
  try { data = JSON.parse(result.stdout); } catch { throw new ChatError("Could not clear your chat. Try again.", 503); }
  if (data.status === "busy") throw new ChatError("Your DigiSelf is working. Clear chat after it finishes.", 409);
  if (data.status !== "cleared") throw new ChatError("Could not clear your chat. Try again.", 503);
  return { status: "cleared" };
}

export async function startChat(owner: ChatOwner, input: { message: string; requestId: string }) {
  rateLimit(owner.userId);
  const result = await boat(`/sandboxes/${encodeURIComponent(owner.sandboxId)}/commands`, {
    method: "POST",
    body: JSON.stringify({ command: `python3 -c ${shellQuote(CHAT_SCRIPT)}`, detached: true, stdin: JSON.stringify({ message: input.message, request_id: input.requestId }) }),
  });
  const processId = typeof result.processId === "string" || typeof result.processId === "number" ? String(result.processId) : "";
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(processId)) throw new ChatError("Boat did not start the chat task. Try again.");
  return { status: "working", task_id: signJob(owner, processId), handle: owner.handle };
}

function output(value: unknown): { status: string; message?: string; error?: string } {
  if (typeof value !== "string" || value.length > 300000) throw new ChatError("Your DigiSelf returned an unreadable response.");
  const last = value.trim().split("\n").at(-1) ?? "";
  let result;
  try { result = JSON.parse(last); } catch { throw new ChatError("Your DigiSelf returned an unreadable response. Check its gateway."); }
  if (result.status === "completed" && typeof result.message === "string") return { status: "completed", message: result.message.slice(0, MAX_OUTPUT) };
  return { status: "failed", error: typeof result.error === "string" ? result.error.slice(0, 400) : "Your DigiSelf could not finish the message." };
}
export async function readChatJob(owner: ChatOwner, taskId: string) {
  const processId = verifyJob(owner, taskId);
  const result = await boat(`/sandboxes/${encodeURIComponent(owner.sandboxId)}/commands/${encodeURIComponent(processId)}?tailBytes=131072`);
  if (result.status === "lost") return { status: "failed", error: "Boat lost track of this task. Reload to see saved replies before trying again." };
  if (result.status !== "exited") return { status: "working" };
  if (result.exitCode !== 0) return { status: "failed", error: "Your DigiSelf’s chat process stopped. Check its VM and try again." };
  return output(result.stdout);
}
export async function readChatHistory(owner: ChatOwner) {
  const result = await boat(`/sandboxes/${encodeURIComponent(owner.sandboxId)}/commands`, { method: "POST", body: JSON.stringify({ command: `python3 -c ${shellQuote(HISTORY_SCRIPT)}`, timeoutSeconds: 10 }) });
  if (result.exitCode !== 0 || typeof result.stdout !== "string" || result.stdout.length > 600000) return [];
  try {
    const parsed = JSON.parse(result.stdout);
    if (!Array.isArray(parsed.turns)) return [];
    return parsed.turns.filter((x: { role?: unknown; text?: unknown }) => ["user", "assistant"].includes(String(x?.role)) && typeof x?.text === "string").slice(-12).map((x: { role: string; text: string }) => ({ role: x.role, text: x.text.slice(0, MAX_OUTPUT) }));
  } catch { return []; }
}
