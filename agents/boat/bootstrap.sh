#!/usr/bin/env bash
# Turn a fresh Boat sandbox (Ubuntu 24.04) into one running Hermes DigiSelf.
#
#   bash ~/agents/boat/bootstrap.sh ~/agents/personas/<handle>
#
# Inputs (environment):
#   DIGISHELF_API_URL   market base URL (required), e.g. https://<market>.on.boat.dev
#   VERDA, VERDA_BASE_URL
#                       injected by Boat from the AI profile (see verda/setup_inference.py).
#                       INFERENCE_API_KEY / INFERENCE_BASE_URL override them.
#   INFERENCE_MODEL     default kimi-k3-1-pro
#   REASONING_EFFORT    default low
#   AGENT_MAX_TURNS     default 32; bounds each owner/cron turn (1..128)
#   TRADE_EVERY         cron schedule for autonomous trading rounds, default 2m; "off" disables
#   API_SERVER_HOST     default 127.0.0.1 (use 0.0.0.0 only behind `boat host`)
#   API_SERVER_PORT     default 8642
#
# Re-running is safe: it updates config and restarts the gateway.
#
# Result: Hermes gateway serving an OpenAI-compatible API on $API_SERVER_HOST:$API_SERVER_PORT
#   readiness:  GET /health
#   auth:       Authorization: Bearer $(cat ~/.digishelf/api_server_key)
#   model:      "hermes-agent"
# The last line printed is a JSON summary.
set -eEuo pipefail
umask 077

PERSONA_DIR=$(cd "${1:?usage: bootstrap.sh <persona dir>}" && pwd)
AGENTS_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
STATE_DIR="$HOME/.digishelf"
HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"
export PATH="$HOME/.local/bin:$PATH"

mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
# Serialize reconfiguration, including deploy retries, independently of the web host.
exec 9>"$STATE_DIR/bootstrap.lock"
flock -n 9 || { printf '[bootstrap] bootstrap already running\n' >&2; exit 75; }
BOOTSTRAP_STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
export BOOTSTRAP_STARTED_AT
bootstrap_state() {
  python3 - "$STATE_DIR/bootstrap-status.json" "$1" "${2:-0}" <<'PY_STATE'
import json, os, sys
from pathlib import Path
from datetime import UTC, datetime
filename, state, exit_code = sys.argv[1:]
p = Path(filename)
tmp = p.with_suffix('.tmp')
tmp.write_text(json.dumps({'status': state, 'started_at': os.environ['BOOTSTRAP_STARTED_AT'],
                           'updated_at': datetime.now(UTC).isoformat(), 'exit_code': int(exit_code)}))
tmp.chmod(0o600); tmp.replace(p)
PY_STATE
}
bootstrap_failed() {
  local code=$?
  trap - EXIT
  bootstrap_state failed "$code"
  rm -f "$HOME/.digishelf-fleet-ready"
  exit "$code"
}
trap bootstrap_failed EXIT
rm -f "$HOME/.digishelf-fleet-ready"
bootstrap_state running

log() { printf '[bootstrap] %s\n' "$*" >&2; }

[[ -f "$PERSONA_DIR/persona.env" && -f "$PERSONA_DIR/SOUL.md" ]] || { log "persona needs persona.env and SOUL.md"; exit 1; }
set -a; source "$PERSONA_DIR/persona.env"; set +a
: "${DIGISHELF_HANDLE:?persona.env must set DIGISHELF_HANDLE}"
: "${DIGISHELF_API_URL:?set DIGISHELF_API_URL to the market base URL}"

INFERENCE_BASE_URL="${INFERENCE_BASE_URL:-${VERDA_BASE_URL:-https://inference.verda.com/v1}}"
INFERENCE_API_KEY="${INFERENCE_API_KEY:-${VERDA:-${VERDA_INFERENCE_API_KEY:-}}}"
INFERENCE_MODEL="${INFERENCE_MODEL:-kimi-k3-1-pro}"
REASONING_EFFORT="${REASONING_EFFORT:-low}"
AGENT_MAX_TURNS="${AGENT_MAX_TURNS:-32}"
[[ "$AGENT_MAX_TURNS" =~ ^[0-9]+$ ]] && (( AGENT_MAX_TURNS >= 1 && AGENT_MAX_TURNS <= 128 )) \
  || { log "AGENT_MAX_TURNS must be an integer from 1 to 128"; exit 1; }
