// Extracts the structure templates needed by the jigsaw village generator from the user's own
// Minecraft 26.2 client jar into public/mc/structures/, plus the biome tags the village
// structures gate on.
//
//   node scripts/build-structures.mjs
//   MC_JAR=path/to/client.jar node scripts/build-structures.mjs
//
// The jar is read with a minimal zip reader (central directory + zlib inflateRawSync) so the
// script has no dependencies. The template set is derived from the jar's own
// data/minecraft/worldgen/template_pool/village/**/*.json (every element location), so the
// runtime index always matches the data pack. Structure NBTs are themselves gzipped and are
// copied verbatim. The generated tree is gitignored, like every other asset under public/mc.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const JAR = process.env.MC_JAR || path.resolve(root, '../_src/thirdparty/thirdparty/client-26.2.jar');
const OUT = path.join(root, 'public/mc/structures');
/** Only the village packs are wired into worldgen so far. */
const VILLAGE_POOL_PREFIX = 'minecraft:village/';

function readZipEntries(file) {
  const buf = fs.readFileSync(file);
  // EOCD: signature 0x06054b50, scanned backwards (comment length up to 65535).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file (no EOCD): ' + file);
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('bad central directory at ' + off);
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('bad local header for ' + name);
    const dataOff = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
    entries.set(name, { method, data: buf.subarray(dataOff, dataOff + compSize) });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function unzip(entry) {
  if (entry.method === 0) return entry.data;
  if (entry.method === 8) return zlib.inflateRawSync(entry.data);
  throw new Error(`unsupported zip method ${entry.method}`);
}

function readJson(entries, name) {
  const entry = entries.get(name);
  if (!entry) throw new Error('missing in jar: ' + name);
  return JSON.parse(unzip(entry).toString('utf8'));
}

/** Every template location a pool element references (list elements recurse). */
function elementLocations(element, out) {
  const type = element?.element_type ?? '';
  if (typeof element?.location === 'string') out.add(element.location.replace(/^minecraft:/, ''));
  if (Array.isArray(element?.elements)) {
    for (const child of element.elements) elementLocations(child.element ?? child, out);
  }
}

/** Resolves a biome tag (values may reference other tags) into a flat biome id list. */
function resolveBiomeTag(tagId, entries, seen = new Set()) {
  const name = tagId.replace(/^#?minecraft:/, '');
  const file = `data/minecraft/tags/worldgen/biome/${name}.json`;
  if (seen.has(file)) return [];
  seen.add(file);
  const json = readJson(entries, file);
  const out = [];
  for (const value of json.values ?? []) {
    if (typeof value !== 'string') continue;
    if (value.startsWith('#')) out.push(...resolveBiomeTag(value, entries, seen));
    else out.push(value);
  }
  return out;
}

function main() {
  if (!fs.existsSync(JAR)) throw new Error('client jar not found: ' + JAR + ' (set MC_JAR)');
  const entries = readZipEntries(JAR);

  // 1. template locations from every village template pool in the jar's data pack
  const locations = new Set();
  let pools = 0;
  for (const [name, entry] of entries) {
    const m = /^data\/minecraft\/worldgen\/template_pool\/(.+)\.json$/.exec(name);
    if (!m || !(`minecraft:${m[1]}`.startsWith(VILLAGE_POOL_PREFIX))) continue;
    const pool = JSON.parse(unzip(entry).toString('utf8'));
    pools++;
    for (const element of pool.elements ?? []) elementLocations(element.element ?? element, locations);
  }
  if (!locations.size) throw new Error('no village template locations found in the jar');

  // 2. biome gates of the village structures
  const biomeTags = {};
  let structures = 0;
  for (const [name, entry] of entries) {
    const m = /^data\/minecraft\/worldgen\/structure\/(.+)\.json$/.exec(name);
    if (!m) continue;
    const structure = JSON.parse(unzip(entry).toString('utf8'));
    if (structure.type !== 'minecraft:jigsaw') continue;
    if (!String(structure.start_pool ?? '').startsWith(VILLAGE_POOL_PREFIX)) continue;
    structures++;
    const tag = structure.biomes;
    if (typeof tag === 'string' && tag.startsWith('#')) biomeTags[tag] = resolveBiomeTag(tag, entries);
  }

  // 3. copy the NBT files
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  let bytes = 0;
  const missing = [];
  const templates = [...locations].sort();
  for (const rel of templates) {
    const jarName = `data/minecraft/structure/${rel}.nbt`;
    const entry = entries.get(jarName);
    if (!entry) { missing.push(rel); continue; }
    const dest = path.join(OUT, `${rel}.nbt`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const data = unzip(entry);
    fs.writeFileSync(dest, data);
    bytes += data.length;
  }
  const present = templates.filter((n) => !missing.includes(n));
  const index = { version: '26.2', templates: present, biomeTags };
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index));
  console.log(`structures: ${pools} pools, ${structures} biome-gated structures, `
    + `${present.length} templates (${(bytes / 1024).toFixed(0)} KB), `
    + `missing=${missing.length ? missing.join(',') : 0}`);
  for (const [tag, biomes] of Object.entries(biomeTags)) console.log(`  ${tag}: ${biomes.length} biomes`);
}

main();
