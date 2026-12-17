/**
 * Types for the dependency-free audit maths module (Wave 9). The audit itself is
 * plain ESM; this declaration only exists so `src/test/theme-invariants.test.ts`
 * can import it under `tsc --noEmit`.
 */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface ThemeCheck {
  name: string;
  actual: number | null;
  floor: number;
  pass: boolean;
  detail: string;
}

export interface ThemeEvaluation {
  pass: boolean;
  checks: ThemeCheck[];
  failures: string[];
}

export const TEXT_FLOOR: number;
export const CONTROL_FLOOR: number;
export const SURFACE_FLOOR: number;
export const POPOVER_FLOOR: number;
export const HUE_FLOOR: number;
export const ELEVATION_STEP: number;
export const BORDER_FLOOR: number;
export const CANVAS_HUE_TOLERANCE: number;
export const CANVAS_SATURATION_TOLERANCE: number;

export function parseColor(input: string | null | undefined): Rgba | null;
export function compositeColor(top: Rgba, bottom: Rgba): Rgba;
export function relativeLuminance(color: Rgba): number;
export function contrastRatio(first: string | Rgba, second: string | Rgba): number | null;
export function saturationOf(color: string | Rgba): number | null;
export function hueOf(color: string | Rgba): number | null;
export function hueDistance(first: number | null, second: number | null): number | null;
export function evaluateThemeTokens(
  tokens: Record<string, string>,
  opts?: { mode?: 'light' | 'dark' },
): ThemeEvaluation;
export const THEME_TOKEN_NAMES: string[];
