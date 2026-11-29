// Extracts the structure templates needed by the jigsaw structure generator from the user's own
// Minecraft 26.2 client jar into public/mc/structures/, plus the biome tags the structures gate on.
//
//   node scripts/build-structures.mjs
//   MC_JAR=path/to/client.jar node scripts/build-structures.mjs
//
// The jar is read with a minimal zip reader (central directory + zlib inflateRawSync) so the
// script has no dependencies. Starting from every supported jigsaw structure's start_pool, the
// script walks template pools recursively: pool JSON elements -> template NBT -> jigsaw block
// `pool` references -> child pools. This mirrors the runtime jigsaw BFS, so the extracted pack
// always contains every template a reachable pool can ask for. NBTs are gzipped in the jar and
// copied verbatim. The generated tree is gitignored, like every other asset under public/mc.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const JAR = process.env.MC_JAR || path.resolve(root, '../_src/thirdparty/thirdparty/client-26.2.jar');
const OUT = path.join(root, 'public/mc/structures');

/**
 * Overworld jigsaw structure families wired into worldgen. Ancient cities/trial chambers are
 * still excluded: both rely on underground cave carving (deep dark / encapsulate) that this
 * port does not generate yet. Nether/End families (bastion) have no dimension yet.
 */
const SUPPORTED_POOL_PREFIXES = [
  'minecraft:village/',
  'minecraft:pillager_outpost/',
  'minecraft:trail_ruins/',
];

/** Non-jigsaw structures whose templates are placed directly by dedicated generators. */
const SHIPWRECK_TEMPLATES = [
  'shipwreck/with_mast',
  'shipwreck/upsidedown_full', 'shipwreck/upsidedown_fronthalf', 'shipwreck/upsidedown_backhalf',
  'shipwreck/sideways_full', 'shipwreck/sideways_fronthalf', 'shipwreck/sideways_backhalf',
  'shipwreck/rightsideup_full', 'shipwreck/rightsideup_fronthalf', 'shipwreck/rightsideup_backhalf',
  'shipwreck/with_mast_degraded',
  'shipwreck/upsidedown_full_degraded', 'shipwreck/upsidedown_fronthalf_degraded',
  'shipwreck/upsidedown_backhalf_degraded',
  'shipwreck/sideways_full_degraded', 'shipwreck/sideways_fronthalf_degraded',
  'shipwreck/sideways_backhalf_degraded',
  'shipwreck/rightsideup_full_degraded', 'shipwreck/rightsideup_fronthalf_degraded',
  'shipwreck/rightsideup_backhalf_degraded',
];
const OCEAN_RUIN_TEMPLATES = [
  ...['warm_1', 'warm_2', 'warm_3', 'warm_4', 'warm_5', 'warm_6', 'warm_7', 'warm_8'].map((n) => `underwater_ruin/${n}`),
  ...['brick_1', 'brick_2', 'brick_3', 'brick_4', 'brick_5', 'brick_6', 'brick_7', 'brick_8'].map((n) => `underwater_ruin/${n}`),
  ...['cracked_1', 'cracked_2', 'cracked_3', 'cracked_4', 'cracked_5', 'cracked_6', 'cracked_7', 'cracked_8'].map((n) => `underwater_ruin/${n}`),
  ...['mossy_1', 'mossy_2', 'mossy_3', 'mossy_4', 'mossy_5', 'mossy_6', 'mossy_7', 'mossy_8'].map((n) => `underwater_ruin/${n}`),
  ...['big_brick_1', 'big_brick_2', 'big_brick_3', 'big_brick_8'].map((n) => `underwater_ruin/${n}`),
  ...['big_mossy_1', 'big_mossy_2', 'big_mossy_3', 'big_mossy_8'].map((n) => `underwater_ruin/${n}`),
  ...['big_cracked_1', 'big_cracked_2', 'big_cracked_3', 'big_cracked_8'].map((n) => `underwater_ruin/${n}`),
  ...['big_warm_4', 'big_warm_5', 'big_warm_6', 'big_warm_7'].map((n) => `underwater_ruin/${n}`),
];
const LEGACY_TEMPLATES = {
  'minecraft:igloo': ['igloo/top', 'igloo/middle', 'igloo/bottom'],
  'minecraft:shipwreck': SHIPWRECK_TEMPLATES,
  'minecraft:shipwreck_beached': SHIPWRECK_TEMPLATES,
  'minecraft:ocean_ruin': OCEAN_RUIN_TEMPLATES,
};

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

/** Minimal NBT reader: enough to walk template `blocks` and read each jigsaw's `pool`. */
function parseNbt(buf) {
  let off = 0;
  const i16 = () => { const v = buf.readInt16BE(off); off += 2; return v; };
  const i32 = () => { const v = buf.readInt32BE(off); off += 4; return v; };
  const str = () => {
    const n = buf.readUInt16BE(off); off += 2;
    const s = buf.toString('utf8', off, off + n); off += n;
    return s;
  };
  const payload = (type) => {
    switch (type) {
      case 0: return null;
      case 1: return buf[off++];
      case 2: return i16();
      case 3: return i32();
      case 4: { const v = buf.readBigInt64BE(off); off += 8; return v; }
      case 5: { const v = buf.readFloatBE(off); off += 4; return v; }
      case 6: { const v = buf.readDoubleBE(off); off += 8; return v; }
      case 7: { const n = i32(); off += n; return null; }
      case 8: return str();
      case 9: {
        const elementType = buf[off++];
        const n = i32();
        const out = [];
        for (let i = 0; i < n; i++) out.push(payload(elementType));
        return out;
      }
      case 10: {
        const out = {};
        for (;;) {
          const t = buf[off++];
          if (t === 0) break;
          const name = str();
          out[name] = payload(t);
        }
        return out;
      }
      case 11: { const n = i32(); off += n * 4; return null; }
      case 12: { const n = i32(); off += n * 8; return null; }
      default: throw new Error('unknown NBT tag type ' + type);
    }
  };
  const type = buf[off++];
  if (type === 0) return {};
  str(); // root name
  return payload(type);
}

