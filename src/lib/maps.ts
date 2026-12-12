/**
 * Sector maps (R-F-60..64, ADR-0006): load and validate synced
 * `public/_assets/<id>.map.json` files, and lay a map out as SVG primitives
 * (positions, label placement) for the build-time page.
 *
 * Paths resolve from process.cwd() (the project root during build), the same
 * convention as content.ts.
 */
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { distance, formatDays, formatLong, formatLongRange, speedById, travelDays, DEFAULT_SPEED } from './travel.ts';
import { bestLeg, corridorRun, type RouteCorridor } from './routes.ts';

const assetsRoot = resolve(process.cwd(), 'public/_assets');
const SUFFIX = '.map.json';

const xy = z.tuple([z.number(), z.number()]);
const lane = z.object({ from: z.string(), to: z.string(), distance_ly: z.number().nonnegative() });

export const mapSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  sector: z.object({ size_ly: xy, anchor: z.string(), anchor_label: z.string().optional() }),
  systems: z.array(z.object({
    slug: z.string(),
    name: z.string().min(1),
    abbrev: z.string().nullable().optional(),
    faction: z.string().nullable().optional(),
    summary: z.string().nullable().optional(),
    coords: xy,
    stars: z.array(z.object({ spectral: z.string(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/) })).min(1),
  })).min(1),
  spokes: z.array(lane).default([]),
  corridors: z.array(z.object({
    id: z.string(), capital: z.string(), hub: z.string(),
    entry_point: xy, polyline: z.array(xy).min(2),
    approach_ly: z.number().nonnegative().optional(),
    length_ly: z.number().positive().optional(),
    speed_factor: z.number().min(1).optional(),
  })).default([]),
  corridor_note: z.string().optional(),
  border: z.object({ name: z.string(), curve: z.array(xy).min(2) }).optional(),
  influence: z.array(z.object({
    system: z.string(), center: xy, radius_ly: z.number().positive(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/), label: z.string(),
  })).default([]),
  offsector: z.array(z.object({
    name: z.string(), bearing_deg: z.number(), distance: z.string(),
    distance_ly: z.union([z.number().positive(), z.tuple([z.number().positive(), z.number().positive()])]).optional(),
    position: xy.nullable().optional(),
  })).default([]),
  art: z.object({
    frame_ly: z.tuple([z.number(), z.number(), z.number(), z.number()]),
    starfield: z.string().optional(), geometry: z.string().optional(), chart: z.string().optional(),
  }).optional(),
});

export type SectorMap = z.infer<typeof mapSchema>;