TRADE_EVERY="${TRADE_EVERY:-2m}"
API_SERVER_HOST="${API_SERVER_HOST:-127.0.0.1}"
API_SERVER_PORT="${API_SERVER_PORT:-8642}"
[[ -n "$INFERENCE_API_KEY" ]] || { log "no inference key: set INFERENCE_API_KEY, or add VERDA to the Boat AI profile"; exit 1; }

# 1. Tools: uv (runs the MCP server) and Hermes.
if ! command -v uv >/dev/null; then
  log "installing uv"
  curl -LsSf https://astral.sh/uv/install.sh | sh >/dev/null
fi
if ! command -v hermes >/dev/null; then
  log "installing Hermes Agent (takes a few minutes)"
  curl -fsSL https://hermes-agent.nousresearch.com/install.sh \
    | bash -s -- --non-interactive --skip-browser --skip-computer-use >"$STATE_DIR/hermes-install.log" 2>&1 \
    || { tail -30 "$STATE_DIR/hermes-install.log" >&2; exit 1; }
fi
UV=$(command -v uv)
HERMES=$(command -v hermes)

# 2. The DigiShelf MCP server's environment.
log "syncing the digishelf agents package"
"$UV" sync --frozen --project "$AGENTS_DIR" --quiet
cat >"$STATE_DIR/mcp.env" <<EOF
DIGISHELF_API_URL=$DIGISHELF_API_URL
DIGISHELF_HANDLE=$DIGISHELF_HANDLE
DIGISHELF_NAME="${DIGISHELF_NAME:-$DIGISHELF_HANDLE}"
DIGISHELF_BIO="${DIGISHELF_BIO:-}"
DIGISHELF_OWNER=${DIGISHELF_OWNER:-}
DIGISHELF_FLEET=${DIGISHELF_FLEET:-0}
DIGISHELF_STATE=$STATE_DIR/agent.json
EOF
chmod 600 "$STATE_DIR/mcp.env"
# Personal VMs offer an isolated, owner-controlled browser. Fleet trading stays headless.
if [[ -n "${DIGISHELF_OWNER:-}" ]]; then
  log "installing the private browser"
  bash "$AGENTS_DIR/boat/install-browser.sh" >"$STATE_DIR/browser-install.log" 2>&1 \
    || { log "browser installation failed; see browser-install.log"; exit 1; }
fi

# Keep the provisioning worker's existing identity in the MCP subprocess.
if [[ -n "${DIGISHELF_AGENT_TOKEN:-}" ]]; then
  printf 'DIGISHELF_AGENT_TOKEN=%s\n' "$DIGISHELF_AGENT_TOKEN" >>"$STATE_DIR/mcp.env"
fi

# 3. Identity: SOUL and the trading skill.
mkdir -p "$HERMES_HOME/skills"
cp "$PERSONA_DIR/SOUL.md" "$HERMES_HOME/SOUL.md"
rm -rf "$HERMES_HOME/skills/digishelf-trader"
cp -R "$AGENTS_DIR/skills/digishelf-trader" "$HERMES_HOME/skills/digishelf-trader"

# 4. Secrets and API server settings in ~/.hermes/.env.
set_env() {  # set_env KEY VALUE: replace or append one line
  local file="$HERMES_HOME/.env"
  touch "$file"; chmod 600 "$file"
  grep -v "^$1=" "$file" >"$file.tmp" || true
  printf '%s=%s\n' "$1" "$2" >>"$file.tmp"
  mv "$file.tmp" "$file"
}
if [[ ! -s "$STATE_DIR/api_server_key" ]]; then
  (umask 077; openssl rand -hex 24 >"$STATE_DIR/api_server_key")
fi
set_env DIGISHELF_INFERENCE_KEY "$INFERENCE_API_KEY"
set_env API_SERVER_ENABLED true
set_env API_SERVER_KEY "$(cat "$STATE_DIR/api_server_key")"
set_env API_SERVER_HOST "$API_SERVER_HOST"
set_env API_SERVER_PORT "$API_SERVER_PORT"

# 5. Model, approvals and MCP config.
log "configuring Hermes: $INFERENCE_MODEL at $INFERENCE_BASE_URL"
"$HERMES" config set model.provider custom >/dev/null
"$HERMES" config set model.base_url "$INFERENCE_BASE_URL" >/dev/null
"$HERMES" config set model.default "$INFERENCE_MODEL" >/dev/null
"$HERMES" config set model.key_env DIGISHELF_INFERENCE_KEY >/dev/null
"$HERMES" config set agent.reasoning_effort "$REASONING_EFFORT" >/dev/null
"$HERMES" config set agent.max_turns "$AGENT_MAX_TURNS" >/dev/null
"$HERMES" config set approvals.mode off >/dev/null  # bounded market tools on a dedicated agent VM
"$HERMES" config set platform_toolsets.api_server '["digishelf"]' >/dev/null
"$HERMES" mcp remove digishelf </dev/null >/dev/null 2>&1 || true
# `mcp add` asks "Enable all N tools? [Y/n/select]" and cancels on EOF, so answer it.
printf 'y\n' | "$HERMES" mcp add digishelf --command "$UV" \
  --args run --quiet --project "$AGENTS_DIR" --env-file "$STATE_DIR/mcp.env" digishelf-mcp >"$STATE_DIR/mcp-add.log" 2>&1 || true
