/**
 * Route finding for sector maps (R-F-65, ADR-0006). Shared by the build-time
 * page and the client enhancement, so it must stay free of Node imports.
 *
 * Travel time is proportional to distance at any one speed, so a route is
 * scored in "open-space-equivalent light-years" (eq): open space counts its
 * length, a Geometry corridor counts its length divided by its speed factor.
 * The fastest route is then the same at every warp factor, and eq retimes
 * exactly like a plain distance (travelDays(eq, speed)).
 *
 * Corridors are entered only at their capital-end entry point or at the hub.
 */
import { distance } from './travel.ts';

type XY = [number, number];

export interface RouteCorridor {
  id: string;
  hub: string;            // system slug at the corridor's hub end
  entry_point: XY;
  polyline: XY[];         // capital .. entry .. hub
  length_ly?: number;     // stated length of the corridor run (entry to hub)
  speed_factor?: number;  // > 1 inside the corridor
}

export interface Step {
  kind: 'open' | 'corridor';
  ly: number;             // distance flown
  eq: number;             // open-space-equivalent distance
  path: XY[];
  corridor?: string;      // corridor id when kind = corridor
}

export interface Leg {
  from: string;
  to: string;
  ly: number;
  eq: number;
  direct: number;         // straight-line distance, for comparison
  steps: Step[];
  corridors: string[];    // ids of corridors used, in order
}

function polyLength(pts: XY[]): number {
  let t = 0;
  for (let i = 1; i < pts.length; i++) t += distance(pts[i - 1]!, pts[i]!);
  return t;
}

/** The corridor run from its entry point to the hub. */
export function corridorRun(c: RouteCorridor): { path: XY[]; ly: number; eq: number } {
  let i = c.polyline.findIndex((p) => distance(p, c.entry_point) < 1e-6);
  if (i < 0) i = 0;
  const path = [c.entry_point, ...c.polyline.slice(i + 1)] as XY[];
  const ly = c.length_ly ?? polyLength(path);
  return { path, ly, eq: ly / Math.max(1, c.speed_factor ?? 1) };
}

/**
 * Fastest leg between two systems. `points` maps system slug -> coords.
 * With useCorridors false (or no corridors) the leg is the straight line.
 */
export function bestLeg(points: Map<string, XY>, corridors: RouteCorridor[], from: string, to: string, useCorridors = true): Leg {
  const a = points.get(from)!, b = points.get(to)!;
  const direct = distance(a, b);
  const straight: Leg = { from, to, ly: direct, eq: direct, direct, steps: [{ kind: 'open', ly: direct, eq: direct, path: [a, b] }], corridors: [] };
  const usable = useCorridors ? corridors.filter((c) => (c.speed_factor ?? 1) > 1 && points.has(c.hub)) : [];
  if (!usable.length || from === to) return straight;

  // Nodes: every system plus each corridor's entry point. Edges: open space
  // between any two nodes, and each corridor run between its entry and hub.
  const nodes = new Map<string, XY>(points);
  usable.forEach((c) => nodes.set(`entry:${c.id}`, c.entry_point));
  const runs = new Map(usable.map((c) => [c.id, corridorRun(c)]));
  type Edge = { to: string; step: Step };
  const edges = (n: string): Edge[] => {
    const here = nodes.get(n)!;
    const out: Edge[] = [];
    for (const [m, xy] of nodes) {
      if (m === n) continue;
      const d = distance(here, xy);
      out.push({ to: m, step: { kind: 'open', ly: d, eq: d, path: [here, xy] } });
    }
    for (const c of usable) {
      const r = runs.get(c.id)!;
      if (n === `entry:${c.id}`) out.push({ to: c.hub, step: { kind: 'corridor', ly: r.ly, eq: r.eq, path: r.path, corridor: c.id } });
      if (n === c.hub) out.push({ to: `entry:${c.id}`, step: { kind: 'corridor', ly: r.ly, eq: r.eq, path: [...r.path].reverse(), corridor: c.id } });
    }
    return out;
  };

  const dist = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, { node: string; step: Step }>();
  const done = new Set<string>();
  while (true) {
    let cur: string | null = null;
    for (const [n, d] of dist) if (!done.has(n) && (cur === null || d < dist.get(cur)!)) cur = n;
    if (cur === null || cur === to) break;
    done.add(cur);
    for (const e of edges(cur)) {
      const nd = dist.get(cur)! + e.step.eq;
      if (nd < (dist.get(e.to) ?? Infinity) - 1e-9) { dist.set(e.to, nd); prev.set(e.to, { node: cur, step: e.step }); }
    }
  }
  const steps: Step[] = [];
  for (let n = to; n !== from;) { const p = prev.get(n); if (!p) return straight; steps.unshift(p.step); n = p.node; }
  // Merge consecutive open-space steps (a system passed straight through is not a stop).
  const merged: Step[] = [];
  for (const s of steps) {
    const last = merged[merged.length - 1];
    if (last && last.kind === 'open' && s.kind === 'open') {
      last.path = [last.path[0]!, s.path[s.path.length - 1]!];
      last.ly = last.eq = distance(last.path[0]!, last.path[1]!);
    } else merged.push({ ...s, path: [...s.path] });
  }
  const ly = merged.reduce((t, s) => t + s.ly, 0), eq = merged.reduce((t, s) => t + s.eq, 0);
  if (eq >= direct - 1e-9) return straight;
  return { from, to, ly, eq, direct, steps: merged, corridors: merged.filter((s) => s.corridor).map((s) => s.corridor!) };
}
