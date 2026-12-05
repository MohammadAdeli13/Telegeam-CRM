# Wave 7 — bundle risk analysis (CSS 183 B, JS 2,498 B)

- **Owner:** `architect` · **Basis:** measured on `b1b3d02` (`feat/wave7-merchant-panel-support`, dist built 2026-12-04)
- **Consumers:** `frontend` (Waves A and B), `default` (gates), `qasec` (review)
- **Companion:** `docs/requests/wave7-merchant-panel-support.md` (items + `## Backend design (frozen)`),
  `TASKS.md` §`Wave 7` (phases and gates)

## 0. Measured baseline (not an estimate)

```
node frontend/scripts/check-bundle-budget.mjs        # exit 0 on this branch
  entry JS    113,859 B <=   128,000 B  PASS (14,141 B headroom)  [index-CIekWw1n.js]
  total JS    289,342 B <=   291,840 B  PASS ( 2,498 B headroom)  [32 files]
  CSS           8,521 B <=     8,704 B  PASS (   183 B headroom)  [index-DWz6aUgf.css, 44,502 B raw]
```

`CSS` is a **single** gzipped file (raw→gzip ratio measured at **0.191**), so one careless utility rule costs
roughly **30–60 gzip B**. 183 B of headroom is therefore worth about **3–5 new selectors**, not a whole new layout
family. Every claim below about "the selector exists" was produced by extracting the 417 distinct class selectors
from `dist/assets/index-DWz6aUgf.css` and probing the exact candidates (script output kept out of the repo; the
method is reproducible with a 10-line `re.finditer` over the CSS text).

**Entry chunk:** no Wave 7 item touches it (every page is a lazy route). Expected entry delta **0**; *any* entry
growth means a new import leaked into an eagerly-loaded module — treat as red.

---

## 1. CSS — per item, what a naive implementation reaches for

Verdict legend: **free** = every class in the naive implementation already has a selector; **costs** = at least one
naive class is absent and would add CSS; **alternative** = the cheaper existing class to use instead.

