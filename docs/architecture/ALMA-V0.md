# ALMA v0: observe, reason, recommend

ALMA is the LUXIA orchestrator (observe → reason → recommend → plan → approve → act → verify → audit). Version 0 covers only
the first three steps. It never plans, never acts and holds no grant.

## Contract

- **Input:** the posture the viewer already received (`PostureResponse`, `lib/dashboard/posture.ts`). That load is already
  permission-scoped, read-only, under RLS, and audited as `DASHBOARD.POSTURE.READ`.
- **Output:** `AlmaReport` (`lib/alma/recommend.ts`), with `mode: "observe_only"`:
  - `recommendations`: one per flagged attention widget, with priority 1 to 3, an action in plain words, and its evidence
    (widget, count, time of the posture). Order: priority, then count.
  - `blindSpots`: widgets the viewer may see but ALMA could not observe (`unavailable`, `not_implemented`).
- **Never:** a database read, a writer, a new permission, a score, or a word about a restricted widget.

## Guarantees and their tests (`tests/security/alma-v0.test.ts`)

| Guarantee | Enforced by |
|---|---|
| Every attention widget has exactly one rule | `satisfies Record<AttentionId, …>` (a missing rule fails `tsc`) and a test |
| Recommendations only from what the posture flags, each with evidence | test |
| Restricted widgets never appear | test |
| No database, no writer | test: the module imports only the posture contract |

## Not in v0

No user interface yet, no API route, no plan, no action. Showing the report in the dashboard is the next step. Planning
(v1) needs the agent identity work (GOV-002, `AI_AGENT`) and the operator's approval contract (B4). ALMA will then act as a
SERVICE subject with explicit, scoped, time-bound grants, never with owner authority.
