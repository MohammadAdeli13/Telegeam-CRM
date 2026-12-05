import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyTheme,
  readTelegramThemeInput,
  resolveTheme,
  subscribeThemeChanged,
} from '@/lib/telegram-theme-engine';

/**
 * Wave 9 §1.2 — the guarded inheritance engine.
 *
 * Every assertion below is a contract line: the surfaces separate, the D-2
 * fill/ink split survives, no semantic role sits closer than 40 degrees to the
 * accent, and every text/control pair clears its WCAG floor even when the client
 * hands over a hostile (AMOLED black, white, or clashing) palette.
 */

const SRC = path.resolve(__dirname, '..');
const TOKENS_CSS = fs.readFileSync(path.join(SRC, 'styles', 'tokens.css'), 'utf8');

/** Token names declared by `tokens.css` (the ledger the engine must reproduce). */
function declaredTokenNames(): string[] {
  const block = /:root\s*\{([\s\S]*?)\n\}/.exec(TOKENS_CSS)?.[1] ?? '';
  return [...block.matchAll(/--([a-z0-9-]+)\s*:/g)].map((match) => match[1] ?? '');
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function parse(hexColour: string): Rgb {
  const clean = hexColour.replace('#', '');
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(colour: string): number {
  const { r, g, b } = parse(colour);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hue(colour: string): number {
  const { r, g, b } = parse(colour);
  const rr = r / 255;
  const gg = g / 255;
  const bb = b / 255;
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const delta = max - min;
  if (delta === 0) return 0;
  let value: number;
  if (max === rr) value = ((gg - bb) / delta) % 6;
  else if (max === gg) value = (bb - rr) / delta + 2;
  else value = (rr - gg) / delta + 4;
  value *= 60;
  return value < 0 ? value + 360 : value;
}

function hueGap(a: number, b: number): number {
  const raw = Math.abs(a - b) % 360;
  return raw > 180 ? 360 - raw : raw;
}

const GREEN_AMOLED = {
  colorScheme: 'dark' as const,
  themeParams: {
    bg_color: '#000000',
    secondary_bg_color: '#000000',
    section_bg_color: '#000000',
    text_color: '#FFFFFF',
    hint_color: '#7D8B99',
    subtitle_text_color: '#7D8B99',
    button_color: '#76C442',
    button_text_color: '#FFFFFF',
    accent_text_color: '#76C442',
    link_color: '#76C442',
    destructive_text_color: '#FF4D4D',
  },
};

const WHITE_BLUE = {
  colorScheme: 'light' as const,
  themeParams: {
    bg_color: '#FFFFFF',
    secondary_bg_color: '#F5F5F5',
    section_bg_color: '#FFFFFF',
    text_color: '#000000',
    hint_color: '#707579',
    subtitle_text_color: '#707579',
    button_color: '#3390EC',
    button_text_color: '#FFFFFF',
    accent_text_color: '#2AABEE',
    link_color: '#2AABEE',
    destructive_text_color: '#E53935',
  },
};

function expectFloors(theme: ReturnType<typeof resolveTheme>) {
  const { tokens } = theme;
  const pairs: Array<[string, string, number]> = [
    ['foreground', 'background', 4.5],
    ['foreground', 'card', 4.5],
    ['muted-foreground', 'background', 4.5],
    ['muted-foreground', 'card', 4.5],
    ['primary-text', 'background', 4.5],
    ['primary-text', 'card', 4.5],
    ['primary-foreground', 'primary', 4.5],
    ['destructive-foreground', 'destructive', 4.5],
    ['success-foreground', 'success-soft', 4.5],
    ['info-foreground', 'info-soft', 4.5],
    ['warning-foreground', 'warning-soft', 4.5],
    ['destructive-soft-foreground', 'destructive-soft', 4.5],
    ['input', 'background', 3],
    ['input', 'card', 3],
    ['input', 'popover', 3],
  ];
  for (const [foreground, background, floor] of pairs) {
    const ratio = contrast(tokens[foreground] ?? '', tokens[background] ?? '');
    expect(ratio, `${foreground} / ${background}`).toBeGreaterThanOrEqual(floor);
  }
}

describe('telegram-theme-engine — fallback and mode', () => {
  it('is neutral with no tokens when themeParams carries no bg colour', () => {
    const resolved = resolveTheme({ colorScheme: 'dark', themeParams: {} });
    expect(resolved.source).toBe('neutral');
    expect(resolved.mode).toBe('dark');
    expect(resolved.tokens).toEqual({});
    expect(resolved.report.accentHue).toBeNull();
    expect(resolved.report.shiftedRoles).toEqual([]);
  });

  it('prefers colorScheme, falls back to bg luminance, then dark', () => {
    expect(resolveTheme({ colorScheme: 'light', themeParams: { bg_color: '#000000' } }).mode).toBe('light');
    expect(resolveTheme({ themeParams: { bg_color: '#FFFFFF' } }).mode).toBe('light');
    expect(resolveTheme({ themeParams: { bg_color: '#000000' } }).mode).toBe('dark');
    expect(resolveTheme({}).mode).toBe('dark');
  });

  it('reports manual mode when a forced scheme is passed', () => {
    const resolved = resolveTheme(WHITE_BLUE, { mode: 'dark' });
    expect(resolved.source).toBe('manual');
    expect(resolved.mode).toBe('dark');
  });
});

describe('telegram-theme-engine — surfaces', () => {
  it('builds a three-level ramp from an AMOLED black client', () => {
    const { tokens } = resolveTheme(GREEN_AMOLED);
    const bg = luminance(tokens.background ?? '');
    const card = luminance(tokens.card ?? '');
    const popover = luminance(tokens.popover ?? '');
    expect(bg).toBeLessThan(card);
    expect(card).toBeLessThan(popover);
    expect(contrast(tokens.background ?? '', tokens.card ?? '')).toBeGreaterThanOrEqual(1.06);
    expect(contrast(tokens.card ?? '', tokens.popover ?? '')).toBeGreaterThanOrEqual(1.06);
  });

  it('separates the surfaces on a white client too', () => {
    const { tokens } = resolveTheme(WHITE_BLUE);
    const bg = luminance(tokens.background ?? '');
    const card = luminance(tokens.card ?? '');
    const popover = luminance(tokens.popover ?? '');
    // White has no headroom above it, so the guard steps down; the ordering is strict either way.
    expect(new Set([bg, card, popover]).size).toBe(3);
    expect(contrast(tokens.background ?? '', tokens.card ?? '')).toBeGreaterThanOrEqual(1.06);
    expect(contrast(tokens.card ?? '', tokens.popover ?? '')).toBeGreaterThanOrEqual(1.06);
    expect(Math.max(bg, card, popover) - Math.min(bg, card, popover)).toBeGreaterThan(0);
  });

  it('keeps the inherited surfaces when they already separate', () => {
    const { tokens } = resolveTheme({
      colorScheme: 'dark',
      themeParams: { bg_color: '#0D1014', secondary_bg_color: '#151A21', text_color: '#F3F5F8' },
    });
    expect(tokens.background).toBe('#0d1014');
    expect(tokens.card).toBe('#151a21');
  });
});

describe('telegram-theme-engine — D-2 split and WCAG guard', () => {
  it.each([
    ['green-amoled', GREEN_AMOLED],
    ['white-blue', WHITE_BLUE],
  ] as const)('clears every floor for %s', (_name, input) => {
    const theme = resolveTheme(input);
    expect(theme.source).toBe('telegram');
    expectFloors(theme);
  });

  it('keeps the fill and the ink distinct so the fill never doubles as text', () => {
    const { tokens, report } = resolveTheme(GREEN_AMOLED);
    expect(tokens.primary).not.toBe(tokens['primary-text']);
    expect(report.contrast['primary-foreground/primary']).toBeGreaterThanOrEqual(4.5);
    expect(report.contrast['primary-text/background']).toBeGreaterThanOrEqual(4.5);
    expect(report.contrast['primary-text/card']).toBeGreaterThanOrEqual(4.5);
  });
});

describe('telegram-theme-engine — hue collision guard', () => {
  it('rotates a role that sits too close to a blue accent and reports the distance', () => {
    const theme = resolveTheme(WHITE_BLUE);
    const accentHue = hue(theme.tokens.primary ?? '');
    expect(theme.report.shiftedRoles).toContain('info');
    for (const role of ['success', 'info', 'warning', 'destructive'] as const) {
      const roleHue = hue(theme.tokens[`${role === 'destructive' ? 'destructive-soft-foreground' : `${role}-foreground`}`] ?? '');
      expect(hueGap(roleHue, accentHue), role).toBeGreaterThanOrEqual(40);
      expect(theme.report.hueDistance[role], role).toBeGreaterThanOrEqual(40);
    }
    expect(theme.report.accentHue).not.toBeNull();
  });

  it('leaves a well-separated green palette unshifted', () => {
    const theme = resolveTheme(GREEN_AMOLED);
    expect(theme.report.shiftedRoles).toEqual([]);
    for (const role of ['success', 'info', 'warning', 'destructive'] as const) {
      expect(theme.report.hueDistance[role], role).toBeGreaterThanOrEqual(40);
    }
  });

  it('honours the inherited destructive hue when the client provides one', () => {
    const purple = resolveTheme({
      colorScheme: 'dark',
      themeParams: {
        bg_color: '#101014',
        secondary_bg_color: '#17171D',
        text_color: '#F5F5FA',
        button_color: '#8B5CF6',
        destructive_text_color: '#F87171',
      },
    });
    // The inherited red-rose hue is kept unless it collides with the violet accent.
    const inkHue = hue(purple.tokens['destructive-soft-foreground'] ?? '');
    expect(hueGap(inkHue, purple.report.accentHue ?? 0)).toBeGreaterThanOrEqual(40);
  });
});

describe('telegram-theme-engine — manual override', () => {
  it('keeps the Telegram accent hue on neutral surfaces', () => {
    const theme = resolveTheme(GREEN_AMOLED, { mode: 'light' });
    expect(theme.source).toBe('manual');
    expect(theme.mode).toBe('light');
    for (const level of ['background', 'card', 'popover'] as const) {
      const { r, g, b } = parse(theme.tokens[level] ?? '');
      expect(Math.abs(r - g), level).toBeLessThanOrEqual(1);
      expect(Math.abs(g - b), level).toBeLessThanOrEqual(1);
    }
    const accentHue = hue(theme.tokens.primary ?? '');
    const originalHue = hue('#76C442');
    expect(hueGap(accentHue, originalHue)).toBeLessThanOrEqual(2);
    expectFloors(theme);
  });
});

describe('telegram-theme-engine — tokens and purity', () => {
  it('produces every token name tokens.css declares', () => {
    const names = declaredTokenNames();
    expect(names.length).toBe(26);
    const { tokens } = resolveTheme(GREEN_AMOLED);
    expect(Object.keys(tokens).sort()).toEqual([...names].sort());
  });

  it('is deterministic for the same input', () => {
    expect(resolveTheme(WHITE_BLUE)).toEqual(resolveTheme(WHITE_BLUE));
  });

  it('applyTheme writes inline custom properties and is a no-op for a neutral theme', () => {
    const root = document.createElement('div');
    const neutral = resolveTheme({});
    applyTheme(neutral, root);
    expect(root.style.getPropertyValue('--background')).toBe('');

    const resolved = resolveTheme(GREEN_AMOLED);
    applyTheme(resolved, root);
    expect(root.style.getPropertyValue('--background')).toBe(resolved.tokens.background);
    expect(root.style.getPropertyValue('--primary')).toBe(resolved.tokens.primary);
  });
});

describe('telegram-theme-engine — bridge reads', () => {
  afterEach(() => {
    delete window.Telegram;
  });

  it('reads the live theme input from the WebView bridge', () => {
    window.Telegram = {
      WebApp: {
        colorScheme: 'dark',
        themeParams: { bg_color: '#000000', button_color: '#76C442' },
      },
    };
    expect(readTelegramThemeInput()).toEqual({
      colorScheme: 'dark',
      themeParams: { bg_color: '#000000', button_color: '#76C442' },
    });
  });

  it('subscribes and unsubscribes to themeChanged', () => {
    const listeners = new Map<string, Array<() => void>>();
    window.Telegram = {
      WebApp: {
        colorScheme: 'light',
        themeParams: { bg_color: '#FFFFFF' },
        onEvent: (type, callback) => {
          listeners.set(type, [...(listeners.get(type) ?? []), callback]);
        },
        offEvent: (type, callback) => {
          listeners.set(type, (listeners.get(type) ?? []).filter((entry) => entry !== callback));
        },
      },
    };

    const callback = vi.fn();
    const unsubscribe = subscribeThemeChanged(callback);
    window.Telegram.WebApp!.themeParams = { bg_color: '#000000' };
    for (const listener of listeners.get('themeChanged') ?? []) listener();
    expect(callback).toHaveBeenCalledWith({
      colorScheme: 'light',
      themeParams: { bg_color: '#000000' },
    });

    unsubscribe();
    expect(listeners.get('themeChanged')).toHaveLength(0);
  });
});

/**
 * §1.1 guards that only a real client can trigger: a mid-tone (unusable) canvas
 * and a palette where two status roles land on the same hue after a shift.
 */
describe('telegram-theme-engine — mid-tone client repair', () => {
  const HOSTILE = {
    colorScheme: 'dark' as const,
    themeParams: {
      bg_color: '#777777',
      secondary_bg_color: '#7A7A7A',
      section_bg_color: '#7A7A7A',
      text_color: '#7C7C7C',
      hint_color: '#808080',
      button_color: '#888888',
      accent_text_color: '#8A8A8A',
      destructive_text_color: '#8C8C8C',
    },
  };

  it('pulls a mid-grey canvas into a usable band and still clears every floor', () => {
    const theme = resolveTheme(HOSTILE);
    expect(theme.source).toBe('telegram');
    expect(luminance(theme.tokens.background ?? '')).toBeLessThan(0.02);
    // The client's secondaries are unusable next to the repaired canvas, so the
    // ramp is derived instead of inherited.
    expect(theme.tokens.card).not.toBe('#7a7a7a');
    expectFloors(theme);
  });

  it('keeps the client hue while repairing the canvas', () => {
    const theme = resolveTheme(HOSTILE);
    // #777777 is achromatic; the repaired canvas must stay neutral (no invented tint).
    const [r, g, b] = (theme.tokens.background ?? '#000000').replace('#', '').match(/../g)!.map((part) => Number.parseInt(part, 16));
    expect(Math.max(r ?? 0, g ?? 0, b ?? 0) - Math.min(r ?? 0, g ?? 0, b ?? 0)).toBeLessThanOrEqual(2);
  });

  it('never lets two status roles share a hue after a shift', () => {
    const theme = resolveTheme(WHITE_BLUE);
    const hues = (['success', 'info', 'warning', 'destructive'] as const).map((role) =>
      hue(theme.tokens[`${role === 'destructive' ? 'destructive-soft-foreground' : `${role}-foreground`}`] ?? ''),
    );
    for (let a = 0; a < hues.length; a += 1) {
      for (let b = a + 1; b < hues.length; b += 1) {
        expect(hueGap(hues[a] ?? 0, hues[b] ?? 0)).toBeGreaterThanOrEqual(30);
      }
    }
  });
});

/**
 * QA findings M1/M2 — the two inputs that used to slip past the guards:
 * a light client whose popover was derived from the canvas (menu invisible on the
 * page) and a client whose card sits on the opposite luminance side of its canvas
 * (no ink can clear 4.5:1 on both surfaces).
 */
describe('telegram-theme-engine — ramp ordering and opposite-side secondaries', () => {
  it('keeps the popover past the card instead of between canvas and card (M1)', () => {
    const theme = resolveTheme(WHITE_BLUE);
    const y = (token: string) => luminance(theme.tokens[token] ?? '');
    // white-blue: white canvas, light-grey section -> the ramp walks darker.
    expect(y('card')).toBeLessThan(y('background'));
    expect(y('popover')).toBeLessThan(y('card'));
    expect(contrast(theme.tokens.popover ?? '', theme.tokens.card ?? '')).toBeGreaterThanOrEqual(1.05);
    expect(contrast(theme.tokens.popover ?? '', theme.tokens.background ?? '')).toBeGreaterThanOrEqual(1.1);
  });

  it('discards a secondary on the opposite luminance side and still clears every floor (M2)', () => {
    const theme = resolveTheme({
      colorScheme: 'light',
      themeParams: {
        bg_color: '#FFFFFF',
        secondary_bg_color: '#000000',
        section_bg_color: '#000000',
        text_color: '#777777',
        hint_color: '#808080',
        button_color: '#2AABEE',
      },
    });
    expect(theme.source).toBe('telegram');
    expect(theme.tokens.card).not.toBe('#000000');
    expectFloors(theme);
  });
});

