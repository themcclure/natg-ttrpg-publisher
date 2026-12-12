# ADR-0006 — Interactive sector map

**Status:** Accepted (2026-12-12)
**Date:** 2026-12-09

## Context

The vault now generates a player-safe model of the Persephone Sector: system positions, direct-route distances, Geometry corridors, the Federation border, estimated spheres of influence, and off-sector pointers. It also bakes two decorative image layers, a starfield and the Geometry nebula. The generator lives in the vault at `_scripts/sector-map/`. It filters a GM model down to what `encyclopedia/` already states, and it runs a leak test before writing anything. Its outputs land in `encyclopedia/images/maps/`:

| File                               | What it is                                              |
|------------------------------------|---------------------------------------------------------|
| `<id>.map.json`                    | Map data: systems, lanes, corridors, border, spheres     |
| `<id>-starfield.webp`, `<id>-geometry.webp` | Decorative art layers, positioned by `art.frame_ly` |
| `<id>-chart.webp`                  | The rendered static chart (printable, shareable)         |

Mike wants players to explore the region on their own, including picking a speed (impulse, warp 1 to 9) and reading off travel times. That needs a page that renders the model and lets players interact with it.

The constraints already in place:

- R-NF-01: no JS required to read any page.
- R-NF-14 and R-NF-15: the CSP bans inline scripts and all third-party resources.
- R-NF-04: the 200 KB page budget.
- `04-design.md`: anything interactive must be fully keyboard-navigable.
- ADR-0004: plain CSS with theme tokens.
- No client-side framework (`02-architecture.md`).

## Decision

**A static SVG map rendered at build time from the synced map JSON, progressively enhanced by a small vanilla-TypeScript module. No new runtime dependency.**

1. **Sync.** `sync.ts` accepts `.json` only as `images/maps/*.map.json`, and mirrors it into `public/_assets/` like any other asset (R-F-03 amended, R-F-60). JSON anywhere else is still skipped.
2. **Route.** `/encyclopedia/maps/[id]/` exists for each synced `*.map.json`, plus a `/encyclopedia/maps/` index (R-F-61). The build validates each map with a Zod schema and fails on a malformed file (R-NF-18).
3. **Without JS,** the page is complete. The server-rendered SVG shows:
   - the art layers, the grid, the border, the spheres, the corridors, the direct lanes from the anchor with warp-5 times, the system markers and labels, and the off-sector pointers;
   - a system list with links to each location entry, and a warp-5 travel table.

   Every system marker is an `<a>` to its location page (R-F-62).
4. **With JS,** the module adds (R-F-63):
   - pan and zoom (drag, wheel, buttons, keyboard);
   - selecting a system, which shows its summary and the time to every other system;
   - a speed selector covering impulse and warp 1 to 9, which updates every time on the map and in the tables;
   - a multi-stop route tool (shift-click to add stops), corridor-aware (R-F-65).

   Corridor pulses are a CSS animation, and they stop under `prefers-reduced-motion`.
5. **Travel maths.** Times use the setting's formula, v = w^(10/3) c, over open space. Impulse is 0.25 c, which is general Star Trek knowledge, not a sourcebook figure. Corridors: amended 2026-12-10 (GM decision: the model is the canonical basis for travel times, corridors included). When a corridor carries `speed_factor`, routing (`src/lib/routes.ts`, shared by build and client) scores paths in open-space-equivalent light-years: corridor runs count length / factor. The fastest path is then the same at every speed, and an equivalent distance retimes like a plain one.
6. **Location pages** whose entry appears on a map get a "View on the sector map" link (R-F-64).

The vault decides what players see; the upstream-sanitization boundary in `00-overview.md` holds. The publisher renders whatever the JSON contains and makes no reveal decisions.

## Why SVG and not three.js or canvas

- **No JS needed to read it.** A server-rendered SVG satisfies R-NF-01 without a fallback image. A WebGL canvas is blank without JS.
- **Accessibility.** SVG text is real text and SVG links are focusable, so keyboard and screen-reader support come mostly for free. A canvas needs a parallel DOM.
- **Weight and dependencies.** The enhancement is a few KB of TypeScript. three.js would add about 150 KB and a dependency to audit (R-NF-11).
- **The map is flat.** The sector model is a z=0 plane by decision on the vault side, so the 3D camera tilt three.js would bring is decoration only.

## Consequences

- `04-design.md`'s "no interactive widgets in v1" constraint is relaxed for this one page. Its keyboard requirement applies in full.
- `02-architecture.md`'s exclusion of a client-side framework still holds: there is one Astro-processed `<script>` module, bundled as an external file, so no inline script ever reaches the CSP.
- Map colours (faction tints, star colours) are data from the JSON, not hex literals in code, so ADR-0004 holds. Chrome colours for the map come from new `--map-*` tokens in `theme.css`.
- A fork of the publisher can ship its own `*.map.json` files. The schema is generic: systems, lanes, corridors, regions and pointers in light-years.

## Alternatives rejected

- **three.js scene** (the vault-side plan's first sketch): needs JS to render anything, is heavy, and its 3D buys little on a flat model.
- **Static image only** (the chart `.webp`): no speed selection or exploration, which is the point of the feature. The chart is still linked from the page for printing.
- **Fetching the JSON at runtime:** needs JS to show anything. Rendering at build time keeps the page readable without it.

## Open items

- Whether the map gets a top-level nav entry. For now it is reached from the Encyclopedia landing and from location pages, which leaves R-F-40 unchanged.
