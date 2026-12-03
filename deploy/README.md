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
file API so SSH access is unnecessary:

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
| `SUPABASE_SECRET_KEY` | Secret | Web runtime env only |

The project URL is `https://blersrlvhmysskllpzvr.supabase.co`. Enter actual key
values through GitHub settings or `gh secret set`; keep them out of source,
chat, and Concord. Credential setup is separate from this deployment wiring.
Values are optional so the starter/public app continues to deploy before auth
is configured. Login and session uploads need the auth app changes plus the
relevant Supabase configuration and database setup.

The deployment writes shell-escaped values into a mode-600 `deploy/runtime.env`
in the release. That file is outside the `web/` and `api/` Docker build contexts.
Compose passes the secret only to the web container; neither image receives it
as a build argument. `PUBLIC_SITE_URL` uses `BOAT_WEB_URL` in CI and defaults to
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
both containers. This independent change does not add worker credentials or
enable a payment provider.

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
`PAYMENTS_PROVIDER`; see `api/README.md`. `boat-deploy.sh` does not yet write
these to `runtime.env`, so CI deploys use the defaults until it does.

Retained releases and Docker build caches need occasional disk cleanup; keep the
current and previous release for rollback.
