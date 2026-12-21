import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtCss } from './helpers/built-css';

/**
 * DESIGN_SPEC §7 — the bundle ceilings as a reviewable diff.
 *
 * The script is dependency-free Node ESM, so this test reads its source instead of
 * importing it (importing would execute the CLI). The point is not to re-implement
 * the gate: it is to make a ceiling change show up as a *test* diff. Chunk 5 must
 * flip `CSS_MAX` from 9,728 B (migration) to 8,704 B (post-cleanup) in the same
 * change that deletes the legacy CSS — a silent raise/revert is what this forbids.
 */

const SCRIPT_PATH = path.resolve(__dirname, '..', '..', 'scripts', 'check-bundle-budget.mjs');
const SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');

function constant(name: string): number {
  const match = new RegExp(`export const ${name}\\s*=\\s*([0-9_]+)\\s*;`).exec(SOURCE);
  if (!match?.[1]) throw new Error(`check-bundle-budget.mjs declares no \`export const ${name}\``);
  return Number(match[1].replaceAll('_', ''));
}

/** DESIGN_SPEC §7 quotes kB; the gate counts bytes, so the constants must be exact. */
const KIB = 1024;

describe('DESIGN_SPEC §7 bundle budget constants', () => {
  it('pins the entry ceiling to 130,000 B (measured + reserve)', () => {
    // v0.3.0-b4 (2026-12-09) raised the entry cap 128,000 → 130,000 B for the coupon
    // module: the measured entry on the final tree is 127,623 B and the cap is that
    // measurement rounded up plus the ADR-0011 entry reserve. Entry had not moved
    // since Chunk 5; this raise is its own reviewed diff.
    expect(constant('ENTRY_MAX')).toBe(130000);
  });

  it('pins the total-JS ceiling to 482,132 B (481,302 B measured + 830 B)', () => {
    // Wave 7 raised 285 kB → 300 kB (291,840 → 307,200 B) with the owner's explicit
    // approval, because the lazy-chunk sum was exhausted (768 B) while entry had
    // 15 kB free. v0.3.0-a1 raised 300 kB → 312.5 kB (307,200 → 320,000 B) for the four
    // catalog surfaces, which had 2,631 B of room at the tip (ADR-0007).
    // v0.3.0-b2 (2026-12-08) raised 320,000 → 329,000 B: the final tree measured
    // 325,883 B gzip -9 total JS, so the cap is that measurement plus a 3,117 B
    // reserve — the ADR-0009 §2.10 method, expressed in bytes rather than a round kB.
    // v0.3.0-b4 (2026-12-09) raised 329,000 → 346,000 B for the coupon system: the
    // final tree measures 342,920 B gzip -9 (+15.8 kB over the b3 tree), so the cap
    // is the measurement rounded up plus a 3,080 B reserve (ADR-0011 §budget).
    // v0.3.0-b6 (2026-12-10) raised 346,000 → 349,000 B: the final tree measures
    // 346,956 B gzip -9 total JS (entry 128,508 B, CSS 9,305 B), so the cap is that
    // measurement plus a 2,044 B reserve (ADR-0012). The b4 reserve was 638 B, so the
    // Full Screen safe-area layer plus the wave-2 audit and quick wins could not fit.
    // v0.3.0-c (2026-12-10) raised 352,000 → 372,000 B for five surfaces (order filters, bulk
    // actions, invoice/label print, coupon UI, shared), each with its own byte cap; branch point
    // measured 350,159 B, allocation 15,100 B, reserve 6,741 B (ADR-0014).
    // v0.3.5-a (2026-12-11) raised 372,000 → 378,000 B: the wave's tree measured 375,734 B (3,734 B
    // over the old cap) for the public web catalog, the searchable combobox, the 3,354 B lazy Iran
    // locations dataset and the print-document ladder; the cap is that measurement rounded up plus a
    // 2,000 B review reserve, and the final 375,867 B tree keeps 2,133 B (ADR-0016). Entry did not
    // move — the wave's 268 B entry overshoot was the eight print-document error leaves, moved into
    // the lazy `locales/v035a.*.json` bundle instead (entry 129,839 B under the unchanged 130,000 B).
    // v0.3.0-b7 (2026-12-10) raised 349,000 → 352,000 B: the final tree measures
    // 350,159 B gzip -9 total JS (entry 129,297 B, CSS 9,510 B), so the cap is that
    // measurement plus a 1,841 B reserve (ADR-0013). Entry and CSS ceilings do not move.
    // Every raise is its own reviewed diff: ADR-0006 / ADR-0007 / ADR-0011 / ADR-0012 /
    // ADR-0013 / ADR-0014 / ADR-0016 +
    // docs/requests/{wave7-merchant-panel-support,v0.3.0-a1-structured-catalog,
    // v0.3.0-b2-refinements,v0.3.0-b6-fullscreen-and-audit-wave2}.md.
    // v0.6.0 (2026-12-14, ADR-0019 §D3) raised 404,000 → 437,861 B once, after the final
    // measurement: 435,813 B on 70 files + a 2,048 B reserve (campaign page 22,074 B, wishlist
    // surface, digital-delivery panels, copy chunks). CSS moved with it: 10,496 → 12,421 B
    // (10,373 B measured + a 2,048 B reserve). Entry did NOT move: 127,956 B under 130,000 B.
    // v0.4.0 QA sweep (2026-12-14, ADR-0021) raised 438,000 → 449,000 B once, after the final
    // measurement: five merged frontend lanes left 447,391 B on 74 files, consolidation measures
    // 448,153 B (≈5,016 B of it the four lazy bilingual copy bundles), so the cap is that
    // measurement + 847 B (owner rule: ≤1,000 B headroom). Pruning 14 dead/shadowed leaves
    // reclaimed 494 raw B and ≈0 B under gzip; merging the four copy loaders into one measured
    // −577 B total but +2–3 kB per route, so it was rejected. Entry and CSS did NOT move.
    // v0.7.0 PR-2 (2026-12-16, ADR-0023) raised 449,000 → 458,000 B once, after the final
    // measurement: the frontend-only product-variant wave measures 457,309 B on 76 files against
    // a 447,821 B / 73-file baseline at `03fe13f` — the new lazy variant panel (4,248 B), its
    // lazy bilingual copy bundle (2,683 B), the extracted `(productId, variantId)` cart-store
    // chunk (1,149 B) and the route-chunk wiring. Cap = measurement + 691 B (rule: ≤1,000 B).
    // Entry and CSS did NOT move (127,550 B / 10,933 B measured).
    // ui-light-mode Phase 2 (2026-12-17, ADR-0024) raised 458,000 → 459,309 B once, after the
    // final measurement: Phase 1's light-mode engine branch measured 458,354 B (354 B over) and
    // this sweep lands 458,309 B on 76 files. Cap = `Math.min(460_000, measured + 1_000)` by the
    // contract's §7 allowance, so the hard 460,000 B wall still holds. Entry (127,957 B under
    // 130,000 B) and CSS (10,949 B under 13,000 B) did NOT move.
    // v0.8.0 PR-2 (RBAC, ADR-0025) raised 459,309 → 472,275 B once, after the final
    // measurement: the branch measures 458,326 B at `4be4989` and the final tree 471,275 B
    // on 79 files. Cap = `Math.min(474_000, measured + 1_000)`, so the hard 474,000 B wall
    // holds. All of it is lazy (`StaffSectionBody` 4,695 B, `i18n-v080-staff` 3,702 B,
    // `InviteAcceptPage` 2,330 B); entry only moved 1,053 B (128,997 B under 130,000 B)
    // and CSS did NOT move (11,029 B). The cap was re-derived from the final build after
    // the owner-only `ownerLocked` review fix shifted the total by +88 B and the entry by −6 B.
    // v0.8.2 (focused fix pack, ADR-0026) raised 472,275 → 474,000 B once, after the final
    // measurement: v0.8.1's tree measured 471,538 B; this wave lands 473,035 B on 80 files,
    // 760 B over the old cap. Cap = `Math.min(474_000, measured + 1_000)` = 474,000 B — the
    // 474,000 B wall binds (473,035 + 1,000 = 474,035), leaving 965 B headroom. The growth is
    // the required behaviour spread over lazy chunks (ProductImageFrame +626 B, QuickOrderTable
    // +561 B, cart +295 B), not a reshuffle; entry (129,132 B) and CSS (11,160 B) did NOT move.
    // v0.9.0 PR-2 (ADR-0027) raises only total JS: the final production build measures
    // 481,302 B across 83 files; the retained 482,132 B ceiling leaves 830 B headroom
    // (within the requested maximum of 1,500 B). Entry measures 129,357 B under its
    // unchanged 130,000 B ceiling; CSS measures 11,160 B under its unchanged 13,000 B
    // ceiling. Neither other ceiling moves.
    expect(constant('TOTAL_JS_MAX')).toBe(482132);
    // The wave widened CSS only inside its ADR-0014 allocation (+768 B for the filter sheet,
    // bulk bar/dialog and the print stylesheet); entry keeps its 130,000 B ceiling untouched.
    expect(constant('CSS_MAX')).toBe(13000);
  });

  it('holds CSS at the v0.6.0 ceiling of 12.70 kB', () => {
    // §7: the 9.5 kB ceiling existed only because the legacy v0.2.5 stylesheet still
    // shipped; Chunk 5 (C5-10) dropped it to 8.5 kB (8,704 B). Wave 9 raised it by
    // the minimum amount (8,704 → 8,960 B, +256 B) because the shared filter
    // toolbar, the `--popover` sort menu and the discount markup measured 48 B over
    // the old ceiling. v0.3.0-a1 raised it again to the round 9.5 kB
    // (8,960 → 9,728 B) for the nested-category tree, the spec sheet, the
    // primary-image affordance and the low-stock badge; entry and total JS ceilings
    // moved in the same change (total only).
    expect(constant('CSS_MAX')).toBe(13000);
    // 13,000 B is the measured 10,373 B + a 2,048 B reserve rounded up to the next
    // 1,000 B (ADR-0019 §3/§6). No kB literal here: 12.70 * 1024 is 13,005, so a
    // `toBe(12.7 * KIB)` identity would contradict the constant it claims to pin.
    expect(constant('CSS_MAX') / KIB).toBeLessThan(13);
    expect(constant('CSS_MAX') / KIB).toBeGreaterThan(12.5);
    // ADR-0007 §5 records the Wave 9 history; both strings must survive in the script
    // comment, so neither raise can be silently rewritten.
    expect(SOURCE).toContain('ADR-0007');
    expect(SOURCE).toContain('Wave 9');
  });

  it('moves the entry ceiling only together with an approved total-JS raise', () => {
    // The flip is CSS-only in isolation: a bigger entry ceiling would hide a JS
    // regression. 291,840 → 307,200 happened later, in Wave 7; 307,200 → 320,000 in
    // v0.3.0-a1; 320,000 → 329,000 in v0.3.0-b2 — entry never moved on those.
    // v0.3.0-b4 is the first wave that raised entry with total (128,000 → 130,000 B,
    // measured 127,623 B): the coupon module grew the eagerly-loaded route shell.
    // Both constants move in the same reviewed diff, or neither moves.
    expect(constant('ENTRY_MAX')).toBe(130000);
    expect(constant('TOTAL_JS_MAX')).toBe(482132);
  });

  it('is wired to the `bundle:check` package script', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['bundle:check']).toBe('node scripts/check-bundle-budget.mjs');
  });

  it('exits non-zero when a bundle is over budget', () => {
    // The gate must be a real gate: the failure path is textually present and the
    // ceilings are read from the same constants the CLI compares against.
    expect(SOURCE).toMatch(/process\.exit\(1\)/);
    expect(SOURCE).toContain('over its');
    expect(SOURCE).toContain('process.exit(0)');
  });
});

