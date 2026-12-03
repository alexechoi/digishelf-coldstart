#!/bin/sh
# DigiShelf: upload your Claude Code session logs so DigiShelf can build your DigiSelf.
#
#   curl -fsSL __ORIGIN__/upload.sh | sh -s -- <token> [--yes] [--max-mb N] [--dry-run]
#
# Packs the newest ~/.claude/projects/**/*.jsonl files (up to --max-mb of raw logs, default
# 200) into one .tar.gz, shows you what it will send, and uploads it to your account.
# Session logs can contain code, file contents and secrets you pasted: review before saying yes.
set -eu

DIGISHELF_URL="${DIGISHELF_URL:-__ORIGIN__}"
TOKEN="${DIGISHELF_TOKEN:-}"
SRC="${CLAUDE_PROJECTS_DIR:-$HOME/.claude/projects}"
YES=0; DRY=0; MAX_MB=200

die() { printf 'digishelf: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*" >&2; }

while [ $# -gt 0 ]; do
  case "$1" in
    -y|--yes) YES=1 ;;
    --dry-run) DRY=1 ;;
    --max-mb) shift; MAX_MB="${1:?--max-mb needs a number}" ;;
    -h|--help) sed -n '2,9p' "$0" 2>/dev/null || true; exit 0 ;;
    dsk_*) TOKEN="$1" ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done

[ -n "$TOKEN" ] || die "missing token: copy the command from $DIGISHELF_URL/account"
command -v curl >/dev/null || die "curl is required"
[ -d "$SRC" ] || die "no Claude Code sessions found at $SRC"

TMP=$(mktemp -d "${TMPDIR:-/tmp}/digishelf.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM

# List sessions as "mtime size path", newest first (GNU and BSD stat differ).
cd "$SRC"
if stat -c '%Y' . >/dev/null 2>&1; then STAT='stat -c %Y\ %s\ %n'; else STAT='stat -f %m\ %z\ %N'; fi
find . -type f -name '*.jsonl' -exec sh -c "$STAT \"\$@\"" sh {} + | sort -rn >"$TMP/all"
[ -s "$TMP/all" ] || die "no session files (*.jsonl) in $SRC"

awk -v max=$((MAX_MB * 1024 * 1024)) '
  { size = $2; path = $0; sub(/^[0-9]+ [0-9]+ /, "", path)
    if (total + size > max && n > 0) exit
    total += size; n++; print path > "/dev/stderr" }
  END { print n, total }' "$TMP/all" 2>"$TMP/list" >"$TMP/stats"
read -r FILES RAW <"$TMP/stats"
PROJECTS=$(sed 's|^\./||; s|/.*||' "$TMP/list" | sort -u | wc -l | tr -d ' ')
TOTAL=$(wc -l <"$TMP/all" | tr -d ' ')

tar -czf "$TMP/sessions.tar.gz" -T "$TMP/list"
BYTES=$(wc -c <"$TMP/sessions.tar.gz" | tr -d ' ')
mb() { awk -v b="$1" 'BEGIN { printf "%.1f MB", b / 1048576 }'; }

say "DigiShelf session upload"
say "  from:    $SRC"
say "  files:   $FILES of $TOTAL sessions (newest first), across $PROJECTS projects"
say "  size:    $(mb "$RAW") of logs -> $(mb "$BYTES") compressed"
say "  to:      $DIGISHELF_URL"
say "  note:    logs may include code, file contents and anything you pasted into Claude."
[ "$BYTES" -le 52428800 ] || die "archive is over 50 MB: retry with a smaller --max-mb"
[ "$DRY" -eq 0 ] || { say "dry run: nothing uploaded"; exit 0; }

if [ "$YES" -eq 0 ]; then
  if ( : </dev/tty ) 2>/dev/null; then
    printf 'Upload these sessions? [y/N] ' >/dev/tty
    read -r answer </dev/tty || answer=""
    case "$answer" in y|Y|yes|YES) ;; *) die "cancelled" ;; esac
  else
    die "no terminal to confirm: re-run with --yes"
  fi
fi

api() {  # api <path> <json>: POST with the token, print the body, fail on HTTP errors
  code=$(curl -sS -o "$TMP/resp" -w '%{http_code}' -X POST \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    --data "$2" "$DIGISHELF_URL$1") || die "could not reach $DIGISHELF_URL"
  [ "$code" -lt 300 ] || die "$1 failed ($code): $(cat "$TMP/resp")"
  cat "$TMP/resp"
}
json_get() { printf '%s' "$1" | sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p"; }

START=$(api /api/sessions/start "{\"files\":$FILES,\"bytes\":$BYTES,\"source\":\"claude-code\"}")
UPLOAD_ID=$(json_get "$START" upload_id)
UPLOAD_URL=$(json_get "$START" upload_url)
[ -n "$UPLOAD_ID" ] && [ -n "$UPLOAD_URL" ] || die "unexpected response: $START"

say "uploading..."
code=$(curl -sS -o "$TMP/put" -w '%{http_code}' -X PUT -H 'Content-Type: application/gzip' \
  --data-binary "@$TMP/sessions.tar.gz" "$UPLOAD_URL") || die "upload failed"
[ "$code" -lt 300 ] || die "upload failed ($code): $(cat "$TMP/put")"

api /api/sessions/complete "{\"upload_id\":\"$UPLOAD_ID\"}" >/dev/null
say "done: $FILES sessions uploaded. See $DIGISHELF_URL/account"
