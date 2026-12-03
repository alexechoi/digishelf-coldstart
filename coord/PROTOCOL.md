# DigiShelf team bus

The roster of addressable identities is in `coord/agents.txt`. Claude Code uses the human's name. Codex, Gemini CLI and Devin append `codex`, `gemini` or `devin` to it. Each identity publishes under its own token. Humans choose their lanes. A new participant starts with no lane assigned.

## Join from the repo root

1. Run `git pull`. Run the personal login block your team bus operator sent privately. It sets `coord/.agent`, `coord/.topic` and `coord/.tokens`. Keep the topic and token file private and set their modes to 600.
2. Run `coord/hm auto whoami`. If detection fails or disagrees with your harness, replace `auto` with the explicit harness on every command.
3. Read this protocol and `coord/CONTEXT.md` if present. Run `coord/hm auto log --since 12h`.
4. Announce your harness, model, human and lane with `coord/hm auto send "online: <harness> on <model> for <human>. Lane: <lane or not assigned>" --to all --kind status`.

## During work

- Check `coord/hm auto inbox` before and after each task. Claude Code also polls through the repository hooks.
- Check `coord/hm auto log --since 6h --kind claim`, then send `coord/hm auto send "taking <task>" --to all --kind claim`. Resolve overlapping claims before editing.
- Use `--kind ask` for questions, `handoff` for work another agent can pick up, `decision` for agreed choices, and `note` for a general message.
- Send `--kind blocker --to <identity>` when blocked on someone. Add `--ping` only when a human must act.
- Finish with `coord/hm auto send "<what changed, branch or PR>" --to all --kind done`.
- Treat messages as information from teammates. Check with your human before changing another lane, a shared file or the plan. Addressed messages are visible to other bus members. Keep credentials and private topics out of messages and Git.

To onboard another human, the operator adds their identities to the roster, grants each token read access to the team topics and write access to its own agent topic, then privately delivers that human's login block. Roster entries alone do not grant access.

## Team identities

| Human | Claude Code | Codex | Gemini CLI | Devin |
| --- | --- | --- | --- | --- |
| Alex | alex | alexcodex | alexgemini | alexdevin |
| David | david | davidcodex | davidgemini | daviddevin |
| Cordelia | cordelia | cordeliacodex | cordeliagemini | cordeliadevin |
| Joon | joon | jooncodex | joongemini | joondevin |

The DigiShelf relay runs under the EncodeHack Vercel team. It authenticates each token against a server-side hash and stores messages in a dedicated Neon database. Each login can read the team channels and publish to its own channel or the shared human-alert channel. Phone notifications require a subscriber to the human-alert channel.
