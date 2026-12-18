# ADR-0025 — v0.8.0 RBAC (PR-2) total-JS ceiling: 459,309 → 472,275 B

- **Status:** accepted (2026-12-17)
- **Wave:** v0.8.0 PR-2 — frontend-only RBAC: merchant staff management, invitation acceptance, per-permission gating
- **Branch point:** `main` @ `4be4989`
- **Deciders:** repository owner (the raise was pre-authorised by the wave brief, §3), qasec review
- **Related:** ADR-0023 (v0.7.0 PR-2 raise), ADR-0024 (ui-light-mode Phase 2 raise), ADR-0019 §D3 (CSS +5,000 series), DESIGN_SPEC §7

## Context

PR-2 adds three surfaces that did not exist before this wave and that a merchant can only reach after
authenticating: the staff-management section of the settings page (members, open invitations, create/edit
sheets), the invitation landing page `/invite/:token` reached by a Telegram deep link, and a permission
layer (`usePermissions`, `RequirePermission`) that decides what every merchant page renders.

Two ceilings are non-negotiable in this repository and did not move in this wave:

- `ENTRY_MAX = 130,000 B` — the entry chunk, the one `index.html` loads. It measured `127,944 B` at the
  branch point and `128,997 B` at the end (`+1,053 B`, for the permission hook, the `inv_` branch of
  `parseStartParam`/`EntryRedirect` and the in-shell no-access panel; `1,003 B` of headroom remain).
- `CSS_MAX = 13,000 B` — unmoved at `11,029 B`: the wave introduced no new stylesheet, only tokens that
  already existed.

Everything else the wave costs is lazy by construction, so the honest question is what the *sum* of every
emitted chunk may be.

## Measurement (final tree, `gzip -9`, 79 files)

| | branch point `4be4989` | final tree | delta |
|---|---:|---:|---:|
| Entry JS | 127,944 B | 128,997 B | +1,053 B |
| Total JS | 458,326 B | 471,275 B | +12,949 B |
| CSS | 11,029 B | 11,029 B | 0 B |

Attribution of the `+12,949 B`:

| Chunk | gzip -9 | why it exists |
|---|---:|---|
| `StaffSectionBody-*.js` | 4,695 B | the tenth settings section: counters, member rows, invitation rows, the two sheets, the delete confirm |
| `i18n-v080-staff-*.js` | 3,702 B | the wave's bilingual copy overlay (`staff.*`: 11 code labels + descriptions, 3 presets, sheet copy) — deliberately NOT in the eager `fa.json`/`en.json`, because only the two lazy surfaces read it |
| `InviteAcceptPage-*.js` | 2,330 B | `/invite/:token`: preview facts, accept, the five error states |
| entry chunk | 1,053 B | `usePermissions`/`RequirePermission`, the `^inv_` deep-link branch, the no-access panel |
| remainder (≈1,169 B) | ≈1,169 B | the permission predicates inside chunks that already existed (`MerchantSettingsPage`, `MerchantOrdersPage`, `MerchantProductsPage`, `MerchantCustomersPage`, `MerchantLayout`) |

Four base-locale leaves also joined `fa.json`/`en.json` (`errors.permission_denied`,
`not_a_tenant_member`, `cannot_modify_owner`, `invitation_limit_reached` — all allow-listed in
`PROBLEM_CODE_KEYS`, so they may not live in a lazy bundle) plus two `merchant.noAccess.*` and three
`merchant.settings.staff.*` labels; nine leaves per language, which is what the `b6-copy-parity` pins
now assert.

The first raise was derived from a measurement of `471,187 B` total / `129,003 B` entry. A review-round
surgical fix — the owner-only `ownerLocked` gate in `MerchantSettingsPage` — then moved the total by
`+88 B` and the entry by `−6 B`, so the ceiling was re-derived from the final build by the same rule:
`471,275 B + 1,000 B = 472,275 B`.

## Decision

Raise `TOTAL_JS_MAX` **once**, after the final measurement, to **472,275 B**:

```
cap = min(474,000 B, measured 471,275 B + 1,000 B) = 472,275 B
```

This is the wave brief's §3 allowance verbatim (measured + `≤1,000 B`, absolute wall `474,000 B`), and it
is the same "measurement plus headroom, never a round number" method as ADR-0016/0018/0019/0021/0023/0024.
Headroom on the final tree is **1,000 B**.

`ENTRY_MAX` and `CSS_MAX` are unchanged. A wave that needs entry bytes pays for them by lazifying an
existing surface — not by moving the ceiling.

## Alternatives considered

1. **Fold the copy into the eager bundles to keep the total flat.** Rejected: the nine base leaves are the
   only keys that must be eager; the ~60 keys of `staff.*` are read by exactly two lazy routes, and moving
   them into `fa.json`/`en.json` would spend entry headroom on strings a merchant who never opens the staff
   section never loads.
2. **Merge the three new chunks into one.** Rejected: `/invite/:token` is a deep-link landing page that must
   paint before the merchant shell exists; bundling it with the staff settings body would make every invitee
   download the settings editor.
3. **Keep `TOTAL_JS_MAX` and cut scope.** Rejected: the wave's three surfaces are the request itself; the
   ceiling is a budget, not a feature owner.
4. **Raise to a round 474,000 B.** Rejected: the method is measurement-derived, so an unexplained 1,938 B of
   slack would be exactly the thing these ADRs exist to prevent.

## Consequences

- `frontend/scripts/check-bundle-budget.mjs` (`TOTAL_JS_MAX = 472275`), `src/test/bundle-budget.test.ts`,
  `docs/ui-reference/DESIGN_SPEC.md` §7 and this ADR move together; `AGENTS.md` is owner-locked and still
  quotes the older figure — the script is the authority.
- The next wave that lands over `472,275 B` reclaims before raising, and the entry ceiling never moves.
- If a future PR deletes the invitation surface, ~2.3 kB of total JS and ~3.7 kB of overlay return to the
  budget automatically.
