/**
 * Travel maths for sector maps (ADR-0006). Shared by the build-time page and
 * the client enhancement, so it must stay free of Node imports.
 *
 * Warp: v = w^(10/3) c (the setting's formula). Impulse: 0.25 c (general
 * Star Trek convention, not a sourcebook figure). Open space; corridors are
 * folded in by routes.ts as an open-space-equivalent distance.
 */

export const DAYS_PER_YEAR = 365.25;

export interface Speed {
  id: string;
  label: string;
  c: number; // multiples of light speed
}

export const SPEEDS: readonly Speed[] = [
  { id: 'impulse', label: 'Impulse', c: 0.25 },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((w) => ({ id: `w${w}`, label: `Warp ${w}`, c: w ** (10 / 3) })),
];

export const DEFAULT_SPEED = 'w5';

export function speedById(id: string): Speed {
  return SPEEDS.find((s) => s.id === id) ?? SPEEDS.find((s) => s.id === DEFAULT_SPEED)!;
}

export function travelDays(distanceLy: number, speed: Speed): number {
  return (distanceLy / speed.c) * DAYS_PER_YEAR;
}

/** Readable duration, matching the vault's travel-times conventions. */
export function formatDays(d: number): string {
  if (d < 1) return `${Math.max(1, Math.round(d * 24))} h`;
  if (d < 21) return `${d.toFixed(1)} d`;
  if (d < 365) return `${(d / 7).toFixed(1)} wk`;
  if (d < 3 * DAYS_PER_YEAR) return `${(d / (DAYS_PER_YEAR / 12)).toFixed(1)} mo`;
  return `${(d / DAYS_PER_YEAR).toFixed(1)} yr`;
}

/** Long trips (beyond the sector): days, weeks, months, then years. */
export function formatLong(d: number): string {
  if (d < 21) return formatDays(d);
  if (d < 120) return `${(d / 7).toFixed(1)} wk`;
  if (d < 730) return `${(d / (DAYS_PER_YEAR / 12)).toFixed(1)} mo`;
  return `${(d / DAYS_PER_YEAR).toFixed(1)} yr`;
}

/** A long-trip range in one unit when it runs to years ("1.4–2.1 yr"), as the printed chart does. */
export function formatLongRange(a: number, b: number): string {
  if (b >= 730) return `${(a / DAYS_PER_YEAR).toFixed(1)}–${(b / DAYS_PER_YEAR).toFixed(1)} yr`;
  return `${formatLong(a)}–${formatLong(b)}`;
}

export function distance(a: readonly number[], b: readonly number[]): number {
  return Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0));
}
