#!/usr/bin/env tsx
/**
 * NATG sync: copies supported files from the source vault into src/content/.
 * Implements R-F-01 through R-F-06. See specs/01-requirements.md.
 */
import { readdir, stat, mkdir, rm, copyFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../natg.config.ts';

// R-F-03: supported file types.
const SUPPORTED_EXTENSIONS = new Set([
  '.md',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg',
  '.pdf',
  '.json', // only images/maps/*.map.json (R-F-60); see isMapDataPath
]);

// Asset extensions are mirrored to public/_assets/ for direct serving (R-F-02).
const ASSET_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf', '.json',
]);

// R-F-04: known top-level folders. Anything else triggers a warning.
const COLLECTION_FOLDERS = new Set([
  'characters', 'factions', 'locations', 'npcs',
  'starships', 'timelines', 'handouts', 'episodes',
]);
const ASSET_FOLDERS = new Set(['images']);
const KNOWN_TOP_LEVEL = new Set([...COLLECTION_FOLDERS, ...ASSET_FOLDERS]);

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const destDir = resolve(repoRoot, 'src', 'content');
const assetsDir = resolve(repoRoot, 'public', '_assets');
// Astro caches rendered markdown (data-store.json) and content-collection
// types under these paths. When sync replaces every file under src/content/,
// Astro doesn't always invalidate them — stale cache hits silently suppress
// remark-plugin warnings (notably wikilink warnings) on the next build.
// Clearing both at sync time guarantees the next build sees the new content.
const astroProjectCache = resolve(repoRoot, '.astro');
const astroDataCache = resolve(repoRoot, 'node_modules', '.astro');

interface SyncCounts {
  copied: number;
  skipped: number;
  contentBytes: number;
  assetBytes: number;
  assetsCopied: number;
  assetCollisions: number;
}

// Tracks which basenames have already landed in public/_assets/ so we can
// warn on collisions (e.g. two PDFs named the same in different episodes).
const seenAssetBasenames = new Map<string, string>();

// PDFs under handouts/S##E##/ lose their episode folder when flattened into
// public/_assets/. Record the association here and write it to a manifest
// that src/lib/content.ts#listPdfHandouts reads (R-F-31).
interface PdfHandoutRecord {
  episode: string;
  filename: string;
  size: number;
}
const pdfHandouts: PdfHandoutRecord[] = [];
const pdfManifestPath = resolve(destDir, 'handouts', '_pdf-handouts.json');

async function main(): Promise<void> {
  const started = Date.now();
  const source = config.sourcePath;

  console.log('NATG sync');
  console.log(`  source: ${source}`);
  console.log(`  dest:   ${destDir}`);
  console.log('');

  if (!existsSync(source)) {
    console.error(`Error: source folder does not exist: ${source}`);
    console.error('Set NATG_SOURCE to point at your vault, or ensure fixtures/natg-vault/ is present.');
    process.exit(1);
  }

  await rm(destDir, { recursive: true, force: true });
  await mkdir(destDir, { recursive: true });
  await rm(assetsDir, { recursive: true, force: true });
  await mkdir(assetsDir, { recursive: true });
  await rm(astroProjectCache, { recursive: true, force: true });
  await rm(astroDataCache, { recursive: true, force: true });
  seenAssetBasenames.clear();
  pdfHandouts.length = 0;

  // Warn about unknown top-level folders (R-F-04).
  const topLevel = await readdir(source, { withFileTypes: true });
  for (const entry of topLevel) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    if (!KNOWN_TOP_LEVEL.has(entry.name)) {
      console.warn(`  warn: unknown top-level folder '${entry.name}/' (copied, but not a recognized collection)`);
    }
  }

  const counts: SyncCounts = {
    copied: 0,
    skipped: 0,
    contentBytes: 0,
    assetBytes: 0,
    assetsCopied: 0,
    assetCollisions: 0,
  };
  await walk(source, source, counts);
  await writePdfManifest();

  const elapsed = Date.now() - started;
  console.log('');
  console.log(`  Wrote ${counts.copied} files to src/content/ (${formatBytes(counts.contentBytes)})`);
  console.log(`  Mirrored ${counts.assetsCopied} assets to public/_assets/ (${formatBytes(counts.assetBytes)})`);
  if (counts.assetCollisions > 0) {
    console.log(`  ${counts.assetCollisions} asset filename collision(s) — see warnings above`);
  }
  if (counts.skipped > 0) {
    console.log(`  Skipped ${counts.skipped} files per R-F-05`);
  }
  console.log(`  Done in ${elapsed}ms.`);
}