| Item | Selectors a straightforward implementation would introduce | Already emitted? | Verdict | Cheaper existing alternative |
| --- | --- | --- | --- | --- |
| **W7-1g** settings channel rows | `grid grid-cols-1 sm:grid-cols-2 gap-3`, `flex items-center gap-2`, `<Button size="icon">` → `size-11`, `Trash2 size-4`, `text-caption`, `shrink-0`, `min-w-0 flex-1` | all present | **free** | — (build the row from `Field` + `Input` + `Button size="icon"`, exactly like the support-account row) |
| | *naive picks that would cost:* `w-11`, `h-11`, `me-2`, `ps-2`, `rounded-md`, `rounded-lg`, `text-[13px]`, `bg-muted/50`, `space-x-2` | **absent** | **costs** | `size-11` (44×44), `ms-2` / `pe-2`, `rounded-control`, `text-caption`/`text-label`, `bg-muted`, `gap-2` |
| **W7-2** accordion-ise 8 sections | trigger: `flex min-h-11 items-center justify-between gap-2`, `truncate`, `text-caption`, `flex-1 min-w-0`, `ms-auto`; item: `border-b border-border` | all present (the `AccordionTrigger`/`AccordionItem` primitives already own them) | **free** | — (do not restyle the primitives) |
| | *naive picks that would cost:* `text-end` on the trailing summary, `me-auto`, `rounded-lg` on the item, `text-[14px]` | **absent** | **costs** | `text-start` + `ms-auto`; keep `rounded-none`/the existing card radius; `text-caption` |
| **W7-3** address `Textarea rows={3}` | the shared `Textarea` classes: `min-h-24 resize-none rounded-control border-input px-3 py-2 text-base` | all present (this page already imports `Textarea` for `store_bio`) | **free** | — |
| | *naive picks that would cost:* `min-h-16`, `rounded-md`, `text-[15px]` | **absent** | **costs** | `min-h-24` / `rows` attribute, `rounded-control`, `text-base` |
| **W7-4** label inside its own button | `flex-col items-start gap-0.5`, `min-w-0 flex-1 text-start`, `text-caption`, `w-full justify-start` | all present | **free** | — |
| | *naive picks that would cost:* `text-[13px]`, `leading-6`, `items-baseline` | **absent** | **costs** | `text-caption`, `leading-[1.65]` (emitted), `items-center` |
| **W7-5** channel rows, values below the title | `items-center`, `text-start`, `space-y-0.5`, `tabular-nums`, `whitespace-nowrap`, `break-words`, `[unicode-bidi:isolate]`, `shrink-0` | all present | **free** | — |
| | **`break-all`** — the obvious way to stop `truncate` clipping a long value | **absent** | **costs** | remove `truncate` and keep the value in a `min-w-0` flex child with `break-words` + `[unicode-bidi:isolate]`. A machine value (handle, e-mail, URL) is short by contract (≤ 300 raw, ≤ 32 gzip-relevant chars in practice); `break-words` wraps it without adding a rule |
| | *also absent:* `overflow-visible`, `select-all`, `align-middle` | **absent** | **costs** | `overflow-hidden` on the card, `select-none` is not needed (inputs are separate) |
| **W7-6** logo `size-9` → `size-16` | `size-16 shrink-0 grid place-items-center overflow-hidden rounded-control object-cover`, `size-5`/`size-6` placeholder icon, `min-w-0 break-words` title block | all present (`size-16` **is** emitted) | **free** | — |
| | *naive picks that would cost:* **`size-20`**, `size-24`, `sm:size-16` (no `sm:` variant of `size-16` exists) | **absent** | **costs** | `size-16` fixed, no breakpoint — exactly as the request freezes |
| **W7-7** orders card → 3 full-width rows | `w-full`, `flex flex-wrap items-center justify-between gap-2/3`, `min-h-14`, `whitespace-nowrap`, `shrink-0`, `tabular-nums`, `text-base font-bold`, `border-t pt-3`, `truncate` (name only) | all present | **free** | — |
| | *naive picks that would cost:* `basis-1/2`, `text-end`, `min-h-16`, `border-s-2`/`border-e-2` | **absent** | **costs** | `w-full` stacked rows (no `basis-*`), `text-start`, `min-h-14`, plain `border-t` |
| **W7-9** bank-box label/value alignment | `text-start`, `space-y-0.5`, `tabular-nums`, `grid-cols-2 col-span-2 gap-2`, `whitespace-nowrap` | all present | **free** | — (it is a *removal* of `dir="ltr"` from the `<dd>` and a move to `<bdi dir="ltr">`) |
| **W7-10** delete two header buttons | nothing added | — | **free** (net negative) | — |
| **W7-11** dashboard receipt modal | `ModalDialog` owns `z-50`, `max-h-[90dvh]`, `sm:max-w-lg`, `sm:items-center`, `rounded-t-card`, `sm:rounded-card`, `safe-bottom`, `bg-black/55`, `backdrop-blur-xs`; panel reuses `max-h-64 object-contain`, `grid-cols-2`, `border-t pt-3`, `size="icon"`, `text-destructive-soft-foreground` | all present | **free** | — |
| | *naive picks that would cost:* `max-h-96`, `text-2xl`, `shadow-sm`, `rounded-lg` | **absent** | **costs** | `max-h-64`, `text-page-title`/`text-section-title`, `shadow-xl` (already in `ModalDialog`), `rounded-card` |

**Conclusion (CSS): no Wave 7 item needs a new selector if the existing primitives are reused.** The five items that
*could* add CSS if implemented naively are **W7-1g, W7-2, W7-3, W7-5 and W7-7** (plus `size-20` in W7-6); each has a
free alternative listed above. Two rules for the specialists:

1. Never type a size/spacing/radius/opacity value that does not appear in the "free" column.
2. `break-all` is the single most likely accidental addition (W7-5) — use `break-words`.

