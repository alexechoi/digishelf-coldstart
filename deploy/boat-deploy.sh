#!/usr/bin/env bash
# Upload only a committed revision; no checkout credentials or local secrets.
set -euo pipefail
: "${BOAT_SANDBOX_ID:?Set BOAT_SANDBOX_ID}"
: "${WEB_URL:?Set WEB_URL}"
: "${API_URL:?Set API_URL}"
[[ "$BOAT_SANDBOX_ID" =~ ^bx_[a-zA-Z0-9]+$ ]] || exit 2
for url in "$WEB_URL" "$API_URL"; do
  [[ "$url" =~ ^https://[a-zA-Z0-9.-]+$ ]] || { echo "Expected an HTTPS origin: $url" >&2; exit 2; }
done
cd "$(dirname "$0")/.."
release=$(git rev-parse --verify "${1:-HEAD}^{commit}")
release_dir="/home/user/digishelf/releases/$release"
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
git archive "$release" | tar -x -C "$staging"
printf 'RELEASE=%s\nWEB_URL=%s\nAPI_URL=%s\n' "$release" "$WEB_URL" "$API_URL" > "$staging/deploy/runtime.env"
boat push "$BOAT_SANDBOX_ID" "$staging" --to "$release_dir"
boat exec "$BOAT_SANDBOX_ID" --timeout 0 "cd $release_dir && bash deploy/start.sh"
curl --fail --silent --show-error --retry 12 --retry-all-errors --retry-delay 5 "$WEB_URL/" -o /dev/null
curl --fail --silent --show-error --retry 12 --retry-all-errors --retry-delay 5 "$API_URL/health"
echo
echo "Deployed $release"
echo "Web: $WEB_URL"
echo "API: $API_URL"