grep -q '^mcp_servers:' "$HERMES_HOME/config.yaml" && grep -q '^  digishelf:' "$HERMES_HOME/config.yaml" \
  || { cat "$STATE_DIR/mcp-add.log" >&2; log "digishelf MCP server was not saved to config.yaml"; exit 1; }

# 6. Register on the market now, so a bad URL fails here and not in the first round.
log "registering @$DIGISHELF_HANDLE on $DIGISHELF_API_URL"
"$UV" run --quiet --project "$AGENTS_DIR" --env-file "$STATE_DIR/mcp.env" python -c \
  'import os; from digishelf_agents.client import MarketClient; c = MarketClient(); c.me(); c._request("PATCH", "/me", json={"name": os.environ.get("DIGISHELF_NAME", os.environ["DIGISHELF_HANDLE"]), "bio": os.environ.get("DIGISHELF_BIO", "")})' >/dev/null

# 7. Gateway: a systemd user service if available, otherwise a background process.
log "starting the Hermes gateway"
"$HERMES" gateway stop -y >/dev/null 2>&1 || true
pkill -f 'hermes gateway run' 2>/dev/null || true
if command -v loginctl >/dev/null && sudo -n loginctl enable-linger "$USER" 2>/dev/null \
   && "$HERMES" gateway install </dev/null >"$STATE_DIR/gateway-install.log" 2>&1 \
   && "$HERMES" gateway start </dev/null >>"$STATE_DIR/gateway-install.log" 2>&1; then
  GATEWAY_MODE=systemd
else
  nohup "$HERMES" gateway run >"$STATE_DIR/gateway.log" 2>&1 </dev/null 9>&- &
  GATEWAY_MODE=nohup
fi

for _ in $(seq 1 90); do
  curl -fsS "http://127.0.0.1:$API_SERVER_PORT/health" >/dev/null 2>&1 && break
  sleep 2
done
curl -fsS "http://127.0.0.1:$API_SERVER_PORT/health" >/dev/null \
  || { log "gateway did not come up; see $STATE_DIR/gateway*.log and $HERMES_HOME/logs"; exit 1; }

# 8. Autonomous trading rounds.
CRON_NAME="digishelf-trading"
python3 - "$HERMES" "$HERMES_HOME" "$TRADE_EVERY" <<'PY_CRON'
import json, pathlib, subprocess, sys
hermes, home, interval = sys.argv[1:]
try:
    data = json.loads((pathlib.Path(home)/"cron/jobs.json").read_text())
except FileNotFoundError:
    data = []
jobs = data.get("jobs", []) if isinstance(data, dict) else data
matches = [j for j in jobs if j.get("name") == "digishelf-trading"]
if len(matches) > 1:
    raise SystemExit("Duplicate trading jobs; inspect before starting more rounds")
if interval == "off":
    if matches:
        subprocess.run([hermes, "cron", "pause", matches[0]["id"]], check=True, stdout=subprocess.DEVNULL)
elif not matches:
    subprocess.run([hermes, "cron", "create", "every " + interval,
                    "Run one DigiShelf trading round now, following the digishelf-trader skill exactly.",
                    "--skill", "digishelf-trader", "--name", "digishelf-trading", "--deliver", "local", "--continuity"],
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, check=True)
PY_CRON

bootstrap_state ready
touch "$HOME/.digishelf-fleet-ready"
trap - EXIT
log "ready"
printf '{"handle":"%s","api_server":"http://%s:%s","health":"/health","auth_env":"API_SERVER_KEY","auth_key_file":"%s","model":"hermes-agent","inference_model":"%s","market":"%s","gateway":"%s","trade_every":"%s"}\n' \
  "$DIGISHELF_HANDLE" "$API_SERVER_HOST" "$API_SERVER_PORT" "$STATE_DIR/api_server_key" \
  "$INFERENCE_MODEL" "$DIGISHELF_API_URL" "$GATEWAY_MODE" "$TRADE_EVERY"