### 1.1 Verified-absent selectors (deny list)

Measured against `index-DWz6aUgf.css`; using any of these **adds CSS**:

```
size-20  size-24  size-7   max-h-96  w-11   min-h-16  basis-1/2   overflow-visible
text-end  break-all  items-baseline  align-baseline  self-end  justify-self-end  content-start
rounded-lg  rounded-md  rounded-sm  shadow-sm  tracking-tight  leading-6  border-s-2  border-e-2
me-2  me-auto  ps-2  space-x-2  flex-nowrap  capitalize  select-all  align-middle
text-[13px]  text-[14px]  text-[15px]  text-2xl  font-black  bg-muted/50  break-inside-avoid
```

Emitted and therefore free (non-exhaustive, verified): `size-16 size-11 size-12 size-10 size-9 size-8 size-6
size-5 size-4 size-3.5 min-h-11 min-h-12 min-h-14 min-h-24 min-w-0 min-w-11 flex-1 shrink-0 gap-0.5 gap-1
gap-1.5 gap-2 gap-3 gap-4 space-y-* w-full max-w-full max-h-64 max-h-[90dvh] max-h-[70dvh] text-start
text-xs text-sm text-base text-lg text-caption text-body text-label text-page-title text-section-title
text-card-title font-normal font-medium font-semibold font-bold tabular-nums whitespace-nowrap
whitespace-pre-line break-words truncate line-clamp-1 line-clamp-2 rounded-control rounded-card
rounded-t-card rounded-badge rounded-full border-s border-e border-t border-b border-dashed object-cover
object-contain aspect-square overflow-hidden overflow-y-auto overscroll-contain touch-pan-y
justify-start justify-between justify-center justify-end items-start items-center place-items-center
ms-auto ms-2 pe-2 px-2 px-3 py-1 py-1.5 py-2 py-2.5 py-3 pt-1 pt-2 pt-3 pb-1 pb-2 pb-3 p-3
mt-0.5 mt-1 mt-2 mb-1 mb-1.5 divide-y divide-border isolate relative absolute inset-0 sticky fixed
z-50 safe-bottom sr-only pointer-events-none hover:opacity-85 active:scale-[0.98]
sm:grid-cols-2 sm:flex-row sm:max-w-lg sm:items-center sm:rounded-card sm:hidden grid-cols-1 grid-cols-2
grid-cols-3 grid-cols-5 col-span-2 flex-col flex-wrap no-scrollbar`
(`sm:*` variants exist only where the codebase already uses them — a new `sm:` prefix on a class that is only used
unprefixed still emits a rule.)

---

## 2. JS — per-item delta estimate

### 2.1 Measurement basis (so the numbers can be challenged)

Per-page chunks are lazily loaded and their size tracks their source almost linearly. Measured (raw minified /
gzip-9, and the gzip bytes per source line):

| Chunk | source lines | minified | gzip-9 | gzip B / line |
| --- | --- | --- | --- | --- |
| `MerchantOrdersPage` | 1,199 | 23,645 | 6,231 | **5.20** |
| `MerchantDashboardPage` | 531 | 10,911 | 2,965 | **5.58** |
| `MerchantSettingsPage` | 1,735 | 49,770 | 11,492 | **6.62** |
| `StorefrontAboutPage` | 394 | 7,926 | 1,982 | **5.03** |

So **one deleted source line ≈ 5–6.6 gzip B**. Estimates below are `Δlines × that basis`, rounded to 5 B, and are
±50 % individually — they are for *planning and attribution*, never for the gate. The gate is
`check-bundle-budget.mjs`; attribution per wave is `ls -l dist/assets/*.js` + a per-file gzip (python `zlib`,
0.2–0.8 % below GNU gzip — fine for relative deltas).