/** Every template location a pool element references (list elements recurse). */
function elementLocations(element, out) {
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

function bare(id) { return String(id).replace(/^minecraft:/, ''); }

function main() {
  if (!fs.existsSync(JAR)) throw new Error('client jar not found: ' + JAR + ' (set MC_JAR)');
  const entries = readZipEntries(JAR);

  // 1. supported jigsaw structures: start pools + biome gates (from the data pack itself)
  const startPools = new Set();
  const legacyTemplates = new Set();
  const biomeTags = {};
  let structures = 0;
  for (const [name, entry] of entries) {
    if (!/^data\/minecraft\/worldgen\/structure\/.+\.json$/.test(name)) continue;
    const structure = JSON.parse(unzip(entry).toString('utf8'));
    if (structure.type === 'minecraft:jigsaw') {
      const startPool = String(structure.start_pool ?? '');
      if (!SUPPORTED_POOL_PREFIXES.some((prefix) => startPool.startsWith(prefix))) continue;
      structures++;
      startPools.add(bare(startPool));
    } else if (LEGACY_TEMPLATES[structure.type]) {
      structures++;
      for (const rel of LEGACY_TEMPLATES[structure.type]) legacyTemplates.add(rel);
    } else {
      continue;
    }
    const tag = structure.biomes;
    if (typeof tag === 'string' && tag.startsWith('#')) biomeTags[tag] = resolveBiomeTag(tag, entries);
  }
  if (!startPools.size && !legacyTemplates.size) {
    throw new Error('no supported structures found in the jar');
  }

  // 2. walk pools -> templates -> jigsaw child pools until the closure is complete
  const locations = new Set(legacyTemplates);
  const templatesSeen = new Set();
  const poolsSeen = new Set();
  const missingPools = [];
  const missingTemplates = [];
  const poolQueue = [...startPools];

  const collectPool = (poolId) => {
    const id = bare(poolId);
    if (!id || poolsSeen.has(id)) return;
    poolsSeen.add(id);
    const entry = entries.get(`data/minecraft/worldgen/template_pool/${id}.json`);
    if (!entry) { missingPools.push(id); return; }
    const pool = JSON.parse(unzip(entry).toString('utf8'));
    for (const raw of pool.elements ?? []) elementLocations(raw.element ?? raw, locations);
    if (typeof pool.fallback === 'string') poolQueue.push(pool.fallback);
  };

  // Child pool ids live inside the templates' jigsaw block NBT, so scan each new template.
  const scanTemplatePools = (rel) => {
    if (templatesSeen.has(rel)) return;
    templatesSeen.add(rel);
    const entry = entries.get(`data/minecraft/structure/${rel}.nbt`);
    if (!entry) { missingTemplates.push(rel); return; }
    let tag;
    try {
      // The jar entry is the gzipped .nbt payload; parseNbt wants the raw NBT stream.
      tag = parseNbt(zlib.gunzipSync(unzip(entry)));
    } catch (err) {
      console.log(`  NBT parse failed: ${rel}: ${err.message}`);
      return;
    }
    for (const block of tag.blocks ?? []) {
      const nbt = block?.nbt;
      if (nbt && typeof nbt.pool === 'string') poolQueue.push(nbt.pool);
    }
  };

  while (poolQueue.length) {
    collectPool(poolQueue.shift());
    const added = [...locations].filter((loc) => !templatesSeen.has(loc));
    for (const rel of added) scanTemplatePools(rel);
  }

  // 3. copy the NBT files
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  let bytes = 0;
  const templates = [...locations].filter((n) => !missingTemplates.includes(n)).sort();
  for (const rel of templates) {
    const entry = entries.get(`data/minecraft/structure/${rel}.nbt`);
    const dest = path.join(OUT, `${rel}.nbt`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const data = unzip(entry);
    fs.writeFileSync(dest, data);
    bytes += data.length;
  }
  const index = { version: '26.2', templates, biomeTags };
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index));
  console.log(`structures: ${structures} supported, ${poolsSeen.size} pools, `
    + `${templates.length} templates (${(bytes / 1024).toFixed(0)} KB)`);
  if (missingPools.length) console.log(`  missing pools: ${missingPools.slice(0, 10).join(', ')}`);
  if (missingTemplates.length) console.log(`  missing templates: ${missingTemplates.slice(0, 10).join(', ')}`);
  for (const [tag, biomes] of Object.entries(biomeTags)) console.log(`  ${tag}: ${biomes.length} biomes`);
}

main();
