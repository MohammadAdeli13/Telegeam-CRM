/**
 * Wave 9 — pure maths behind the audit's resolved-theme gate.
 *
 * The helper lives in `scripts/lib/` (the audit imports it from Node ESM), so it
 * ships with a `.d.mts` declaration and this vitest case pins the numbers the
 * audit relies on: a false PASS here silently disables the whole contrast gate.
 */
import {
  BORDER_FLOOR,
  CONTROL_FLOOR,
  TEXT_FLOOR,
  compositeColor,
  contrastRatio,
  evaluateThemeTokens,
  hueDistance,
  hueOf,
  parseColor,
  relativeLuminance,
  saturationOf,
} from '../../scripts/lib/theme-invariants.mjs';
import { resolveTheme } from '@/lib/telegram-theme-engine';

/** The DESIGN_SPEC light palette, used as the "known good" fixture. */
const LIGHT = {
  '--background': '#F4F7F5',
  '--foreground': '#01161E',
  '--card': '#FFFFFF',
  '--card-foreground': '#01161E',
  '--popover': '#FFFFFF',
  '--popover-foreground': '#01161E',
  '--muted': '#E7EFEA',
  '--muted-foreground': '#41626E',
  '--border': '#D4E0DC',
  '--input': '#66818D',
  '--ring': '#124559',
  '--primary': '#124559',
  '--primary-foreground': '#FFFFFF',
  '--primary-text': '#124559',
  '--primary-soft': 'rgba(18, 69, 89, 0.11)',
  '--primary-soft-foreground': '#124559',
  '--success-foreground': '#15803D',
  '--success-soft': '#DCFCE7',
  '--warning-foreground': '#B45309',
  '--warning-soft': '#FEF3C7',
  '--info-foreground': '#5B4BD6',
  '--info-soft': '#EDEBFB',
  '--destructive': '#B91C1C',
  '--destructive-foreground': '#FFFFFF',
  '--destructive-soft': '#FEE2E2',
  '--destructive-soft-foreground': '#B91C1C',
};

describe('parseColor', () => {
  it('expands the short and long hex forms and the alpha form', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('#0d1014')).toEqual({ r: 13, g: 16, b: 20, a: 1 });
    expect(parseColor('#00000080')).toEqual({ r: 0, g: 0, b: 0, a: 128 / 255 });
  });

  it('reads rgb() and rgba() and rejects everything else', () => {
    expect(parseColor('rgb(18, 69, 89)')).toEqual({ r: 18, g: 69, b: 89, a: 1 });
    expect(parseColor('rgba(74, 195, 218, 0.14)')).toEqual({ r: 74, g: 195, b: 218, a: 0.14 });
    expect(parseColor('red')).toBeNull();
    expect(parseColor('')).toBeNull();
  });
});

describe('contrastRatio', () => {
  it('is 21 for black on white and 1 for a colour on itself', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#19768a', '#19768a')).toBeCloseTo(1, 5);
  });

  it('composites an alpha tint over its surface before measuring', () => {
    const tint = compositeColor(
      parseColor('rgba(248, 113, 113, 0.15)')!,
      parseColor('#151A21')!,
    );
    expect(contrastRatio('#F87171', tint)).toBeGreaterThan(4.4);
  });
});

describe('hue geometry', () => {
  it('reads the primary hues and treats grey as achromatic', () => {
    expect(hueOf('#ff0000')).toBeCloseTo(0, 1);
    expect(hueOf('#00ff00')).toBeCloseTo(120, 1);
    expect(hueOf('#0000ff')).toBeCloseTo(240, 1);
    expect(hueOf('#808080')).toBeNull();
  });

  it('takes the shortest way around the circle', () => {
    expect(hueDistance(350, 10)).toBeCloseTo(20, 5);
    expect(hueDistance(10, 170)).toBeCloseTo(160, 5);
  });
});

