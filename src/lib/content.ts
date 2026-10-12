/**
 * Build-time content helpers that Astro's content collection API doesn't cover:
 *  - Season-meta files (_season.md) are loaded outside of collections.
 *  - PDF handouts are listed from the manifest written by `npm run sync`.
 *  - Episode IDs are extracted from handout paths.
 *
 * All paths are resolved relative to the Astro project root rather than this
 * file's path. Astro bundles src/lib modules into dist/.prerender/chunks/
 * during build, so `import.meta.url` doesn't point back to src/ there.
 * process.cwd() is the project root throughout `npm run build` (same
 * convention as link-index.ts).
 */

import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import matter from 'gray-matter';

const contentRoot = resolve(process.cwd(), 'src/content');
const episodesRoot = resolve(contentRoot, 'episodes');
const pdfManifestPath = resolve(contentRoot, 'handouts', '_pdf-handouts.json');

export interface SeasonMeta {
  season: string;       // canonical form, e.g. "S00"
  displayName: string;  // e.g. "Pilot" or fallback "Season 00"
}

/**
 * Loads _season.md for a given season code. Falls back to a default
 * displayName if the file or the field is absent (R-F-16).
 */
export async function loadSeason(season: string): Promise<SeasonMeta> {
  const fallback = `Season ${season.replace(/^S/, '')}`;
  const seasonFile = resolve(episodesRoot, season, '_season.md');
  if (!existsSync(seasonFile)) {
    return { season, displayName: fallback };
  }
  const raw = await readFile(seasonFile, 'utf8');
  const { data } = matter(raw);
  const displayName = typeof data.displayName === 'string' ? data.displayName : fallback;
  return { season, displayName };
}

/**
 * Lists all seasons present in src/content/episodes/ by looking for S##
 * directories. Each result includes the resolved display name.
 */
export async function listSeasons(): Promise<SeasonMeta[]> {
  if (!existsSync(episodesRoot)) return [];
  const entries = await readdir(episodesRoot, { withFileTypes: true });
  const seasons = entries
    .filter((e) => e.isDirectory() && /^S\d{2}$/.test(e.name))
    .map((e) => e.name)
    .sort();
  return Promise.all(seasons.map(loadSeason));
}

export interface PdfHandout {
  episode: string;     // e.g. "S00E01"
  filename: string;    // e.g. "briefing-packet.pdf"; served at /_assets/<filename>
  size: number;        // bytes
}

/**
 * Lists PDF handouts, optionally scoped to a single episode (R-F-31).
 * Sync flattens PDFs into public/_assets/, so the episode association comes
 * from the manifest sync writes. Returns an empty array if it is missing.
 */
export async function listPdfHandouts(episode?: string): Promise<PdfHandout[]> {
  if (!existsSync(pdfManifestPath)) return [];
  const all = JSON.parse(await readFile(pdfManifestPath, 'utf8')) as PdfHandout[];
  return episode ? all.filter((p) => p.episode === episode) : all;
}

/**
 * Extracts the S##E## episode code from a handout's content collection ID.
 * Handout IDs look like "S00E01/captains-log"; this returns "S00E01" or null.
 */
export function episodeFromHandoutId(id: string): string | null {
  const m = id.match(/^(S\d{2}E\d{2})\//);
  return m ? (m[1] ?? null) : null;
}
