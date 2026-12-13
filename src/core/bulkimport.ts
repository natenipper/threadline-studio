/**
 * Import many pattern files at once: loose files, folders and zip bundles.
 * A designer's bundle has each design in many formats (QLI, DXF, SVG, PLT,
 * HQF, IQP, ...); we keep one pattern per design, from the best format we read.
 */
import { simplify, vec, type Polyline } from './geometry';
import { importByName } from './importers';
import { normalizePattern, type Pattern } from './patterns';
import { isZip, readZip } from './zip';

export interface InFile {
  name: string;
  data: Uint8Array;
}

export interface BulkResult {
  patterns: Pattern[];
  skipped: { name: string; reason: string }[];
}

/** Formats we read, best first. */
const ORDER = ['qli', 'dxf', 'svg', 'plt', 'hpgl', 'hgl'];
/** Formats we know about but cannot read (named in the summary only when a design has nothing better). */
const KNOWN = ['hqf', 'iqp', 'bqm', 'cqp', 'pat', 'ssd', '4qb', 'gpf', 'csq', 'qcc', 'wmf', 'dwg'];

const ext = (n: string) => (n.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '');
const base = (n: string) => n.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');

export function prettyName(n: string) {
  const s = base(n).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Pattern';
}

/** Smaller paths for storage: drop points closer than ~1/1000 of the pattern to the line, round. */
export function compactPaths(paths: Polyline[]): Polyline[] {
  const r = (v: number) => Math.round(v * 1e4) / 1e4;
  return paths.map((l) => simplify(l, 0.0006).map((p) => vec(r(p.x), r(p.y)))).filter((l) => l.length >= 2);
}

async function expand(files: InFile[], depth = 0): Promise<InFile[]> {
  const out: InFile[] = [];
  for (const f of files) {
    const nm = f.name.split(/[\\/]/).pop() ?? '';
    if (f.name.includes('__MACOSX') || nm.startsWith('.')) continue;
    if (isZip(f.data)) {
      if (depth < 3) out.push(...(await expand(await readZip(f.data), depth + 1)));
    } else out.push(f);
  }
  return out;
}

export async function importMany(files: InFile[], existingNames: string[] = []): Promise<BulkResult> {
  const all = await expand(files);
  const groups = new Map<string, InFile[]>();
  for (const f of all) {
    const e = ext(f.name);
    if (!ORDER.includes(e) && !KNOWN.includes(e)) continue; // previews, PDFs, readme files ...
    const key = base(f.name).toLowerCase().trim();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(f);
  }
  const have = new Set(existingNames.map((n) => n.toLowerCase()));
  const result: BulkResult = { patterns: [], skipped: [] };
  const dec = new TextDecoder('latin1');
  for (const list of groups.values()) {
    const name = prettyName(list[0].name);
    if (have.has(name.toLowerCase())) {
      result.skipped.push({ name, reason: 'already in My designs' });
      continue;
    }
    const readable = list.filter((f) => ORDER.includes(ext(f.name))).sort((a, b) => ORDER.indexOf(ext(a.name)) - ORDER.indexOf(ext(b.name)));
    let reason = readable.length ? '' : `only in formats this app can't read (${[...new Set(list.map((f) => '.' + ext(f.name)))].join(', ')})`;
    let done = false;
    for (const f of readable) {
      try {
        const paths = importByName(f.name, dec.decode(f.data));
        const p = normalizePattern(paths, name, f.name.split(/[\\/]/).pop());
        p.paths = compactPaths(p.paths);
        if (!p.paths.length) throw new Error('no stitch lines');
        p.category = 'Imported';
        result.patterns.push(p);
        have.add(name.toLowerCase());
        done = true;
        break;
      } catch (e) {
        reason = (e as Error).message;
      }
    }
    if (!done) result.skipped.push({ name, reason });
  }
  return result;
}
