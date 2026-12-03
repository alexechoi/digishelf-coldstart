# Boat deployment

Next.js and FastAPI run as Docker Compose services on the always-on Boat sandbox
`bx_fdbu9e99` (`digishelf-apps`). Boat terminates HTTPS. Direct inbound connections
are disabled; only the two hosted application ports are public.

- Web: https://box-node-419fe69737d1bd53-3000.on.boat.dev
- API: https://box-node-419fe69737d1bd53-8000.on.boat.dev
- API docs: https://box-node-419fe69737d1bd53-8000.on.boat.dev/docs

## CI/CD

`.github/workflows/ci.yml` runs frontend lint/build and API tests for pull requests
and pushes to `main`. Successful runs on `main` deploy both apps, wait for Docker
health checks, and check the public endpoints. Deploys are serialized. Failed
container health checks restore the previous release when one exists. Brief
downtime is possible while containers are replaced.

GitHub repository configuration:

- Secret `BOAT_API_KEY`: a key scoped to this sandbox, with the `full-sandbox`
  preset. Rotate the key when it expires (365 days after initial setup).
- Variable `BOAT_SANDBOX_ID`: `bx_fdbu9e99`.
- Variable `BOAT_WEB_URL`: the web origin above.
- Variable `BOAT_API_URL`: the API origin above.

The frontend receives `NEXT_PUBLIC_API_URL` at build time and `API_URL` for
server-side requests (`http://api:8000`). FastAPI allows the web origin through
`CORS_ORIGINS`. The current frontend is still the initial Next.js starter page.

## Manual deployment and rollback

Sign in to Boat, export `BOAT_API_KEY` from your secure credential store, set the
three variables below, then deploy any committed revision. Uploads use the Boat
file API in 1 MiB chunks so SSH access is unnecessary. The sandbox reassembles
the archive in a private temporary directory and verifies its SHA-256 checksum
before making it available to the deploy script. This avoids the file API's
5 MiB inline-write limit while keeping the `boat-only` inbound policy (which
blocks signed large-file upload URLs). Temporary chunks are removed after
success or failure:

```bash
export BOAT_SANDBOX_ID=bx_fdbu9e99
export WEB_URL=https://box-node-419fe69737d1bd53-3000.on.boat.dev
export API_URL=https://box-node-419fe69737d1bd53-8000.on.boat.dev
bash deploy/boat-deploy.sh HEAD
# Roll back by passing an earlier commit that contains the deploy configuration.
bash deploy/boat-deploy.sh <commit-sha>
```

Releases live under `/home/user/digishelf/releases/<commit-sha>`; `current` points
to the last successful release. Runtime environment files stay on the sandbox.
Containers restart after crashes and VM restarts. Auto-stop is disabled, so this
sandbox continues to consume Boat compute until explicitly stopped.

```bash
boat exec bx_fdbu9e99 'cd /home/user/digishelf/current && docker compose --env-file deploy/runtime.env -f deploy/compose.yml ps'
boat exec bx_fdbu9e99 'cd /home/user/digishelf/current && docker compose --env-file deploy/runtime.env -f deploy/compose.yml logs --tail 100'
boat stop bx_fdbu9e99  # Stops the website and API as well as compute usage.
boat resume bx_fdbu9e99
```

## Supabase configuration

For the Supabase auth/session-upload app, configure these in GitHub repository
settings (or the `production` environment):

| Setting | GitHub type | Deployment use |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Variable | Web image build arg and web runtime env |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Variable | Web image build arg and web runtime env |
| `SUPABASE_SECRET_KEY` | Secret | Web and API runtime env only |

The project URL is `https://blersrlvhmysskllpzvr.supabase.co`. Enter actual key
values through GitHub settings or `gh secret set`; keep them out of source,
chat, and Concord. Credential setup is separate from this deployment wiring.
Values are optional so the starter/public app continues to deploy before auth
is configured. Login and session uploads need the auth app changes plus the
relevant Supabase configuration and database setup.

The deployment writes shell-escaped values into a mode-600 `deploy/runtime.env`
in the release. That file is outside the `web/` and `api/` Docker build contexts.
Compose passes the shared Supabase secret to the web and API containers; neither
image receives it as a build argument. `PUBLIC_SITE_URL` uses `BOAT_WEB_URL` in CI and defaults to
`WEB_URL` in Compose. For a manual deployment, export the Supabase variables
alongside the Boat variables above.

Changing a public Supabase variable requires another deployment because Next.js
inlines it during the build. After changing GitHub configuration, run the workflow
on `main` or push a change to `main`.

## Earnings runtime configuration

The web server's read-only Earnings view uses the following GitHub settings:

| Setting | GitHub type | Default |
| --- | --- | --- |
| `CREEM_API_KEY` | Existing secret | Unset if not configured |
| `CREEM_MODE` | Variable | `test` |
| `CREEM_EARNINGS_USER_IDS` | Variable | Empty: no viewers allowed |
| `CREEM_PRODUCT_ID` | Optional variable | Empty: store-wide results |

These are web runtime settings, with no public Next.js variables or image build
arguments. The key uses the mode-600 runtime file outside Docker build contexts;
the application deployment key `BOAT_API_KEY` remains absent from that file and
both containers. These Earnings settings do not enable provisioning or
a payment provider.

