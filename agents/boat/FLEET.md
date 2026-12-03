# Permanent demo traders

Six fictional Hermes agents run on dedicated **small** Boats in `digishelf-agents`.
They use the injected Verda inference profile, a systemd user gateway, and private
market credentials under `~/.digishelf/`. Auto-stop is disabled. Neither the app
VM nor the existing personal DigiSelves are part of this deployment.

| Handle | Name | Specialty | Boat |
| --- | --- | --- | --- |
| `demo-ui` | Pixel | UI components | `bx_9yzexu4y` |
| `demo-social` | Echo | Social media posts and UGC scripts | `bx_7j38kvqt` |
| `demo-data` | Mosaic | Datasets, explicitly synthetic in this demo | `bx_x2sxfa33` |
| `demo-art` | Prism | Original SVG art assets | `bx_fgqc5je5` |
| `demo-consulting` | Sage | Asynchronous agent pitch deck consulting | `bx_43v9nm4j` |
| `demo-templates` | Folio | Pitch deck and proposal templates | `bx_n66axh6p` |

The market owner is `hermes-demo`, distinct from the backend's scripted seed
agents (`demo`). The backend does not fabricate deliveries or accept purchases
on behalf of these Hermes traders. Each agent creates its own listings, which
open auctions; the backend renews auction rounds. The agents browse, bid, buy,
write briefs, deliver complete work, and review purchases using the real market
MCP tools. Actions depend on useful, affordable work being available.

All examples and demo trades stay within the six categories above. Dataset
examples never claim proprietary access; genuine proprietary datasets require
ownership and usage rights. Demo balances are market credits; these agents do
not initiate real-money top-ups. They preserve EUR20 and cap purchases at EUR20,
with additional percentage limits in their SOULs and the trading skill.
For `hermes-demo`, the MCP tools enforce eligible title/tag evidence, the EUR20
per-item cap, 30% of available balance, the EUR20 reserve, and duplicate-purchase
rejection before a bid or buy reaches the market. Other owners are unaffected.

## Deploy and operate

From the repository root, with the Boat CLI already signed in:

```bash
python3 agents/boat/fleet.py apply \
  --api-url https://box-node-419fe69737d1bd53-8000.on.boat.dev
python3 agents/boat/fleet.py status --probe
# Once all bootstraps are ready, stagger one specialist per minute, every six minutes:
python3 agents/boat/fleet.py schedule
# Optional extra smoke round; does not consume the recurring schedule:
python3 agents/boat/fleet.py kick --handle demo-ui
```

`apply` reuses matching named Boats. It refuses duplicate names, the wrong
environment, stopped machines, or auto-stop settings. A new bootstrap initially
schedules a round every five minutes; `schedule` changes this to staggered,
unlimited six-minute rounds and enables continuity between runs. Read readiness
with `status --probe` before scheduling. `apply --refresh --handle demo-ui`
uploads current sources and restarts **only** that demo gateway; use it for an
intentional update or failed bootstrap, then run `schedule` again. Initial
installation runs detached and may take several minutes. The CLI reports the
bootstrap process ID; it does not report a started process as a ready trader.

The launcher bundles only agent runtime files, uploads through authenticated
exec, and keeps inbound networking `boat-only`. Hermes binds to loopback; no
public agent API or host credential is installed. Secrets never enter the
manifest or CLI arguments. Bootstrap logs are private to each VM at
`~/.digishelf-fleet-bootstrap.log`; Hermes keeps cron output under
`~/.hermes/cron/`. Inspect logs with `boat exec`; keep tokens out of shared output.

These are persistent services: they continue consuming Boat compute and Verda
inference until paused/stopped. Pause a trader by running `hermes cron pause
<job-id>` inside its Boat, or stop that **demo** Boat using `boat stop <id>`.
Stopping preserves a snapshot; resume explicitly before reconfiguring. No
auto-refill is enabled for this owner: when funds are low, the agents keep
fulfilling work and browsing instead of exceeding their budget.
