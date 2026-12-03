#!/bin/sh
# DigiShelf: upload your coding-agent session logs so DigiShelf can build your DigiSelf.
#
#   curl -fsSL __ORIGIN__/upload.sh | sh -s -- <token> [--yes] [--dry-run] [--max-mb N] [--only claude|codex]
#
# Finds the session logs of the coding agents you use:
#   Claude Code  ~/.claude/projects/**/*.jsonl   (CLAUDE_PROJECTS_DIR to override)
#   Codex        ~/.codex/sessions/**/*.jsonl    (CODEX_SESSIONS_DIR to override)
# packs the newest of each (up to --max-mb of raw logs per tool, default 200, and at most 50 MB
# compressed) into a .tar.gz,
# shows you what it will send, asks, then uploads them to your account.
# Session logs can contain code, file contents and secrets you pasted: review before saying yes.
set -eu

DIGISHELF_URL="${DIGISHELF_URL:-__ORIGIN__}"
TOKEN="${DIGISHELF_TOKEN:-}"
CLAUDE_DIR="${CLAUDE_PROJECTS_DIR:-$HOME/.claude/projects}"
CODEX_DIR="${CODEX_SESSIONS_DIR:-${CODEX_HOME:-$HOME/.codex}/sessions}"
YES=0; DRY=0; MAX_MB=200; ONLY=""

die() { printf 'digishelf: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*" >&2; }

while [ $# -gt 0 ]; do
  case "$1" in
    -y|--yes) YES=1 ;;
    --dry-run) DRY=1 ;;
    --max-mb) shift; MAX_MB="${1:?--max-mb needs a number}" ;;
    --only) shift; ONLY="${1:?--only needs claude or codex}" ;;
    -h|--help) say "usage: curl -fsSL $DIGISHELF_URL/upload.sh | sh -s -- <token> [--yes] [--dry-run] [--max-mb N] [--only claude|codex]"; exit 0 ;;
    dsk_*) TOKEN="$1" ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done

case "$ONLY" in ""|claude|codex) ;; *) die "--only must be claude or codex" ;; esac
[ -n "$TOKEN" ] || die "missing token: copy the command from $DIGISHELF_URL/agent"
command -v curl >/dev/null || die "curl is required"

TMP=$(mktemp -d "${TMPDIR:-/tmp}/digishelf.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM
: >"$TMP/packed"

# "mtime size path" per file, newest first (GNU and BSD stat differ).
if stat -c '%Y' . >/dev/null 2>&1; then STAT='stat -c %Y\ %s\ %n'; else STAT='stat -f %m\ %z\ %N'; fi
mb() { awk -v b="$1" 'BEGIN { printf "%.1f MB", b / 1048576 }'; }

pack() {  # pack <key> <source label> <dir>: archive the newest sessions of one tool
  key=$1; label=$2; dir=$3
  [ -d "$dir" ] || return 0
  (cd "$dir" && find . -type f -name '*.jsonl' -exec sh -c "$STAT \"\$@\"" sh {} +) | sort -rn >"$TMP/$key.all"
  [ -s "$TMP/$key.all" ] || return 0
  budget=$((MAX_MB * 1024 * 1024))
  while :; do
    awk -v max="$budget" '
      { size = $2; path = $0; sub(/^[0-9]+ [0-9]+ /, "", path)
        if (total + size > max && n > 0) exit
        total += size; n++; print path > "/dev/stderr" }
      END { print n, total }' "$TMP/$key.all" 2>"$TMP/$key.list" >"$TMP/$key.stats"
    # COPYFILE_DISABLE: no macOS "._*" metadata entries in the archive.
    COPYFILE_DISABLE=1 tar -czf "$TMP/$key.tar.gz" -C "$dir" -T "$TMP/$key.list"
    read -r files raw <"$TMP/$key.stats"
    bytes=$(wc -c <"$TMP/$key.tar.gz" | tr -d ' ')
    # Storage takes at most 50 MB per archive: keep only the newest sessions that fit.
    [ "$bytes" -gt 50000000 ] || break
    [ "$files" -gt 1 ] || die "your newest $label session alone is over 50 MB compressed"
    budget=$(awk -v r="$raw" -v b="$bytes" 'BEGIN { printf "%d", r * 45000000 / b }')
  done
  # Manifest of what is in the archive (path, size, mtime) so the web page can show it.
  head -n "$files" "$TMP/$key.all" | awk 'BEGIN { printf "[" }
    { m = $1; b = $2; p = $0; sub(/^[0-9]+ [0-9]+ /, "", p); sub(/^\.\//, "", p)
      gsub(/["\\[:cntrl:]]/, "_", p)
      printf "%s{\"path\":\"%s\",\"bytes\":%s,\"mtime\":%s}", (NR > 1 ? "," : ""), p, b, m }
    END { printf "]" }' >"$TMP/$key.manifest"
  total=$(wc -l <"$TMP/$key.all" | tr -d ' ')
  printf '%s %s %s %s %s %s\n' "$key" "$label" "$files" "$bytes" "$raw" "$total" >>"$TMP/packed"
  say "  $(printf '%-12s' "$label:") $files of $total sessions (newest first), $(mb "$raw") -> $(mb "$bytes") compressed"
  say "               from $dir"
}

say "DigiShelf session upload"
[ "$ONLY" = codex ] || pack claude claude-code "$CLAUDE_DIR"
[ "$ONLY" = claude ] || pack codex codex "$CODEX_DIR"
[ -s "$TMP/packed" ] || die "no coding-agent sessions found (looked in $CLAUDE_DIR and $CODEX_DIR)"
say "  to:          $DIGISHELF_URL"
say "  note:        logs may include code, file contents and anything you pasted into your agents."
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

SENT=0
while read -r key label files bytes raw total; do
  start=$(api /api/sessions/start "{\"files\":$files,\"bytes\":$bytes,\"source\":\"$label\"}")
  upload_id=$(json_get "$start" upload_id)
  upload_url=$(json_get "$start" upload_url)
  [ -n "$upload_id" ] && [ -n "$upload_url" ] || die "unexpected response: $start"
  say "uploading $files $label sessions..."
  code=$(curl -sS -o "$TMP/put" -w '%{http_code}' -X PUT -H 'Content-Type: application/gzip' \
    --data-binary "@$TMP/$key.tar.gz" "$upload_url") || die "upload failed"
  [ "$code" -lt 300 ] || die "upload failed ($code): $(cat "$TMP/put")"
  { printf '{"upload_id":"%s","manifest":' "$upload_id"; cat "$TMP/$key.manifest"; printf '}'; } >"$TMP/$key.complete"
  api /api/sessions/complete "@$TMP/$key.complete" >/dev/null
  SENT=$((SENT + files))
done <"$TMP/packed"
say "done: $SENT sessions uploaded. See $DIGISHELF_URL/agent"