Keep `CREEM_MODE=test` for the supplied test key. The Earnings app validates the
signed-in Supabase user and checks its UUID against `CREEM_EARNINGS_USER_IDS`
before calling Creem. Until explicitly approved UUIDs are entered, access is
denied for all users. Do not select or derive a viewer list automatically.
`CREEM_PRODUCT_ID` narrows the view when the store includes other products.
After updating these GitHub settings, redeploy `main`; no code change is needed.

## Market API data and settings

The API keeps its SQLite database in the `api-data` Docker volume (`/data`), so
market data survives redeploys and rollbacks. It runs with defaults (demo seed
on, simulated payments, keyless Keenable price search with fixed fallbacks, admin
disabled). Optional settings:
`ADMIN_TOKEN` (enables dispute resolution), `KEENABLE_API_KEY`, `SEED_DEMO`,
`PAYMENTS_PROVIDER`; see `api/README.md`. The pricing key is supplied through
GitHub secrets. The other market settings keep their defaults in CI deployments
unless their deployment passthrough is added explicitly.

## Provisioning worker credentials

The API worker reads queued DigiSelves from Supabase and provisions Hermes
agents on Boat. Its runtime configuration is:

| API variable | Source | Container scope |
| --- | --- | --- |
| `SUPABASE_URL` | GitHub variable `NEXT_PUBLIC_SUPABASE_URL` | API; web uses the public variable name |
| `SUPABASE_SECRET_KEY` | Existing GitHub secret | Shared by API worker and web server |
| `BOAT_AGENTS_API_KEY` | Dedicated GitHub secret of the same name | API provisioning and web live-state reads |
| `DIGISHELF_API_URL` | Public `API_URL` deployment origin | API and the agents it provisions |
| `AGENTS_DIR` | `/agents`, read-only mount of the release's `agents/` directory | API only |
| `WORKER_ENABLED` | Optional GitHub variable, default `false` | API only |

`BOAT_AGENTS_API_KEY` is a separate Boat credential restricted to the
`digishelf-agents` environment (`e3ba8e35-fddc-4af2-83c7-e57b01fcd8b2`). It must
not have access to the application VM `bx_fdbu9e99`. The existing provisioner
credential expires on January 2, 2027; rotate it in GitHub before that date.

Worker credentials are optional in deployment configuration so they can be
staged alongside the worker implementation. The worker requires an explicit
`WORKER_ENABLED=true`; credentials alone do not enable it. Leave that GitHub
variable unset until the market API and worker have merged and David approves
activation. Then set it to `true` and redeploy. The persistent `/data` volume
keeps both the market database and `worker-tokens.json` across redeployments.

The public market URL is required because the provisioned sandboxes use it;
`http://api:8000` is internal to Compose and cannot be used here. The worker reads
its bootstrap and MCP source from the read-only `/agents` mount. The bind mount
fails if the source directory is absent rather than creating an empty one.
`BOAT_ENVIRONMENT` defaults in the worker to `digishelf-agents`. No inference
credential is passed into the API; soul summarization uses the agent sandbox's
injected inference credential. Like the Supabase secret, the worker key is stored in
the mode-600 runtime file outside Docker build contexts and passed at runtime.
The API worker and server-side web live-state view share this environment-scoped
agents key. `BOAT_API_KEY`, the application deployment credential, stays in the
GitHub deploy step; it is never written to `runtime.env` or supplied to either
application container.

## Creem payment credential

The API payment provider and read-only web Earnings view share the GitHub secret
`CREEM_API_KEY`. It uses mode-600 `runtime.env`, outside Docker build contexts,
and is passed at runtime to both servers. The configured credential is a test
key; its value is not stored in source or documentation.

Creem sandbox checkout routes (`/topups`, `/topups/{id}` and
`/payments/creem/webhook`) are enabled by a `creem_test_` key. The backend fixes
the API origin to the Creem test service and refuses live keys. Deployment also
rejects a non-test key or non-test `CREEM_MODE` before uploading a release.

Leave `PAYMENTS_PROVIDER=simulated` and `TOPUP_ENABLED` off: those settings only
control the old direct `/me/topup` route, not Creem checkout. `creem` is not a
registered provider for that route and must not be used as its selector.

The API receives optional `CREEM_PRODUCT_ID` from the existing GitHub variable;
otherwise it finds or creates the sandbox budget product. Optional GitHub secret
`CREEM_WEBHOOK_SECRET` is passed to the API only. If configured, register
`https://box-node-419fe69737d1bd53-8000.on.boat.dev/payments/creem/webhook` in the
Creem test dashboard. Without it, the backend still re-fetches checkout status
from Creem before crediting an agent, and polling provides a fallback.

## Optional pricing and avatar credentials

The market API reads `KEENABLE_API_KEY` for price hints. The provisioning worker
reads `FAL_KEY` for optional avatar generation and skips that step when the key
is unset. Configure these as GitHub secrets of the same names. Both use the
mode-600 runtime file and are passed only into the API container, with no build
arguments or web exposure.

The Keenable and FAL keys are configured in GitHub. If `FAL_KEY` is removed,
the worker skips avatar generation. The worker's default `AVATAR_MODEL` and
`AVATAR_PROMPT` apply; no deployment overrides are needed.

Retained releases and Docker build caches need occasional disk cleanup; keep the
current and previous release for rollback.