/* ── ADR-chunk5 §4.2 (C5-8b) — the built stylesheet, not the source ──────────
 * `typography.test.ts` can only prove the hand-written `.tabular-nums` copy is gone;
 * it cannot prove the Tailwind core utility still survives the pipeline. So this reads
 * `dist/assets/*.css` (the shared helper rebuilds it when stale, so the guard never
 * skips and a Tailwind change that drops the rule fails the suite instead of shipping).
 */

describe('ADR-chunk5 §4.2 — the built CSS keeps Tailwind’s tabular figures', () => {
  it('emits a .tabular-nums rule carrying font-variant-numeric', { timeout: 180_000 }, () => {
    const css = builtCss();
    const rule = /\.tabular-nums\{([^}]*)\}/.exec(css);
    expect(rule, 'the built CSS has no `.tabular-nums` rule').not.toBeNull();
    expect(rule?.[1], '`.tabular-nums` lost font-variant-numeric').toContain('font-variant-numeric');
    expect(rule?.[1], '`.tabular-nums` no longer pins the tabular figure variant').toContain(
      '--tw-numeric-spacing:tabular-nums',
    );
  });
});

/* ── D-C5-7 / D-C5-10 — the built stylesheet must carry the new radius classes
 * and none of the Telegram theme bindings. An absence-only assertion in the
 * source pins nothing: the class could be dropped by the pipeline (safelist,
 * content scan) while the source still reads correctly, and a re-introduced
 * `var(var(--tg-theme-*))` could survive a source scan and still ship. These run
 * against what `vite build` emitted.
 */
describe('D-C5-7 / D-C5-10 — the built CSS after the radius + palette pass', () => {
  it('emits .rounded-control and .rounded-card from the §4 radius roles', { timeout: 180_000 }, () => {
    const css = builtCss();
    const control = /\.rounded-control\{([^}]*)\}/.exec(css);
    const card = /\.rounded-card\{([^}]*)\}/.exec(css);
    expect(control, 'the build emitted no `.rounded-control` utility').not.toBeNull();
    expect(card, 'the build emitted no `.rounded-card` utility').not.toBeNull();
    expect(control?.[1]).toContain('border-radius:.75rem');
    expect(card?.[1]).toContain('border-radius:1rem');
  });

  it('ships no Telegram theme variable binding', { timeout: 180_000 }, () => {
    // Written as a concatenation so this file itself never contains the forbidden
    // string in a form a source scan would flag as a binding.
    const binding = ['--tg', 'theme-'].join('');
    expect(builtCss().includes(binding), 'the built CSS still references a Telegram theme var').toBe(false);
  });
});