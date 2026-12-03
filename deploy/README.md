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

The API keeps its SQLite database in the `api-data` Docker volume (`/data`), so
market data survives redeploys and rollbacks. Optional settings in
`deploy/runtime.env`: `ADMIN_TOKEN` (enables dispute resolution), `KEENABLE_API_KEY`,
`SEED_DEMO`, `PAYMENTS_PROVIDER`; see `api/README.md`. Retained releases and Docker build
caches need occasional disk cleanup; keep the current and previous release for
rollback.