async function walk(root: string, current: string, counts: SyncCounts): Promise<void> {
  const entries = await readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = join(current, entry.name);
    const relPath = relative(root, srcPath);

    if (entry.isDirectory()) {
      // Skip hidden and underscore-prefixed directories outright.
      // (Files inside them won't be reached; there are no whitelisted
      // underscore-prefixed *directories* at present.)
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
      await walk(root, srcPath, counts);
      continue;
    }

    if (!entry.isFile()) continue;

    if (shouldSkipFile(entry.name, relPath)) {
      counts.skipped++;
      continue;
    }

    if (extname(entry.name).toLowerCase() === '.json' && !isMapDataPath(relPath)) {
      counts.skipped++;
      continue;
    }

    if (!SUPPORTED_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      counts.skipped++;
      continue;
    }

    const ext = extname(entry.name).toLowerCase();
    const isAsset = ASSET_EXTENSIONS.has(ext);

    // Assets land in public/_assets/ only (flat, by basename). Markdown lands
    // in src/content/ only. Two destinations, by type — no duplication.
    // R-F-02 / ADR-0002 (filename-first resolution → flat URL space).
    if (isAsset) {
      const previous = seenAssetBasenames.get(entry.name);
      if (previous && previous !== relPath) {
        console.warn(
          `  warn: asset filename collision '${entry.name}' — '${previous}' overwritten by '${relPath}'`,
        );
        counts.assetCollisions++;
      }
      seenAssetBasenames.set(entry.name, relPath);
      await copyFile(srcPath, join(assetsDir, entry.name));
      const s = await stat(srcPath);
      counts.assetBytes += s.size;
      counts.assetsCopied++;
      const episode = handoutEpisode(relPath);
      if (ext === '.pdf' && episode) {
        pdfHandouts.push({ episode, filename: entry.name, size: s.size });
      }
    } else {
      const destPath = join(destDir, relPath);
      await mkdir(dirname(destPath), { recursive: true });
      await copyFile(srcPath, destPath);
      const s = await stat(srcPath);
      counts.contentBytes += s.size;
      counts.copied++;
    }
  }
}

/**
 * R-F-05 skip rules applied at the file level.
 *  - CLAUDE.md at any depth: skipped.
 *  - Files starting with '.' : skipped.
 *  - Files starting with '_' : skipped, except episodes/S##/_season.md.
 */
function shouldSkipFile(filename: string, relPath: string): boolean {
  if (filename === 'CLAUDE.md') return true;
  if (filename.startsWith('.')) return true;
  if (filename.startsWith('_')) {
    if (filename === '_season.md' && isSeasonMetaPath(relPath)) return false;
    return true;
  }
  return false;
}

function isSeasonMetaPath(relPath: string): boolean {
  // Normalize separators for cross-platform match.
  const normalized = relPath.split(/[\\/]/).join('/');
  return /^episodes\/S\d{2}\/_season\.md$/.test(normalized);
}

/** Sector-map data is the only JSON sync accepts: images/maps/<id>.map.json (R-F-60, ADR-0006). */
function isMapDataPath(relPath: string): boolean {
  const normalized = relPath.split(/[\\/]/).join('/');
  return /^images\/maps\/[a-z0-9-]+\.map\.json$/.test(normalized);
}

/** Returns S##E## for a file directly inside handouts/S##E##/, else null. */
function handoutEpisode(relPath: string): string | null {
  const normalized = relPath.split(/[\\/]/).join('/');
  const m = normalized.match(/^handouts\/(S\d{2}E\d{2})\/[^/]+$/);
  return m ? (m[1] ?? null) : null;
}

async function writePdfManifest(): Promise<void> {
  pdfHandouts.sort((a, b) =>
    a.episode === b.episode ? a.filename.localeCompare(b.filename) : a.episode.localeCompare(b.episode),
  );
  await mkdir(dirname(pdfManifestPath), { recursive: true });
  await writeFile(pdfManifestPath, JSON.stringify(pdfHandouts, null, 2) + '\n');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

main().catch((err) => {
  console.error('Sync failed:');
  console.error(err);
  process.exit(1);
});
