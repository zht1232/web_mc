// Extracts village structure templates (NBT) from the user's own Minecraft 26.2 client jar
// into public/mc/structures/ and writes an index the runtime loader can fetch.
// The generated tree is gitignored, like every other asset under public/mc.
//
//   node scripts/build-structures.mjs
//   MC_JAR=path/to/client.jar node scripts/build-structures.mjs
//
// The jar is read with a minimal zip reader (central directory + zlib inflateRawSync) so the
// script has no dependencies. Structure NBTs are themselves gzipped; they are copied verbatim.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const JAR = process.env.MC_JAR || path.resolve(root, '../_src/thirdparty/thirdparty/client-26.2.jar');
const OUT = path.join(root, 'public/mc/structures');
/** Prefix inside the jar. Only the plains village pack is used by the generator so far. */
const PREFIX = 'data/minecraft/structure/village/plains/';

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
  const entries = [];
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
    entries.push({ name, method, compSize, data: buf.subarray(dataOff, dataOff + compSize) });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function unzip(entry) {
  if (entry.method === 0) return entry.data;
  if (entry.method === 8) return zlib.inflateRawSync(entry.data);
  throw new Error(`unsupported zip method ${entry.method} for ${entry.name}`);
}

/** Groups the runtime loads. Houses exclude farms, pens, meeting points, accessories and the
 *  abandoned (zombie) variants. */
function groupOf(name) {
  const base = name.slice(name.lastIndexOf('/') + 1, -4);
  if (name.includes('/zombie/')) return null;
  if (base.includes('animal_pen')) return 'pens';
  if (base.includes('farm')) return 'farms';
  if (base.includes('lamp')) return 'lamps';
  if (base.startsWith('plains_meeting_point') || base.startsWith('plains_accessory')) return null;
  if (name.includes('/houses/')) return 'houses';
  return null;
}

function main() {
  if (!fs.existsSync(JAR)) throw new Error('client jar not found: ' + JAR + ' (set MC_JAR)');
  const entries = readZipEntries(JAR).filter((e) => e.name.startsWith(PREFIX) && e.name.endsWith('.nbt'));
  if (!entries.length) throw new Error('no structure NBT files under ' + PREFIX + ' in ' + JAR);

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  const groups = { houses: [], farms: [], pens: [], lamps: [] };
  let copied = 0;
  let bytes = 0;
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = entry.name.slice('data/minecraft/structure/'.length); // village/plains/...
    const dest = path.join(OUT, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const data = unzip(entry);
    fs.writeFileSync(dest, data);
    copied++;
    bytes += data.length;
    const group = groupOf(rel);
    if (group) groups[group].push(rel.slice(0, -4)); // without .nbt
  }
  const index = { version: '26.2', prefix: 'village/plains', groups };
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1));
  console.log(`structures: ${copied} files (${(bytes / 1024).toFixed(0)} KB), `
    + `houses=${groups.houses.length} farms=${groups.farms.length} `
    + `pens=${groups.pens.length} lamps=${groups.lamps.length}`);
}

main();
