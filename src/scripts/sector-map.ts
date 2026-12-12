/**
 * Sector map enhancement (R-F-63, R-F-65, ADR-0006). The page is complete
 * without this; it adds speed selection, system selection, multi-stop routes
 * (corridor-aware), and pan/zoom on the server-rendered SVG.
 *
 * Click selects a system. Shift-click (or "Add to route") appends a stop.
 */
import { DEFAULT_SPEED, speedById, travelDays, formatDays, formatLong, formatLongRange, type Speed } from '../lib/travel.ts';
import { bestLeg, type Leg, type RouteCorridor } from '../lib/routes.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

interface Sys {
  slug: string;
  name: string;
  faction: string;
  summary: string;
  href: string | null;
  xy: [number, number];
  el: Element;
}

export function enhance(root: HTMLElement): void {
  const svg = root.querySelector<SVGSVGElement>('[data-svg]');
  const frame = root.querySelector<HTMLElement>('[data-frame]');
  if (!svg || !frame) return;
  root.classList.add('enhanced');
  root.querySelector<HTMLElement>('[data-controls]')?.removeAttribute('hidden');
  root.querySelector<HTMLElement>('[data-detail]')?.removeAttribute('hidden');

  const page = root.ownerDocument;
  const systems = new Map<string, Sys>();
  for (const el of root.querySelectorAll('[data-sys]')) {
    const slug = el.getAttribute('data-sys')!;
    systems.set(slug, {
      slug,
      name: el.getAttribute('data-name') ?? slug,
      faction: el.getAttribute('data-faction') ?? '',
      summary: el.getAttribute('data-summary') ?? '',
      href: el.getAttribute('href'),
      xy: [Number(el.getAttribute('data-x')), Number(el.getAttribute('data-y'))],
      el,
    });
  }

  let speed: Speed = speedById(DEFAULT_SPEED);
  let selected: string | null = null;
  let stops: string[] = [];

  const corridors: RouteCorridor[] = JSON.parse(root.getAttribute('data-corridors') ?? '[]');
  const corridorNames: Record<string, string> = JSON.parse(root.getAttribute('data-corridor-names') ?? '{}');
  const points = new Map([...systems.values()].map((s) => [s.slug, s.xy]));
  const useCorridorsBox = root.querySelector<HTMLInputElement>('[data-use-corridors]');
  const leg = (a: string, b: string): Leg => bestLeg(points, corridors, a, b, useCorridorsBox?.checked ?? true);
  const via = (l: Leg) => {
    const n = l.corridors.map((id) => corridorNames[id] ?? id);
    return n.length ? `via ${n.join(' and ')} ${n.length > 1 ? 'corridors' : 'corridor'}` : '';
  };

  // ---------------------------------------------------------------- speed
  const speedSel = root.querySelector<HTMLSelectElement>('[data-speed]');
  const retime = () => {
    page.querySelectorAll<HTMLElement | SVGElement>('[data-ly]').forEach((el) => {
      const d = travelDays(Number(el.getAttribute('data-ly')), speed);
      el.textContent = el.getAttribute('data-fmt') === 'long' ? formatLong(d) : formatDays(d);
    });
    page.querySelectorAll<HTMLElement | SVGElement>('[data-ly-range]').forEach((el) => {
      const [a, b] = (el.getAttribute('data-ly-range') ?? '').split(',').map((v) => travelDays(Number(v), speed));
      el.textContent = formatLongRange(a ?? 0, b ?? 0);
    });
    page.querySelectorAll('[data-speed-label]').forEach((el) => (el.textContent = speed.label.toLowerCase()));
    renderDetail();
    renderRoute();
  };
  speedSel?.addEventListener('change', () => {
    speed = speedById(speedSel.value);
    syncUrl();
    retime();
  });

  // ---------------------------------------------------------------- selection
  const detailBody = root.querySelector<HTMLElement>('[data-detail-body]');
  const detailEmpty = root.querySelector<HTMLElement>('[data-detail-empty]');
  const q = <T extends Element>(sel: string) => root.querySelector<T>(sel);

  function renderDetail(): void {
    const s = selected ? systems.get(selected) : undefined;
    if (!detailBody || !detailEmpty) return;
    detailBody.hidden = !s;
    detailEmpty.hidden = !!s;
    root.classList.toggle('has-selection', !!s);
    systems.forEach((o) => o.el.classList.toggle('selected', o.slug === selected));
    if (!s) return;
    q<HTMLElement>('[data-detail-name]')!.textContent = s.name;
    q<HTMLElement>('[data-detail-faction]')!.textContent = s.faction;
    q<HTMLElement>('[data-detail-summary]')!.textContent = s.summary;
    const link = q<HTMLAnchorElement>('[data-detail-link]')!;
    link.hidden = !s.href;
    if (s.href) link.href = s.href;
    const rows = [...systems.values()]
      .filter((o) => o.slug !== s.slug)
      .map((o) => ({ o, l: leg(s.slug, o.slug) }))
      .sort((a, b) => a.l.eq - b.l.eq);
    const tbody = q<HTMLElement>('[data-detail-times]')!;
    tbody.replaceChildren(...rows.map(({ o, l }) => legRow(o.name, l)));
    const add = q<HTMLButtonElement>('[data-route-add]');
    if (add) add.textContent = stops.includes(s.slug) ? 'Remove from route' : stops.length ? 'Add to route' : 'Start route here';
  }

  /** name | ly | time (+ "via … corridor") */
  function legRow(label: string, l: Leg): HTMLTableRowElement {
    const tr = page.createElement('tr');
    const th = page.createElement('th');
    th.scope = 'row';
    th.textContent = label;
    const d = page.createElement('td');
    d.textContent = `${l.ly.toFixed(2)} ly`;
    const t = page.createElement('td');
    t.textContent = formatDays(travelDays(l.eq, speed));
    if (l.corridors.length) {
      const v = page.createElement('span');
      v.className = 'via';
      v.textContent = via(l);
      t.append(v);
    }
    tr.append(th, d, t);
    return tr;
  }

  function syncUrl(): void {
    const params = new URLSearchParams(location.search);
    if (selected) params.set('system', selected); else params.delete('system');
    if (stops.length) params.set('route', stops.join(',')); else params.delete('route');
    params.delete('from'); params.delete('to');
    if (useCorridorsBox && !useCorridorsBox.checked) params.set('corridors', '0'); else params.delete('corridors');
    if (speed.id !== DEFAULT_SPEED) params.set('speed', speed.id); else params.delete('speed');
    history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}`);
  }

  function select(slug: string | null): void {
    selected = slug && systems.has(slug) ? slug : null;
    syncUrl();
    renderDetail();
  }

  /** Append a stop. Starting a route from nothing uses the selected system as the origin. */
  /** Shift-click: the selected system, if it is a stop, comes off the route (its last visit); anything else is added. */
  function toggleStop(slug: string): void {
    if (slug === selected && stops.includes(slug)) removeStop(stops.lastIndexOf(slug));
    else addStop(slug);
  }

  function removeStop(i: number): void {
    stops.splice(i, 1);
    stops = stops.filter((v, j) => j === 0 || v !== stops[j - 1]);   // no back-to-back duplicates
    syncUrl(); renderDetail(); renderRoute();
  }

  function addStop(slug: string): void {
    if (!stops.length && selected && selected !== slug) stops.push(selected);
    if (stops[stops.length - 1] !== slug) stops.push(slug);
    selected = slug;
    syncUrl();
    renderDetail();
    renderRoute();
  }

  for (const s of systems.values()) {
    s.el.addEventListener('click', (ev) => {
      ev.preventDefault();               // with JS, a click selects; the panel links to the entry
      if (moved) return;
      if ((ev as MouseEvent).shiftKey) toggleStop(s.slug);
      else select(s.slug === selected ? null : s.slug);
    });
    // Systems without an entry are <g tabindex=0>: give them Enter / Shift+Enter like links.
    if (s.el.tagName.toLowerCase() === 'g') {
      s.el.addEventListener('keydown', (ev) => {
        const k = ev as KeyboardEvent;
        if (k.key !== 'Enter' && k.key !== ' ') return;
        k.preventDefault();
        if (k.shiftKey) toggleStop(s.slug); else select(s.slug === selected ? null : s.slug);
      });
    }
  }
  // A click on empty map space (not a drag, not a system) clears the route.
  frame.addEventListener('click', (ev) => {
    if (moved || (ev.target as Element).closest('[data-sys]') || !stops.length) return;
    stops = [];
    syncUrl(); renderDetail(); renderRoute();
  });
  root.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (stops.length) { stops = []; renderRoute(); }
    select(null);
  });
  q<HTMLButtonElement>('[data-route-add]')?.addEventListener('click', () => { if (selected) toggleStop(selected); });

  // ---------------------------------------------------------------- route
  const panel = q<HTMLElement>('[data-route-panel]');
  const stopList = q<HTMLOListElement>('[data-route-stops]');
  const legBody = q<HTMLElement>('[data-route-legs]');
  const totalLy = q<HTMLElement>('[data-route-total-ly]');
  const total = q<HTMLElement>('[data-route-total]');
  const layer = q<SVGGElement>('[data-route-layer]');
  const anchorSlug = root.getAttribute('data-anchor') ?? [...systems.keys()][0]!;
  // SVG position of a point in light-years, from the anchor's drawn position and the fixed scale.
  const unitsPerLy = (() => {
    const all = [...systems.values()];
    for (let i = 1; i < all.length; i++) {
      const a = all[0]!, b = all[i]!;
      if (Math.abs(b.xy[0] - a.xy[0]) < 1e-6) continue;
      const ca = a.el.querySelector('circle.hit')!, cb = b.el.querySelector('circle.hit')!;
      return Math.abs((Number(cb.getAttribute('cx')) - Number(ca.getAttribute('cx'))) / (b.xy[0] - a.xy[0]));
    }
    return 40;
  })();
  const P = (xy: readonly number[]): [number, number] => {
    const a = systems.get(anchorSlug)!;
    const hit = a.el.querySelector('circle.hit')!;
    return [Number(hit.getAttribute('cx')) + ((xy[0] ?? 0) - a.xy[0]) * unitsPerLy, Number(hit.getAttribute('cy')) - ((xy[1] ?? 0) - a.xy[1]) * unitsPerLy];
  };
  const svgEl = (tag: string, attrs: Record<string, string | number>) => {
    const el = page.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  };

  function renderRoute(): void {
    if (!panel || !stopList || !legBody || !layer) return;
    panel.hidden = stops.length === 0;
    root.classList.toggle('has-route', stops.length > 1);
    layer.replaceChildren();
    stopList.replaceChildren(...stops.map((slug, i) => {
      const li = page.createElement('li');
      li.append(systems.get(slug)?.name ?? slug);
      const rm = page.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.setAttribute('aria-label', `Remove stop ${i + 1}, ${systems.get(slug)?.name ?? slug}`);
      rm.addEventListener('click', () => removeStop(i));
      li.append(rm);
      return li;
    }));
    if (stops.length === 1) {
      const li = page.createElement('li');
      li.className = 'muted';
      li.textContent = 'Shift-click the next stop.';
      stopList.append(li);
    }
    const legs = stops.slice(1).map((to, i) => leg(stops[i]!, to));
    legBody.replaceChildren(...legs.map((l) => legRow(`${systems.get(l.from)?.name} → ${systems.get(l.to)?.name}`, l)));
    const ly = legs.reduce((t, l) => t + l.ly, 0), eq = legs.reduce((t, l) => t + l.eq, 0);
    if (totalLy) totalLy.textContent = legs.length ? `${ly.toFixed(2)} ly` : '';
    if (total) total.textContent = legs.length ? formatDays(travelDays(eq, speed)) : '';

    // Draw: a halo then the line, per step (corridor steps dashed), then numbered stops.
    for (const l of legs) for (const st of l.steps) {
      const pts = st.path.map((p) => P(p).map((v) => v.toFixed(1)).join(',')).join(' ');
      layer.append(svgEl('polyline', { points: pts }));
      layer.append(svgEl('polyline', { points: pts, class: st.kind === 'corridor' ? 'leg in-corridor' : 'leg' }));
    }
    stops.forEach((slug, i) => {
      const s = systems.get(slug);
      if (!s) return;
      const [x, y] = P(s.xy);
      const dy = -22 - 18 * stops.slice(0, i).filter((v) => v === slug).length;   // stack badges on a revisited stop
      layer.append(svgEl('circle', { cx: x + 18, cy: y + dy, r: 8 }));
      const t = svgEl('text', { x: x + 18, y: y + dy + 4 });
      t.textContent = String(i + 1);
      layer.append(t);
    });
  }

  q<HTMLButtonElement>('[data-route-clear]')?.addEventListener('click', () => { stops = []; syncUrl(); renderDetail(); renderRoute(); });
  useCorridorsBox?.addEventListener('change', () => { syncUrl(); renderDetail(); renderRoute(); });

  const params0 = new URLSearchParams(location.search);
  const wantRoute = params0.get('route')?.split(',') ?? [params0.get('from'), params0.get('to')].filter((v): v is string => !!v);
  stops = wantRoute.filter((v) => systems.has(v)).filter((v, j, a) => j === 0 || v !== a[j - 1]);
  if (useCorridorsBox && params0.get('corridors') === '0') useCorridorsBox.checked = false;

  // ---------------------------------------------------------------- pan & zoom
  const base = svg.viewBox.baseVal;
  const home = { x: base.x, y: base.y, w: base.width, h: base.height };
  let vb = { ...home };
  const apply = () => svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  const clamp = () => {
    vb.w = Math.min(home.w, Math.max(home.w / 6, vb.w));
    vb.h = vb.w * (home.h / home.w);
    vb.x = Math.min(home.x + home.w - vb.w, Math.max(home.x, vb.x));
    vb.y = Math.min(home.y + home.h - vb.h, Math.max(home.y, vb.y));
  };
  const zoom = (f: number, cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2) => {
    const nw = vb.w / f;
    vb = { x: cx - ((cx - vb.x) * nw) / vb.w, y: cy - ((cy - vb.y) * nw) / vb.w, w: nw, h: nw * (home.h / home.w) };
    clamp(); apply();
  };
  const toSvg = (ev: { clientX: number; clientY: number }) => {
    const r = svg.getBoundingClientRect();
    return [vb.x + ((ev.clientX - r.left) / r.width) * vb.w, vb.y + ((ev.clientY - r.top) / r.height) * vb.h] as const;
  };
  frame.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const [x, y] = toSvg(ev);
    zoom(ev.deltaY < 0 ? 1.2 : 1 / 1.2, x, y);
  }, { passive: false });

  let drag: { x: number; y: number; vx: number; vy: number } | null = null;
  let moved = false;
  frame.addEventListener('pointerdown', (ev) => {
    drag = { x: ev.clientX, y: ev.clientY, vx: vb.x, vy: vb.y };
    moved = false;
  });
  frame.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const r = svg.getBoundingClientRect();
    const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    if (!moved) { moved = true; frame.setPointerCapture(ev.pointerId); root.classList.add('dragging'); }
    vb.x = drag.vx - (dx / r.width) * vb.w;
    vb.y = drag.vy - (dy / r.height) * vb.h;
    clamp(); apply();
  });
  const end = () => { drag = null; root.classList.remove('dragging'); setTimeout(() => (moved = false), 0); };
  frame.addEventListener('pointerup', end);
  frame.addEventListener('pointercancel', end);

  frame.addEventListener('keydown', (ev) => {
    const step = vb.w / 10;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (ev.target !== frame) return;      // arrows inside links etc. keep their default
    if (moves[ev.key]) { vb.x += moves[ev.key]![0]; vb.y += moves[ev.key]![1]; clamp(); apply(); ev.preventDefault(); }
    else if (ev.key === '+' || ev.key === '=') { zoom(1.25); ev.preventDefault(); }
    else if (ev.key === '-' || ev.key === '_') { zoom(1 / 1.25); ev.preventDefault(); }
    else if (ev.key === '0') { vb = { ...home }; apply(); ev.preventDefault(); }
  });
  root.querySelectorAll<HTMLButtonElement>('[data-zoom]').forEach((b) =>
    b.addEventListener('click', () => {
      const k = b.dataset.zoom;
      if (k === 'in') zoom(1.4);
      else if (k === 'out') zoom(1 / 1.4);
      else { vb = { ...home }; apply(); }
    }),
  );

  // ?speed=w9 / impulse preselects a speed (shareable).
  const wanted = new URLSearchParams(location.search).get('speed');
  if (wanted && speedSel && [...speedSel.options].some((o) => o.value === wanted)) {
    speedSel.value = wanted;
    speed = speedById(wanted);
  }

  // Preselect from the URL (R-F-64 links use ?system=<id>; no scroll jump, unlike a #fragment).
  const pre = new URLSearchParams(location.search).get('system');
  if (pre && systems.has(pre)) select(pre);
  retime();
}
