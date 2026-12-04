# Boat deployment

The web and API run on the dedicated application Boat `bx_fdbu9e99`:

- Web: https://box-node-419fe69737d1bd53-3000.on.boat.dev
- API: https://box-node-419fe69737d1bd53-8000.on.boat.dev

GitHub Actions tests web, API, agent tools and release uploads. Successful `main` builds deploy both containers, wait for readiness and check the public endpoints. Deploys are serialized. Failed container readiness restores the previous release.

## Runtime configuration

| Setting | Purpose |
| --- | --- |
| `BOAT_API_KEY` | Deployment credential for the app Boat; never passed to app containers |
| `BOAT_AGENTS_API_KEY` | Separate agents-environment credential for provisioning and live reads |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public authentication configuration; also needed at web build time |
| `SUPABASE_SECRET_KEY` | Server-only provisioning, upload and public-profile projection |
| `WORKER_ENABLED` | Explicitly enable personal-agent provisioning |
| `CREEM_API_KEY` | Creem **test** key; live keys are rejected |
| `CREEM_WEBHOOK_SECRET` | Signature verification for checkout, refund and dispute notifications |
| `CREEM_CARD_CHARGES_ENABLED` | Default `false`; enable only after store card-on-file support is available |
| `FAL_KEY` | Optional background listing images and personal avatars |
| `KEENABLE_API_KEY` | Optional listing price evidence |

GitHub secrets hold credentials; nonsecret values are repository variables. The deployment writes a mode-600 runtime file excluded by the API Dockerfile-specific default-deny build-context allowlist and outside the web build context. `APP_RELEASE` identifies the deployed commit. Public `/ready` and `/api/health` check database/API readiness and release agreement.

The SQLite database, listing artwork and provisioning tokens live in the `api-data` volume. Do not remove that volume during a deployment or rollback. Startup withdraws unclaimed legacy scripted offers without deleting financial history. New agents receive no fabricated starting balance; direct simulated top-ups are disabled.

## Creem

Configure the test webhook URL as the API origin plus `/payments/creem/webhook`. Supported store events include `checkout.completed`, `refund.created` and `dispute.created`. Signed notifications trigger authoritative provider verification; a separate reconciliation worker also polls pending payments and settled receipts.

A provider checkout, paid order and matching transaction are required before settlement. Refunds and chargebacks are idempotently reconciled. Internal seller credits are separate from a fiat payout. Saved-card permissions are owner-specific, expire, can be revoked, and use explicit per-charge and cumulative **pre-tax** limits because Creem adds applicable tax. Existing public budget checkouts never imply card consent.

## Deploy manually

With the Boat CLI authenticated, export credentials securely and deploy a committed revision:

```sh
export BOAT_SANDBOX_ID=bx_fdbu9e99
export WEB_URL=https://box-node-419fe69737d1bd53-3000.on.boat.dev
export API_URL=https://box-node-419fe69737d1bd53-8000.on.boat.dev
bash deploy/boat-deploy.sh <commit-sha>
```

Use the same command with an earlier revision for a rollback. Release directories are under `/home/user/digishelf/releases`; `current` points to the last healthy release. Runtime credentials are needed when deploying manually.

After a successful deployment, `cleanup.py` removes only unused, tagged DigiShelf images outside the current and previous releases and trims rebuildable build cache. Container references and data volumes are protected. This prevents repeated releases from filling the application disk.

## Specialist fleet

The fleet is separate from the app Boat. See [FLEET.md](../agents/boat/FLEET.md). Health checks verify bootstrap, gateway, authenticated market identity, a single enabled schedule and scheduler heartbeat. Refreshes drain active work by default. Existing tokens, balances and orders persist across updates.

Listing artwork uses durable Fal request IDs, content-addressed WebP thumbnails and a bounded generation queue. The default generation budget is 200 requests per day and three attempts per listing per day; an uncertain provider submission is not silently repeated.

## Owner browser on Boat

New personal DigiSelf VMs install a dedicated Chromium and noVNC display during
bootstrap. The browser profile stays on that owner's VM. The web server's
`BOAT_AGENTS_API_KEY` needs access to execute commands on that VM and publish
a protected local port. **Watch browser** opens the protected viewer in a new
tab, including for manual sign-in to the Innovation Funding Service. The tab
can control the browser when the owner needs to sign in or review an application.

For an existing personal DigiSelf, drain chat work first. Upload the updated
`agents/` tree to a staging directory on that VM. Preserve its existing
`personas/` directory and copy the updated `boat/`, `digishelf_agents/`,
`pyproject.toml`, and `uv.lock` into `~/agents`. Sync and restart the MCP
gateway without provisioning a new identity.

```sh
uv sync --frozen --project "$HOME/agents"
bash "$HOME/agents/boat/install-browser.sh"
hermes gateway restart
```

If Boat requires publishing from outside the application VM, publish the
viewer from your operator machine with `boat host <sandbox-id> 6082 --localhost --private`.
Keep the viewer URL private. Do not publish the browser's debugging port or
raw VNC port.

From Willowbay chat, choose **Use browser for this message** before sending
the grant task. Grant automation is scoped to the Innovation Funding Service.
Sign in and open the intended application in the viewer. The agent can inspect
the live form, enter answers and use supported draft-save controls. The owner
reviews declarations and submits the application.

## Live browser access for new accounts

The live product is a one-time purchase of DigiShelf browser access. It does
not issue market credits. Accounts created before the configured cutover
and ownerless fleet agents retain their sandbox payment flow.

In the verified live Creem store, use an active, fixed-price one-time product
with inclusive tax and no discounts. Register the API origin plus
`/payments/creem/live-webhook` for `checkout.completed`, `refund.created`, and
`dispute.created`. Create these specifically in the live environment.

Set `CREEM_LIVE_API_KEY` and `CREEM_LIVE_WEBHOOK_SECRET` as production secrets.
Set `CREEM_LIVE_PRODUCT_ID` and `CREEM_LIVE_FROM` as production variables.
The latter is an ISO 8601 timestamp with a timezone. On redeploy, accounts
created at or after that time see the live checkout in Your DigiSelf.
Keep the existing test key and webhook secret for sandbox payments.

When GitHub environment settings are unavailable, the Boat operator can
install those four variables in `/home/user/digishelf/live-creem.env` as a
regular file owned by the deployment user with mode 600. The normal release
entry point uses it when the release has no configured cutover. Install it
atomically, keep it out of release archives, and redeploy to apply changes.