Shared chunks that Wave 7 touches **already exist**, so importing them costs 0 total JS:
`dialog-Bb-6rHWO.js` (1,400 B), `lightbox-image-BCBtkE6G.js` (4,289 B), `payment-badge-DAqWv2A-.js` (661 B),
`textarea-BbPs75Ni.js` (2,644 B), `format`, `status-badge`, `overlay-behaviour`, `merchant-state`.

### 2.2 Per item

| Item | What moves | Δ source lines | Δ gzip (est.) |
| --- | --- | --- | --- |
| **W7-1g** settings multi-value | 5 hard-coded `Field`+`Input`+handler blocks (≈125 lines) → one `ContactValueGroup` (≈50) + 5 call sites (≈20) + looped load/save (≈−5) | **−60** | **−395** |
| **W7-1g′** generic dynamic-row builder | today's two hand-written row groups — `supportAccounts` (`MerchantSettingsPage.tsx:1282-1375`, 94 lines) and `customRows` (`:1594-1647`, 54 lines) — collapse into the builder W7-1g already needs | **−70** | **−460** |
| **W7-2** accordion-ise 8 sections | 8 × `AccordionItem`/`AccordionTrigger`/`AccordionContent` + icon + live summary (≈70) + controlled `openSections` + error-opens effect + summary selectors (≈20) | **+90** | **+560** |
| **W7-3** textarea | `Input` → `Textarea`: import already present, one component swap, `rows={3}` attribute | **0** | **0** |
| **W7-4** label inside button | the `<p>` moves inside the `<Button asChild>` block; the `<li>` wrapper keeps both | **−2** | **−10** |
| **W7-5** channel rows from one array | 5 copy-pasted `<li>` blocks (phone/email/channel/Instagram/website, ≈100 lines) → one descriptor array (≈30) + one map (≈28) | **−42** | **−210** |
| **W7-5b** render every value of a multi-value channel | one extra `.map` per channel over `values[]` | **+10** | **+50** |
| **W7-6** `size-16` logo | two class-list edits | **0** | **0** |
| **W7-7** orders card 3 rows | block at `MerchantOrdersPage.tsx:461-523` (63 lines) → restructured (≈74) | **+11** | **+60** |
| **W7-8** shorter placeholder | two locale strings (−20 chars) | **0** | **0** |
| **W7-9** bank-box alignment | part of the panel move (no separate code) | **0** | **0** |
| **W7-10** delete two buttons | 2 × `Button asChild` + `Link` + chevron | **−10** | **−55** |
| **W7-A0/11** shared receipt panel + dashboard modal | orders page loses the bank banner (40) + receipt block (90) + lightbox wiring (6) + decision state/mutation (30) = **−166**; the new panel module carries the same code + prop plumbing + the invalidation list ≈ **+200**; dashboard gains the modal host + receipt-row button and loses the two `viewAllOrders` buttons ≈ **+35**; `dialog` and `lightbox-image` are reused chunks ⇒ **0** | net **+69** | **+385** |
| | **TOTAL with every lever** | **−14** | **−30** |
| | **TOTAL without the two settings levers** (`W7-1g` still written as 5 copies, no builder — i.e. the naive path) | **+116** | **+465** |

**Sum: −30 gzip B (≤ +0) — but only with the levers below.** Margin is deliberately razor-thin so nobody reads the
pledge as "there is room"; the real safety net is the 2,498 B headroom, which the no-lever path (+465 B) also fits.

### 2.3 Consolidation levers (ranked by payoff)

