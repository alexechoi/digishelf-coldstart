#!/usr/bin/env bash
# Upload only a committed revision; no checkout credentials or local secrets.
set -euo pipefail
export COPYFILE_DISABLE=1  # Avoid macOS metadata in Linux release archives.
: "${BOAT_SANDBOX_ID:?Set BOAT_SANDBOX_ID}"
: "${WEB_URL:?Set WEB_URL}"
: "${API_URL:?Set API_URL}"
: "${BOAT_API_KEY:?Set BOAT_API_KEY for the Boat file API}"
if [[ -n "${CREEM_API_KEY:-}" ]]; then
  [[ "${CREEM_API_KEY:-}" == creem_test_* ]] || { echo 'Creem requires a sandbox test key.' >&2; exit 2; }
  [[ "${CREEM_MODE:-test}" == test ]] || { echo 'Creem payments must use test mode.' >&2; exit 2; }
fi
[[ "$BOAT_SANDBOX_ID" =~ ^bx_[a-zA-Z0-9]+$ ]] || exit 2
for url in "$WEB_URL" "$API_URL"; do
  [[ "$url" =~ ^https://[a-zA-Z0-9.-]+$ ]] || { echo "Expected an HTTPS origin: $url" >&2; exit 2; }
done
cd "$(dirname "$0")/.."
release=$(git rev-parse --verify "${1:-HEAD}^{commit}")
release_dir="/home/user/digishelf/releases/$release"
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
mkdir "$staging/source"
git archive "$release" | tar -x -C "$staging/source"
printf 'RELEASE=%s\nWEB_URL=%s\nAPI_URL=%s\n' "$release" "$WEB_URL" "$API_URL" > "$staging/source/deploy/runtime.env"
# Shell-escape optional configuration because start.sh sources this file.
# The API Dockerfile-specific allowlist excludes this file from its root build context; the secret is runtime-only.
chmod 600 "$staging/source/deploy/runtime.env"
for name in \
  NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY SUPABASE_SECRET_KEY PUBLIC_SITE_URL \
  CREEM_API_KEY CREEM_MODE CREEM_CARD_CHARGES_ENABLED CREEM_EARNINGS_USER_IDS CREEM_PRODUCT_ID \
  INFERENCE_API_KEY VERDA VERDA_BASE_URL SPECIALIST_MODEL AZURE_OPENAI_API_KEY AZURE_OPENAI_ENDPOINT AZURE_OPENAI_DEPLOYMENT \
  BOAT_AGENTS_API_KEY WORKER_ENABLED KEENABLE_API_KEY FAL_KEY CREEM_WEBHOOK_SECRET \
  CREEM_LIVE_FROM CREEM_LIVE_API_KEY CREEM_LIVE_WEBHOOK_SECRET CREEM_LIVE_TOPUP_PRODUCT_IDS; do
  printf '%s=%q\n' "$name" "${!name:-}" >> "$staging/source/deploy/runtime.env"
done
# Keep the output outside the source tree: GNU tar otherwise reports a changed
# directory and exits nonzero while creating the archive.
tar -czf "$staging/release.tgz" -C "$staging/source" .
remote_archive="/tmp/digishelf-$release-$(date +%s)-$RANDOM.tgz"
# upload.py handles bounded writes, checksum verification and temporary cleanup.
python3 deploy/upload.py "$staging/release.tgz" "$remote_archive"
boat exec "$BOAT_SANDBOX_ID" --timeout 0 "mkdir -p $release_dir && tar -xzf $remote_archive -C $release_dir && rm $remote_archive && cd $release_dir && bash deploy/start.sh"
curl --fail --silent --show-error --retry 12 --retry-all-errors --retry-delay 5 "$WEB_URL/" -o /dev/null
curl --fail --silent --show-error --retry 12 --retry-all-errors --retry-delay 5 "$API_URL/ready"
echo
curl --fail --silent --show-error "$API_URL/openapi.json" -o "$staging/openapi.json"
python3 - "$staging/openapi.json" <<'PYTHON'
import json
import sys
with open(sys.argv[1]) as spec:
    paths = json.load(spec)["paths"]
for path, method in [
    ("/specialists", "post"),
    ("/listings/{listing_id}/specialist", "get"),
    ("/specialists/{listing_id}/diagnose", "post"),
    ("/specialists/{listing_id}/invoke", "post"),
]:
    if method not in paths.get(path, {}):
        raise SystemExit(f"Deployed API is missing {method.upper()} {path}")
print("Verified all four public specialist route contracts")
PYTHON
echo "Deployed $release"
echo "Web: $WEB_URL"
echo "API: $API_URL"