/** All synced maps, validated. A malformed map throws (fails the build, R-NF-18). */
export async function loadMaps(): Promise<SectorMap[]> {
  if (!existsSync(assetsRoot)) return [];
  const files = (await readdir(assetsRoot)).filter((f) => f.endsWith(SUFFIX)).sort();
  const maps: SectorMap[] = [];
  for (const file of files) {
    const raw = JSON.parse(await readFile(resolve(assetsRoot, file), 'utf8'));
    const parsed = mapSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Malformed sector map public/_assets/${file}:\n${z.prettifyError(parsed.error)}`);
    }
    const id = file.slice(0, -SUFFIX.length);
    if (parsed.data.id !== id) {
      throw new Error(`Sector map public/_assets/${file}: id "${parsed.data.id}" must equal "${id}"`);
    }
    maps.push(parsed.data);
  }
  return maps;
}

type Sys = SectorMap['systems'][number];

/** The name a system is navigated by: the anchor's label (Outpost 428) at the anchor, else the system name. */
export function navName(m: SectorMap, s: Sys): string {
  return s.slug === m.sector.anchor && m.sector.anchor_label ? m.sector.anchor_label : s.name;
}

/** The fastest leg between two systems on this map (R-F-65). */
export function mapLeg(m: SectorMap, from: string, to: string, useCorridors = true) {
  const pts = new Map(m.systems.map((s) => [s.slug, s.coords as [number, number]]));
  return bestLeg(pts, m.corridors as RouteCorridor[], from, to, useCorridors);
}

/** location id -> map id, for "View on the sector map" links (R-F-64). */
export async function mapForLocation(locationId: string): Promise<string | null> {
  for (const m of await loadMaps()) {
    if (m.systems.some((s) => s.slug === locationId)) return m.id;
  }
  return null;
}

// ---------------------------------------------------------------- layout

export const UNITS_PER_LY = 40;

type Pt = [number, number];
type Box = [number, number, number, number];

export interface TextItem { x: number; y: number; text: string; cls: string; anchor: 'start' | 'middle' | 'end'; rotate?: number; ly?: number; color?: string; parts?: Part[] }

/** A text run; ly (or range) marks a travel time the client retimes. */
export interface Part { text: string; ly?: number; range?: [number, number] }

/** "50 ly · 12.2 wk" as text parts; the time parts carry ly so the client can retime them. */
export function offsectorParts(o: SectorMap['offsector'][number]): Part[] {
  const d = o.distance_ly;
  if (d === undefined) return [{ text: o.distance }];
  const w5 = speedById(DEFAULT_SPEED);
  if (Array.isArray(d)) {
    return [{ text: `${d[0]}–${d[1]} ly · ` }, { text: formatLongRange(travelDays(d[0], w5), travelDays(d[1], w5)), range: [d[0], d[1]] }];
  }
  return [{ text: `${d % 1 ? '~' + Math.round(d) : d} ly · ` }, { text: formatLong(travelDays(d, w5)), ly: d }];
}
export interface Layout {
  width: number;
  height: number;
  frame: [number, number, number, number];
  P: (p: readonly number[]) => Pt;
  texts: TextItem[];
  leaders: { a: Pt; b: Pt; color: string }[];
  pointers: { tip: Pt; tail: Pt }[];
}

/** Rough text extent in SVG units for Inter at a given size. */
function textBox(text: string, size: number, x: number, y: number, anchor: TextItem['anchor']): Box {
  const w = text.length * size * 0.56;
  const x0 = anchor === 'start' ? x : anchor === 'middle' ? x - w / 2 : x - w;
  return [x0 - 3, y - size * 0.95, x0 + w + 3, y + size * 0.3];
}

function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

class Labeler {
  boxes: Box[] = [];
  constructor(private bounds: Box) {}
  block(b: Box) { this.boxes.push(b); }
  free(b: Box): boolean {
    const [x0, y0, x1, y1] = this.bounds;
    if (b[0] < x0 || b[1] < y0 || b[2] > x1 || b[3] > y1) return false;
    return !this.boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
  }
  crosses(b: Box, segs: [Pt, Pt][]): boolean {
    return segs.some(([a, c]) => {
      const n = Math.max(2, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / 4));
      for (let i = 0; i <= n; i++) {
        const x = a[0] + ((c[0] - a[0]) * i) / n, y = a[1] + ((c[1] - a[1]) * i) / n;
        if (x > b[0] && x < b[2] && y > b[1] && y < b[3]) return true;
      }
      return false;
    });
  }
  segmentFree(a: Pt, b: Pt): boolean {
    for (let i = 1; i < 16; i++) {
      const x = a[0] + ((b[0] - a[0]) * i) / 16, y = a[1] + ((b[1] - a[1]) * i) / 16;
      if (this.boxes.some((o) => x > o[0] && x < o[2] && y > o[1] && y < o[3])) return false;
    }
    return true;
  }
}

/** Places every label for a map. Pure: same map in, same layout out. */
export function layoutMap(m: SectorMap): Layout {
  const S = UNITS_PER_LY;
  const [sw, sh] = m.sector.size_ly;
  const frame = m.art?.frame_ly ?? [-3, -2, sw + 3, sh + 2];
  const [x0, , x1, y1] = frame;
  const P = (p: readonly number[]): Pt => [((p[0] ?? 0) - x0) * S, (y1 - (p[1] ?? 0)) * S];
  const width = (x1 - x0) * S, height = (y1 - frame[1]) * S;
  const lab = new Labeler([4, 4, width - 4, height - 4]);
  const texts: TextItem[] = [];
  const leaders: Layout['leaders'] = [];
  const pointers: Layout['pointers'] = [];
  const by = new Map(m.systems.map((s) => [s.slug, s]));
  const anchor = by.get(m.sector.anchor) ?? m.systems[0]!;
  const speed = speedById(DEFAULT_SPEED);

  for (const s of m.systems) { const [x, y] = P(s.coords); lab.block([x - 14, y - 14, x + 14, y + 14]); }
  for (const c of m.corridors) { const [x, y] = P(c.entry_point); lab.block([x - 8, y - 8, x + 8, y + 8]); }

  // Corridor names along their run, alternating sides.
  m.corridors.forEach((c, i) => {
    const cap = by.get(c.capital), hub = by.get(c.hub);
    if (!cap || !hub) return;
    const a = P(c.entry_point), b = P(hub.coords);
    let ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    if (ang > 90) ang -= 180; else if (ang < -90) ang += 180;
    const r = (ang * Math.PI) / 180, tx = Math.cos(r), ty = Math.sin(r);
    let nx = -ty, ny = tx;
    const side = i % 2 === 0 ? -1 : 1;
    if (ny * side < 0) { nx = -nx; ny = -ny; }
    const mx = (a[0] + b[0]) / 2 + nx * 16, my = (a[1] + b[1]) / 2 + ny * 16;
    const text = `${cap.abbrev ?? cap.name}–${hub.abbrev ?? hub.name} corridor`.toUpperCase();
    texts.push({ x: mx, y: my, text, cls: 'lbl-corridor', anchor: 'middle', rotate: ang });
    const half = (text.length * 10 * 0.6) / 2;
    for (let k = -6; k <= 6; k++) { const px = mx + (tx * half * k) / 6, py = my + (ty * half * k) / 6; lab.block([px - 7, py - 7, px + 7, py + 7]); }
    // Time for the corridor run itself, on the other side, toward the entry.
    if ((c.speed_factor ?? 1) > 1) {
      const run = corridorRun(c as RouteCorridor);
      const tmx = a[0] + (b[0] - a[0]) * 0.3 - nx * 15, tmy = a[1] + (b[1] - a[1]) * 0.3 - ny * 15;
      texts.push({ x: tmx, y: tmy + 4.5, text: formatDays(travelDays(run.eq, speed)), cls: 'lbl-time lbl-corridor-time', anchor: 'middle', rotate: ang, ly: run.eq });
      for (let k = -3; k <= 3; k++) { const px = tmx + tx * 7 * k, py = tmy + ty * 7 * k; lab.block([px - 7, py - 7, px + 7, py + 7]); }
    }
  });

  const spokes = m.spokes
    .map((sp) => ({ sp, other: by.get(sp.from === anchor.slug ? sp.to : sp.from) }))
    .filter((x): x is { sp: typeof x.sp; other: NonNullable<typeof x.other> } => !!x.other)
    .map(({ sp, other }) => ({ sp, a: P(anchor.coords), b: P(other.coords) }));
  const spokeLines = spokes.map(({ a, b }) => [a, b] as [Pt, Pt]);

  // System names.
  const around: [number, number, TextItem['anchor'], number][] = [
    [14, -6, 'start', 0], [14, 18, 'start', 0], [-14, -6, 'end', 0], [-14, 18, 'end', 0],
    [0, -18, 'middle', 0], [0, 30, 'middle', 0], [22, 6, 'start', 0], [-22, 6, 'end', 0],
    [26, -18, 'start', 0], [-26, 26, 'end', 0], [26, 26, 'start', 0], [-26, -18, 'end', 0],
  ];
  const sorted = [...m.systems].sort((s) => (s.slug === anchor.slug ? -1 : 1));
  for (const s of sorted) {
    const [cx, cy] = P(s.coords);
    const star = s.abbrev ? `${s.name} (${s.abbrev})` : s.name;
    const isNav = s.slug === anchor.slug && !!m.sector.anchor_label;
    const head = isNav ? m.sector.anchor_label! : star;
    const sub = isNav ? star : null;
    const place = (avoid: [Pt, Pt][]) => {
      for (const [dx, dy, an] of around) {
        const b = textBox(head, 17, cx + dx, cy + dy, an);
        if (sub) b[3] += 15;
        if (lab.free(b) && !lab.crosses(b, avoid)) {
          lab.block(b);
          texts.push({ x: cx + dx, y: cy + dy, text: head, cls: 'lbl-system', anchor: an });
          if (sub) texts.push({ x: cx + dx, y: cy + dy + 15, text: sub, cls: 'lbl-anchor', anchor: an });
          return true;
        }
      }
      return false;
    };
    if (!place(spokeLines)) place([]);
  }

  // Warp-5 time on each spoke (rewritten client-side by the speed selector).
  for (const { sp, a, b } of spokes) {
    const text = formatDays(travelDays(sp.distance_ly, speed));
    let ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    if (ang > 90) ang -= 180; else if (ang < -90) ang += 180;
    const r = (ang * Math.PI) / 180, tx = Math.cos(r), ty = Math.sin(r), nx = -ty, ny = tx;
    const half = (7 * 13 * 0.6) / 2 + 2;
    const others = spokeLines.filter(([oa, ob]) => oa !== a || ob !== b);
    let placed = false;
    outer: for (const gap of [7, 0]) for (const off of [0, 9, -9, 15, -15]) for (const t of [0.62, 0.7, 0.54, 0.78, 0.46, 0.85, 0.38, 0.3, 0.9, 0.25, 0.94, 0.2]) {
      const mx = a[0] + (b[0] - a[0]) * t + nx * off, my = a[1] + (b[1] - a[1]) * t + ny * off;
      const pts: Pt[] = [];
      for (let k = -5; k <= 5; k++) pts.push([mx + (tx * half * k) / 5, my + (ty * half * k) / 5]);
      if (!pts.every(([x, y]) => lab.free([x - 6, y - 6, x + 6, y + 6]))) continue;
      if (gap && pts.some((q) => others.some(([oa, ob]) => segDist(q, oa, ob) < gap))) continue;
      texts.push({ x: mx, y: my + 4.5, text, cls: 'lbl-time', anchor: 'middle', rotate: ang, ly: sp.distance_ly });
      pts.forEach(([x, y]) => lab.block([x - 6, y - 6, x + 6, y + 6]));
      placed = true;
      break outer;
    }
    if (!placed) console.warn(`  map ${m.id}: no room for the time label on ${sp.from}–${sp.to}`);
  }

  // Border label.
  if (m.border) {
    const c = m.border.curve;
    for (const i of [Math.floor(c.length / 8), Math.floor(c.length / 5), Math.floor(c.length / 3)]) {
      const [px, py] = P(c[i]!);
      const text = m.border.name.toUpperCase();
      const b = textBox(text, 10, px - 9, py + 3, 'end');
      if (lab.free(b)) { lab.block(b); texts.push({ x: px - 9, y: py + 3, text, cls: 'lbl-border', anchor: 'end' }); break; }
    }
  }

  // Off-map pointers at the frame edge, along each bearing from the anchor.
  const inset = 0.8;
  for (const o of m.offsector) {
    const ux = Math.cos((o.bearing_deg * Math.PI) / 180), uy = Math.sin((o.bearing_deg * Math.PI) / 180);
    const [ax, ay] = anchor.coords;
    const ts = [
      ux > 0 ? (x1 - inset - ax) / ux : ux < 0 ? (x0 + inset - ax) / ux : 1e9,
      uy > 0 ? (y1 - inset - ay) / uy : uy < 0 ? (frame[1] + inset - ay) / uy : 1e9,
    ];
    const t = Math.min(...ts);
    const tip = P([ax + ux * t, ay + uy * t]), tail = P([ax + ux * (t - 1), ay + uy * (t - 1)]);
    const dirx = tip[0] - tail[0], diry = tip[1] - tail[1], len = Math.hypot(dirx, diry);
    const ex = dirx / len, ey = diry / len;
    const base: Pt = [tip[0] - ex * 18, tip[1] - ey * 18];
    const an: TextItem['anchor'] = ex > 0.3 ? 'end' : ex < -0.3 ? 'start' : 'middle';
    const dy = ey < -0.3 ? 14 : ey > 0.3 ? -16 : 0;
    // Slide along the edge and stack inward when neighbours (similar bearings) collide.
    const inward = ey < -0.3 ? 1 : ey > 0.3 ? -1 : 0;
    const cands: [number, number][] = [];
    for (const k of [0, 1, 2, 3]) for (const ox of [0, -80, 80, -160, 160]) {
      cands.push(inward ? [ox, dy + inward * 28 * k] : [(ex > 0 ? -1 : 1) * 28 * k, dy + ox / 2]);
    }
    let ok = false;
    for (const [ox, oy] of cands) {
      const b1 = textBox(o.name, 12, base[0] + ox, base[1] + oy, an), b2 = textBox(o.distance, 10, base[0] + ox, base[1] + oy + 13, an);
      const b: Box = [Math.min(b1[0], b2[0]), b1[1], Math.max(b1[2], b2[2]), b2[3]];
      if (lab.free(b)) {
        lab.block(b);
        texts.push({ x: base[0] + ox, y: base[1] + oy, text: o.name, cls: 'lbl-off', anchor: an });
        const parts = offsectorParts(o);
        texts.push({ x: base[0] + ox, y: base[1] + oy + 13, text: parts.map((p) => p.text).join(''), cls: 'lbl-off-dist', anchor: an, parts });
        ok = true;
        break;
      }
    }
    if (ok) pointers.push({ tip, tail });
    else console.warn(`  map ${m.id}: no room for the off-map pointer ${o.name}`);
  }

  // Region (sphere of influence) owner callouts with a leader to the rim.
  const cx0 = m.systems.reduce((s, x) => s + x.coords[0], 0) / m.systems.length;
  const cy0 = m.systems.reduce((s, x) => s + x.coords[1], 0) / m.systems.length;
  for (const sp of [...m.influence].sort((a, b) => b.radius_ly - a.radius_ly)) {
    const [sx, sy] = sp.center, r = sp.radius_ly;
    const away = Math.atan2(sy - cy0, sx - cx0);
    let done = false;
    for (const avoid of [spokeLines, []]) {
      for (const reach of [0.5, 1.0, 1.6, 2.4]) {
        for (let k = 0; k < 24 && !done; k++) {
          const step = (k % 2 ? -1 : 1) * Math.ceil(k / 2);
          const ang = away + (step * Math.PI) / 12;
          const ux = Math.cos(ang), uy = Math.sin(ang);
          const rim = P([sx + r * ux, sy + r * uy]), tip = P([sx + (r + reach) * ux, sy + (r + reach) * uy]);
          const an: TextItem['anchor'] = ux > 0.35 ? 'start' : ux < -0.35 ? 'end' : 'middle';
          const ty = uy > 0.35 ? tip[1] : uy < -0.35 ? tip[1] + 11 : tip[1] + 4;
          const b = textBox(sp.label, 12, tip[0], ty, an);
          if (!lab.free(b) || lab.crosses(b, avoid)) continue;
          const nx = Math.min(Math.max(rim[0], b[0]), b[2]), ny = Math.min(Math.max(rim[1], b[1]), b[3]);
          if (!lab.segmentFree(rim, [nx, ny])) continue;
          lab.block(b);
          texts.push({ x: tip[0], y: ty, text: sp.label, cls: 'lbl-region', anchor: an, color: sp.color });
          leaders.push({ a: rim, b: [nx, ny], color: sp.color });
          done = true;
        }
        if (done) break;
      }
      if (done) break;
    }
    if (!done) console.warn(`  map ${m.id}: no room for region label ${sp.label}`);
  }

  return { width, height, frame, P, texts, leaders, pointers };
}

/** From the anchor: straight-line distance, and the corridor route when it is faster. */
export function anchorTable(m: SectorMap) {
  const by = new Map(m.systems.map((s) => [s.slug, s]));
  const hubName = (id: string) => { const c = m.corridors.find((x) => x.id === id); const h = c && by.get(c.hub); return h ? (h.abbrev ?? h.name) : id; };
  return m.spokes
    .map((sp) => {
      const other = by.get(sp.from === m.sector.anchor ? sp.to : sp.from);
      if (!other) return null;
      const leg = mapLeg(m, m.sector.anchor, other.slug);
      const via = leg.corridors.length ? { eq: leg.eq, through: hubName(leg.corridors[0]!) } : null;
      return { system: other, ly: sp.distance_ly, via };
    })
    .filter((x): x is { system: Sys; ly: number; via: { eq: number; through: string } | null } => !!x)
    .sort((a, b) => a.ly - b.ly);
}

export { distance };