| # | Lever | Where | Saves | Requires |
| --- | --- | --- | --- | --- |
| L1 | **One generic dynamic-row builder** serving all seven row groups: support accounts (label + handle), custom fields (key + value), the five contact channels (single value) | `MerchantSettingsPage.tsx` (P3) | **−460 B** | a row descriptor `{ id, fields: [{ key, label, value, max, dir, validate }] }` + one `DynamicRowGroup`; the builder replaces 142 hand-written lines |
| L2 | **Five contact groups from one component** (W7-1g) | P3 | **−395 B** | a `ChannelGroup` config array (`{ key, scalarKey, labelKeys, normalise, pattern }`) instead of 5 copies; doing this *and* L1 means only one component is written |
| L3 | **One descriptor array for the About contact card** (5 `<li>` blocks → 1 map) | `StorefrontAboutPage.tsx` (P3) | **−210 B** | `{ icon, titleKey, values: string[], href(value): string, external: boolean }` |
| L4 | **Extract `<ReceiptReviewPanel>` instead of duplicating it in the dashboard** | P2 | bounds the worst case; the duplicate path would add ≈ +950 B more | a presentational component + the existing mutation; the dashboard must **not** copy the banner JSX |
| L5 | **Delete the two `viewAllOrders` buttons** | P2 | **−55 B** | nothing |
| L6 *(reserve)* | Drop the leading icon from the 8 accordion triggers | P3 | ≈ **−260 B** | only if the measured delta is positive; it is a visual downgrade, so ask `architect` first |

**Stop rule:** after P3, if the measured total delta is **> +2,000 B**, or CSS > 8,704 B, stop and report to
`architect` with the per-chunk table before any further polish. If the measured total is **> +0 B**, apply L6 (in
that order: ask, then L6) rather than shrinking a contract requirement.

### 2.4 Things that would blow the JS budget (do not do)

- Importing a **new icon** that is not already in `src/` (each `lucide-react` icon is ~200–400 B gzip once, plus
  the import statement). Wave 7 needs **no** new icon: `Plus`, `Trash2`, `MessageCircle`, `Phone`, `Mail`, `Send`,
  `Instagram`, `Globe`, `Store`, `AlertTriangle`, `CreditCard`, `ZoomIn`, `CheckCircle2`, `XCircle`, `X`,
  `ChevronDown` are all in the graph today. Verify with `grep -r "from 'lucide-react'" src`.
- A second copy of the receipt/bank JSX (L4 is mandatory, not optional).
- New locale files or a new i18n namespace (strings go into the existing `fa.json`/`en.json`).
- Any component imported by an **eager** module (entry chunk, `MerchantLayout`, `i18n-ui`).
- `useQueries` / a new react-query helper: `query-forms-y7qafGXh.js` (137,528 B raw / 39,012 B gzip) and
  `react-vendor` (98,205 / 33,065) are the two chunks that must not grow; a new hook import can pull the whole
  forms bundle into a page chunk.

---

## 4. Outcome (2026-12-05) — ceiling raised, L6 not applied

- **Measured spend (shipped tree, `index-Dm3EhQeL.js` / `index-DWz6aUgf.css`):** `main` 289,342 → **291,165 B**
  (+1,823 B, 33 chunks), entry 113,859 → **112,925 B** (−934 B), CSS 8,521 → **8,521 B (±0)**. The stop rule
  (`> +2,000 B`) was not tripped, and CSS finished on its baseline value — no new selector survived, as §1
  predicted. (Mid-wave snapshot before the final text fixes: 291,072 / 112,903 / 8,530; the +9 B CSS was the
  self-inflicted `.size-20` rule, since removed — see STATUS.md W7-G2.)
- **L6 is NOT applied.** The owner decided the eight accordion triggers keep their leading icons (a visual
  downgrade for ≈260 B is not worth it). §2.3 L6 stays a reserve that requires an explicit decision.
- **Ceiling:** `TOTAL_JS_MAX` was raised **291,840 → 307,200 B** (300 kB) by explicit owner decision on the
  same day, because the lazy-chunk sum was at 768 B while entry had ~15 kB free. `ENTRY_MAX` (128,000 B) and
  `CSS_MAX` (8,704 B) are untouched. See `docs/decisions/ADR-0006-total-js-ceiling-300kib.md`.
  Headroom on the shipped tree: total **16,035 B**, entry **15,075 B**, CSS **183 B** — CSS is again the binding
  constraint, so §1.1's deny list governs Wave 8 before JS does.