describe('evaluateThemeTokens', () => {
  it('passes the declared light palette (every pair clears its floor)', () => {
    const result = evaluateThemeTokens(LIGHT, { mode: 'light' });
    expect(result.failures).toEqual([]);
    expect(result.pass).toBe(true);
  });

  it('passes the declared dark palette (three-level ramp + shifted roles)', () => {
    const dark = {
      '--background': '#0D1014',
      '--foreground': '#F3F5F8',
      '--card': '#151A21',
      '--card-foreground': '#F3F5F8',
      '--popover': '#1D242D',
      '--popover-foreground': '#F3F5F8',
      '--muted': '#212A35',
      '--muted-foreground': '#96A1AF',
      '--border': '#2A3441',
      '--input': '#62717E',
      '--ring': '#4AC3DA',
      '--primary': '#19768A',
      '--primary-foreground': '#FFFFFF',
      '--primary-text': '#4AC3DA',
      '--primary-soft': 'rgba(74, 195, 218, 0.14)',
      '--primary-soft-foreground': '#4AC3DA',
      '--success-foreground': '#22C55E',
      '--success-soft': 'rgba(34, 197, 94, 0.14)',
      '--warning-foreground': '#FBBF24',
      '--warning-soft': 'rgba(251, 191, 36, 0.15)',
      '--info-foreground': '#A99CF7',
      '--info-soft': 'rgba(169, 156, 247, 0.16)',
      '--destructive': '#F87171',
      '--destructive-foreground': '#0D1014',
      '--destructive-soft': 'rgba(248, 113, 113, 0.15)',
      '--destructive-soft-foreground': '#F87171',
    };
    const result = evaluateThemeTokens(dark, { mode: 'dark' });
    expect(result.failures).toEqual([]);
  });

  it('fails a flat AMOLED client whose card equals the canvas', () => {
    const flat = { ...LIGHT, '--background': '#000000', '--card': '#000000', '--popover': '#000000' };
    const result = evaluateThemeTokens(flat);
    expect(result.pass).toBe(false);
    expect(result.failures).toContain('surface:--background/--card');
  });

  it('fails unreadable body text on the canvas', () => {
    const low = { ...LIGHT, '--foreground': '#7C7C7C', '--background': '#777777' };
    const result = evaluateThemeTokens(low);
    expect(result.failures).toContain('text:--foreground/--background');
  });

  it('fails a success role that collides with a green accent', () => {
    const green = { ...LIGHT, '--primary': '#15803D', '--success-foreground': '#4ADE80' };
    const result = evaluateThemeTokens(green);
    expect(result.failures).toContain('hue:success');
  });

  it('fails when the control boundary drops under 3:1', () => {
    const faint = { ...LIGHT, '--input': '#E9EFEC' };
    const result = evaluateThemeTokens(faint);
    expect(result.failures).toContain('control:--input/--card');
  });
  // P1-2 regression (qasec H1): a symmetric contrast ratio alone cannot catch the owner's bug,
  // where the light card was DARKER than the page canvas. The ladder is now an explicit order.
  it('fails a light palette whose card is darker than the background', () => {
    const darkCard = { ...LIGHT, '--card': '#E7EFEA', '--card-foreground': '#01161E' };
    const result = evaluateThemeTokens(darkCard, { mode: 'light' });
    expect(result.failures).toContain('elevation:background<card');
  });

  it('fails a flat palette where card equals the background', () => {
    const flat = { ...LIGHT, '--card': '#F4F7F5', '--card-foreground': '#01161E' };
    const result = evaluateThemeTokens(flat, { mode: 'light' });
    expect(result.failures).toContain('elevation:background<card');
  });

  it('fails a popover that sinks below the card', () => {
    const sunken = { ...LIGHT, '--popover': '#E7EFEA', '--popover-foreground': '#01161E' };
    const result = evaluateThemeTokens(sunken, { mode: 'light' });
    expect(result.failures).toContain('elevation:card<=popover');
  });

  it('fails an invisible card border', () => {
    const invisible = { ...LIGHT, '--border': '#FFFFFF' };
    const result = evaluateThemeTokens(invisible, { mode: 'light' });
    expect(result.failures).toContain('border:--border/--card');
  });

  it('passes the declared light palette on every ladder check', () => {
    const result = evaluateThemeTokens(LIGHT, { mode: 'light' });
    expect(result.failures).not.toContain('elevation:background<card');
    expect(result.failures).not.toContain('elevation:card<=popover');
    expect(result.failures).not.toContain('border:--border/--card');
  });
});

/**
 * ui-light-mode §2 — the contract's two light paths must resolve to the same
 * quality bar, and the dark path must not move a single token.
 *
 * `DARK_BASELINE` is a byte-for-byte capture taken from the pre-change engine at
 * `main@65f8339` (before this wave edited `telegram-theme-engine.ts`), so this
 * test proves the dark palette did not regress rather than describing the new
 * code to itself.
 */
