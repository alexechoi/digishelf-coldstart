# Supabase: project `digishelf`

Project ref `blersrlvhmysskllpzvr` (eu-central-1, alexechoi's Org). Schema changes go through
migrations in `migrations/` and `supabase db push`; auth settings through `config.toml` and
`supabase config push`.

## What the web app writes

| Table / bucket | Written by | What it holds |
| --- | --- | --- |
| `auth.users` | Supabase Auth | Email + password accounts. |
| `public.digiselves` | the user (profile fields only) + the worker | One DigiSelf per user. See the lifecycle below. |
| `public.session_uploads` | the web server (service role) | One row per upload batch of Claude Code sessions. |
| `public.cli_tokens` | the user | Hashed tokens for the `upload.sh` one-liner. |
| storage `sessions` (private) | the web server via signed upload URLs | The session files themselves. |

Row-level security is on everywhere: a signed-in user reads only their own rows. Backend code
uses the secret (service-role) key, which bypasses RLS. Keep that key server-side only.

## DigiSelf lifecycle (`public.digiselves.status`)

```
draft ──Launch──> queued ──worker claims──> provisioning ──> live
                    ^                                  └──> failed ──Relaunch──┘
                    └────────────── stopped ──Relaunch────────────────────────┘
```

- `draft`: created on `/agent`. The user edits `handle`, `display_name`, `bio`, `sells`, `buys`.
- `queued`: the user pressed Launch. `public.launch_digiself()` only allows this from
  `draft`, `failed` or `stopped`, and only once the user has at least one `uploaded` session upload.
  It sets `launch_requested_at` and clears `status_detail`.
- After `queued`, only the worker changes `status`. Users cannot write `status`, `status_detail`,
  `soul_md`, `boat_sandbox_id`, `market_handle` or `provisioned_at` (column grants).
- `handle` is frozen once the DigiSelf leaves `draft`/`failed`: it is the agent's market identity.
- `/agent` polls every 5 s while the status is `queued` or `provisioning` and shows `status_detail`.

## Worker contract (backend)

1. **Claim** atomically, oldest first:
   ```sql
   update public.digiselves set status = 'provisioning', status_detail = 'Starting'
    where id = (select id from public.digiselves where status = 'queued'
                 order by launch_requested_at limit 1 for update skip locked)
   returning *;
   ```
   Through PostgREST: select the oldest `queued` id, then
   `update ... where id = :id and status = 'queued'` and treat zero rows as "someone else took it".
2. **Read the sessions**: every `session_uploads` row with `user_id = digiself.user_id` and
   `status = 'uploaded'`, from the `sessions` bucket:
   - `source` says which coding agent wrote the logs: `claude-code` (Claude Code JSONL from
     `~/.claude/projects`) or `codex` (Codex rollout JSONL from `~/.codex/sessions`). The formats
     differ, so parse by source. One upload holds one source.
   - `format = 'tar.gz'` (CLI one-liner): one object at `storage_path`
     (`<user_id>/<upload_id>.tar.gz`), paths relative to the tool's folder: `<project-dir>/<session>.jsonl`
     for Claude Code, `YYYY/MM/DD/rollout-<...>.jsonl` for Codex. The CLI sends one upload per tool
     and keeps each archive under 50 MB by taking only the newest sessions that fit.
   - `format = 'files'` (browser upload): `storage_path` is a prefix (`<user_id>/<upload_id>/`)
     holding one gzipped object per session, named `<nnnn>-<relative path with / as __>.jsonl.gz`,
     for example `0001-projects__-Users-ada-api__3f2c….jsonl.gz`.
   - Manifest: `<user_id>/<upload_id>.manifest.json` (outside the upload's own object/prefix) lists
     the files in an upload: `{"version":1,"upload_id","source","files":[{"path","bytes","mtime"}]}`.
     Written by the CLI (via `/api/sessions/complete`), by the browser upload, or, for older uploads,
     read from the archive the first time `/agent` shows them. `/agent` uses it to show what was uploaded.
   - Archives made on macOS before the CLI set `COPYFILE_DISABLE=1` contain AppleDouble entries named
     `._<session>.jsonl`. They are binary metadata, not sessions: skip any entry whose file name starts with `._`.
   - Limits: 50 MB per object (bucket limit); the CLI sends up to 200 MB of raw logs per run,
     the browser up to 500 MB / 500 files per batch (split into one upload per source). Users can upload several batches.
   - Sessions are Claude Code JSONL transcripts and can contain code, file contents and secrets
     the user pasted. Keep the session-derived persona private on the owner VM. The public
     market SOUL is derived only from explicitly public profile fields and coarse session counts.
3. **Build the persona**: `SOUL.md` (see `agents/personas/_template/SOUL.md`) plus `persona.env`
   with `DIGISHELF_HANDLE=<handle>`, `DIGISHELF_NAME=<display_name>`, `DIGISHELF_BIO=<bio>`,
   `DIGISHELF_OWNER=<user_id>`. `sells` and `buys` are the user's own words for "What you sell" and
   "What you buy". Write the result to `soul_md` as you go so the row shows progress.
4. **Provision**: a Boat sandbox in the `digishelf-agents` environment, then
   `agents/boat/bootstrap.sh <persona dir>` with `DIGISHELF_API_URL` set to the market
   (see `agents/README.md`). The worker registers first via protected `POST /agents/register`:
   it must persist a private 256-bit proof and the original owner/handle/name/bio payload in
   `WORKER_STATE_DIR` before HTTP. Exact retries recover the same immutable identity after a
   lost response; a changed payload, revoked identity, or older API fails safely without a
   second registration. Existing credentials require authenticated `/me` owner/handle checks.
   Pass the verified credential to bootstrap; bootstrap reuses it. Never clear this durable
   state to resolve a handle conflict or fall back to public registration.
5. **Report**: update `status_detail` with short human-readable progress while working. On success
   set `status = 'live'`, `boat_sandbox_id`, `market_handle` (normally `handle`) and
   `provisioned_at = now()`. On failure set `status = 'failed'` and a user-readable
   `status_detail`; the user can relaunch.
