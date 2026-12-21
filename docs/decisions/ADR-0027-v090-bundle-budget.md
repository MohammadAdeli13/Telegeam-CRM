# ADR-0027 — v0.9.0 PR-2 total-JS ceiling: 474,000 → 482,132 B

- **Status:** accepted (2026-12-21)
- **Wave:** v0.9.0 PR-2 — variants, variant-scoped digital delivery, and RBAC
- **Deciders:** repository owner; qasec review
- **Related:** ADR-0025 (v0.8.0 RBAC raise), ADR-0026 (v0.8.2 focused fix-pack raise), DESIGN_SPEC §7

## Context

The final production build after the frontend changes measures **481,302 B total JS gzip -9** across
**83 emitted JS files**. The unchanged limits and measured companion artifacts are:

- `ENTRY_MAX = 130,000 B` — measured **129,357 B**, leaving **643 B**.
- `CSS_MAX = 13,000 B` — measured **11,160 B**, leaving **1,840 B**.
- The prior total-JS ceiling is **474,000 B**; the measured total is **7,302 B** over it.

The build emits no circular-chunk warning. The v0.9 variant bulk-builder and digital-delivery sheet
remain separate lazy chunks. No entry or CSS ceiling change is justified.

## Decision

Keep the PR-2 total-JS ceiling at **482,132 B**. Against the final measured total of **481,302 B**, this
leaves **830 B** headroom, within the explicitly requested maximum reserve of **1,500 B**. The ceiling
is an **8,132 B** increase over 474,000 B; Entry and CSS remain frozen at **130,000 B** and
**13,000 B** respectively.

## Alternatives considered

1. **Keep 474,000 B and cut or reshape PR-2 scope.** Rejected for this budget decision: the verified
   production build exceeds that ceiling by 7,302 B. This ADR does not claim optimization is impossible.
2. **Increase the total ceiling by the full 1,500 B reserve.** Rejected as unnecessary: the existing
   482,132 B ceiling already provides 830 B of reserve and passes the final measured bundle.
3. **Raise the entry or CSS ceilings.** Rejected: both measured artifacts remain under their existing
   limits, with 643 B and 1,840 B headroom respectively.

## Consequences

- DESIGN_SPEC §7, `frontend/scripts/check-bundle-budget.mjs`, and
  `frontend/src/test/bundle-budget.test.ts` record the same final measurement and ceiling.
- **Superseding reference:** this ADR-0027 supersedes the owner-locked request's older `measured + ≤1,000 B`
  sentence at `docs/requests/v0.9.0-variants-digital-rbac-expiry.md:172` for PR-2 only; the final
  measurement is **481,302 B**, and the governing ceiling is **482,132 B** (**830 B** headroom).
  The request document remains unchanged.
- This ADR-0027 also explicitly authorizes synchronizing the bundle checker and its pinned unit test
  notwithstanding the protected architecture contract's older checker wording; the protected contract
  remains unchanged. No other contract restriction is waived.
- Future ceiling changes require a final measured build and a separately reviewed, synchronized change
  to the executable gate and its test; do not widen the entry or CSS limits to mask total-JS growth.
