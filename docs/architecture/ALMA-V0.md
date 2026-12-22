# ALMA v0: observe, reason, recommend

ALMA is the LUXIA orchestrator (observe → reason → recommend → plan → approve → act → verify → audit). Version 0 covers only
the first three steps. It never plans, never acts and holds no grant.

## Its place in the LUXIA suite

ALMA is the one orchestrator of the six LUXIA products: Identity, Trust Graph, Policy Engine, Sovereign Edge, Trust Ledger
and AI Security, reached through the provider Adapters. Its purpose is to give an organization one view of its identity
and trust posture across all of them, and one controlled path from a finding to a fix: ALMA proposes, a human or a policy
approves, the product acts, the Trust Ledger records. ALMA is never all-powerful: it holds no ambient authority over any
product.

Every product joins ALMA the same way: it publishes observations under the viewer's own rights (facts, counts, time, no
score), and ALMA adds one rule per observation. v0 starts with Identity, the only product in Production, through its
posture. Trust Graph, Policy Engine and the others join when they ship, without changing this contract.

| Version | ALMA does | Needs |
|---|---|---|
| v0 (this) | Observe, reason, recommend, with evidence | The posture of Identity |
| v1 | Prepare plans, digested and expiring; a human or a policy approves | GOV-002 agent identity, `AI_AGENT` lifecycle, the B4 approval contract |
| v2 | Act through each product's own writers, verify, record in the Trust Ledger | Scoped, time-bound SERVICE grants per product |

## Contract

- **Input:** the posture the viewer already received (`PostureResponse`, `lib/dashboard/posture.ts`). That load is already
  permission-scoped, read-only, under RLS, and audited as `DASHBOARD.POSTURE.READ`.
- **Output:** `AlmaReport` (`lib/alma/recommend.ts`), with `mode: "observe_only"`:
  - `recommendations`: one per attention widget the viewer sees with a count above zero (rebuilt from the sections with the server's own `attentionCount`, never taken from the attention summary), with priority 1 to 3, an action in plain words, and its evidence
    (widget, count, time of the posture). Order: priority, then count, then widget id.
  - `blindSpots`: widgets the viewer may see but ALMA could not observe (`unavailable`, `not_implemented`).
- **Never:** a database read, a writer, a new permission, a score, or a word about a restricted widget.

## Guarantees and their tests (`tests/security/alma-v0.test.ts`)

| Guarantee | Enforced by |
|---|---|
| Every attention widget has exactly one rule | `satisfies Record<AttentionId, …>` (a missing rule fails `tsc`) and a test |
| Recommendations only from what the posture flags, each with evidence | test |
| Restricted widgets never appear | test |
| No database, no writer | test: the module references only the posture contract and no network, storage or runtime API by name (a regression guard, not a sandbox: review is the boundary; the CSP `connect-src 'self'` only stops calls to other origins, not to LUXIA's own APIs, which the server authorizes per viewer) |

## Not in v0

The dashboard's « À traiter » panel shows the report (`app/dashboard/page.tsx`). No API route, no plan, no action. Planning
(v1) needs the agent identity work (GOV-002, `AI_AGENT`) and the operator's approval contract (B4). ALMA will then act as a
SERVICE subject with explicit, scoped, time-bound grants, never with owner authority.
