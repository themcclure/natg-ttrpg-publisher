/**
 * Sector map enhancement (R-F-63, ADR-0006). The page is complete without
 * this; it adds speed selection, system selection, a route readout, and
 * pan/zoom on the server-rendered SVG.
 */
import { DEFAULT_SPEED, speedById, travelDays, formatDays, formatLong, distance, type Speed } from '../lib/travel.ts';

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

  // ---------------------------------------------------------------- speed
  const speedSel = root.querySelector<HTMLSelectElement>('[data-speed]');
  const retime = () => {
    page.querySelectorAll<HTMLElement | SVGElement>('[data-ly]').forEach((el) => {
      const d = travelDays(Number(el.getAttribute('data-ly')), speed);
      el.textContent = el.getAttribute('data-fmt') === 'long' ? formatLong(d) : formatDays(d);
    });
    page.querySelectorAll('[data-speed-label]').forEach((el) => (el.textContent = speed.label.toLowerCase()));
    renderDetail();
    renderRoute();
  };
  speedSel?.addEventListener('change', () => {
    speed = speedById(speedSel.value);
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
      .map((o) => ({ o, ly: distance(s.xy, o.xy) }))
      .sort((a, b) => a.ly - b.ly);
    const tbody = q<HTMLElement>('[data-detail-times]')!;
    tbody.replaceChildren(...rows.map(({ o, ly }) => {
      const tr = page.createElement('tr');
      const th = page.createElement('th');
      th.scope = 'row';
      th.textContent = o.name;
      const d = page.createElement('td');
      d.textContent = `${ly.toFixed(2)} ly`;
      const t = page.createElement('td');
      t.textContent = formatDays(travelDays(ly, speed));
      tr.append(th, d, t);
      return tr;
    }));
  }

  function select(slug: string | null): void {
    selected = slug && systems.has(slug) ? slug : null;
    const params = new URLSearchParams(location.search);
    if (selected) params.set('system', selected); else params.delete('system');
    history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}`);
    renderDetail();
  }

  for (const s of systems.values()) {
    s.el.addEventListener('click', (ev) => {
      if (moved) { ev.preventDefault(); return; }
      ev.preventDefault();               // with JS, a click selects; the panel links to the entry
      select(s.slug === selected ? null : s.slug);
    });
  }
  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') select(null);
  });

  // ---------------------------------------------------------------- route
  const from = q<HTMLSelectElement>('[data-route-from]');
  const to = q<HTMLSelectElement>('[data-route-to]');
  const out = q<HTMLOutputElement>('[data-route-out]');
  const line = q<SVGLineElement>('[data-route-line]');
  const P = (xy: [number, number]): [number, number] => {
    const el = systems.get(anchorSlug)!.el.querySelector('circle.hit')!;
    const ax = Number(el.getAttribute('cx')), ay = Number(el.getAttribute('cy'));
    const [x0, y0] = systems.get(anchorSlug)!.xy;
    return [ax + (xy[0] - x0) * unitsPerLy, ay - (xy[1] - y0) * unitsPerLy];
  };
  const anchorSlug = root.getAttribute('data-anchor') ?? [...systems.keys()][0]!;
  const unitsPerLy = (() => {
    // Derive the SVG scale from any two systems (layout uses a fixed px/ly).
    const [a, b] = [...systems.values()];
    if (!a || !b) return 40;
    const ca = a.el.querySelector('circle.hit')!, cb = b.el.querySelector('circle.hit')!;
    const dx = Number(cb.getAttribute('cx')) - Number(ca.getAttribute('cx'));
    return Math.abs(dx / ((b.xy[0] - a.xy[0]) || 1)) || 40;
  })();

  function renderRoute(): void {
    const a = systems.get(from?.value ?? ''), b = systems.get(to?.value ?? '');
    if (!out || !line) return;
    if (!a || !b || a === b) {
      out.textContent = '';
      line.classList.add('off');
      return;
    }
    const ly = distance(a.xy, b.xy);
    out.textContent = `${a.name} to ${b.name}: ${ly.toFixed(2)} ly, ${formatDays(travelDays(ly, speed))} at ${speed.label.toLowerCase()}, open space`;
    const [x1, y1] = P(a.xy), [x2, y2] = P(b.xy);
    line.setAttribute('x1', String(x1)); line.setAttribute('y1', String(y1));
    line.setAttribute('x2', String(x2)); line.setAttribute('y2', String(y2));
    line.classList.remove('off');
  }
  const params0 = new URLSearchParams(location.search);
  if (from && to && systems.has(params0.get('from') ?? '') && systems.has(params0.get('to') ?? '')) {
    from.value = params0.get('from')!;
    to.value = params0.get('to')!;
  }
  from?.addEventListener('change', renderRoute);
  to?.addEventListener('change', renderRoute);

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