describe('ui-light-mode — both light paths resolve a clean day palette', () => {
  const CLIENT_LIGHT_GREEN = {
    bg_color: '#E4F2E5',
    secondary_bg_color: '#D6EBD8',
    section_bg_color: '#D6EBD8',
    text_color: '#132015',
    hint_color: '#5A6B5C',
    subtitle_text_color: '#5A6B5C',
    link_color: '#2E7D32',
    button_color: '#43A047',
    button_text_color: '#FFFFFF',
    accent_text_color: '#2E7D32',
    destructive_text_color: '#C62828',
  };
  const CLIENT_WHITE_BLUE = {
    bg_color: '#FFFFFF',
    secondary_bg_color: '#F1F5F9',
    section_bg_color: '#F1F5F9',
    text_color: '#000000',
    hint_color: '#707579',
    subtitle_text_color: '#707579',
    link_color: '#2481CC',
    button_color: '#2AABEE',
    button_text_color: '#FFFFFF',
    accent_text_color: '#2AABEE',
    destructive_text_color: '#E53935',
  };
  const CLIENT_GREEN_AMOLED = {
    bg_color: '#000000',
    secondary_bg_color: '#000000',
    section_bg_color: '#000000',
    text_color: '#FFFFFF',
    hint_color: '#708499',
    subtitle_text_color: '#708499',
    link_color: '#62B15C',
    button_color: '#76C442',
    button_text_color: '#FFFFFF',
    accent_text_color: '#76C442',
    destructive_text_color: '#FF6B6B',
  };
  const DARK_BASELINE = {
    background: '#000000',
    foreground: '#ffffff',
    card: '#0f0f0f',
    'card-foreground': '#ffffff',
    popover: '#1a1a1a',
    'popover-foreground': '#ffffff',
    muted: '#1c1c1c',
    'muted-foreground': '#708499',
    border: '#1f1f1f',
    input: '#708499',
    ring: '#80c850',
    primary: '#4b8028',
    'primary-foreground': '#ffffff',
    'primary-text': '#80c850',
    'primary-soft': '#243319',
    'primary-soft-foreground': '#80c850',
    'success-soft': '#283a2f',
    'success-foreground': '#8be4ac',
    'info-soft': '#27353b',
    'info-foreground': '#84caeb',
    'warning-soft': '#3d3629',
    'warning-foreground': '#f6d08e',
    destructive: '#e76a6a',
    'destructive-foreground': '#101216',
    'destructive-soft': '#3a2121',
    'destructive-soft-foreground': '#e76a6a',
  } as Record<string, string>;

  const luminanceOf = (hex: string | undefined) => {
    const parsed = parseColor(hex ?? null);
    return parsed === null ? Number.NaN : relativeLuminance(parsed);
  };
  const ratioOf = (a: string | undefined, b: string | undefined) =>
    contrastRatio(a ?? '', b ?? '') ?? 0;
  const prefixed = (tokens: Record<string, string>) =>
    Object.fromEntries(Object.entries(tokens).map(([name, value]) => [`--${name}`, value]));

  it('pins the dark palette to its pre-change capture (no dark regression)', () => {
    const { tokens, mode } = resolveTheme({ colorScheme: 'dark', themeParams: CLIENT_GREEN_AMOLED });
    expect(mode).toBe('dark');
    // Every remaining key of the baseline must match literally; the status keys
    // are named with the `-soft` suffix the engine derives internally.
    expect(Object.keys(tokens).sort()).toEqual(Object.keys(DARK_BASELINE).sort());
    for (const [name, value] of Object.entries(DARK_BASELINE)) {
      expect(tokens[name as keyof typeof tokens], `dark token ${name}`).toBe(value);
    }
  });

  it.each([
    ['light-green (client light)', CLIENT_LIGHT_GREEN, 'light', undefined],
    ['white-blue (client light)', CLIENT_WHITE_BLUE, 'light', undefined],
    ['green-amoled + manual light', CLIENT_GREEN_AMOLED, 'dark', { mode: 'light' as const }],
  ] as const)('%s resolves the §2 light invariants', (_name, themeParams, colorScheme, opts) => {
    const theme = resolveTheme({ colorScheme, themeParams }, opts);
    expect(theme.mode).toBe('light');
    const t = theme.tokens;

    // §2.1/§2.2 — clean canvas under pure white cards.
    expect(luminanceOf(t.background)).toBeGreaterThanOrEqual(0.86);
    expect(luminanceOf(t.background)).toBeLessThanOrEqual(0.9406);
    expect(luminanceOf(t.card)).toBeGreaterThanOrEqual(0.99);
    expect(luminanceOf(t.popover)).toBeGreaterThanOrEqual(luminanceOf(t.card));
    expect(ratioOf(t.background, t.card)).toBeGreaterThanOrEqual(1.06);

    // §2.4 — sharp ink and a real three-tier ladder.
    expect(ratioOf(t.foreground, t.card)).toBeGreaterThanOrEqual(10);
    expect(ratioOf(t['muted-foreground'], t.card)).toBeGreaterThanOrEqual(TEXT_FLOOR);
    expect(ratioOf(t['muted-foreground'], t.card)).toBeLessThanOrEqual(7);
    expect(ratioOf(t.foreground, t['muted-foreground'])).toBeGreaterThanOrEqual(2);

    // §2.3 — hairline border, control boundary still carries the 3:1 floor.
    expect(ratioOf(t.border, t.card)).toBeGreaterThanOrEqual(BORDER_FLOOR);
    expect(ratioOf(t.border, t.card)).toBeLessThanOrEqual(1.4);
    expect(ratioOf(t.input, t.card)).toBeGreaterThanOrEqual(CONTROL_FLOOR);
    expect(ratioOf(t.input, t.background)).toBeGreaterThanOrEqual(CONTROL_FLOOR);

    // §2.5 — the accent keeps the client's hue and its chroma.
    expect(saturationOf(t.primary ?? '')).toBeGreaterThanOrEqual(0.42);
    const accentSeed = themeParams.accent_text_color ?? themeParams.button_color ?? '';
    expect(hueDistance(hueOf(t.primary ?? ''), hueOf(accentSeed))).toBeLessThanOrEqual(2);

    // The audit's own gate must agree with every number above.
    expect(evaluateThemeTokens(prefixed(t), { mode: 'light' }).failures).toEqual([]);
  });
});
