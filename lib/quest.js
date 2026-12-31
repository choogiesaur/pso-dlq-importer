// Build a correctly encrypted Episode I & II (GPOE8P) download-quest save from
// a quest's .bin and .dat (or a bundled .qst), and the pieces to parse a .qst.
//
// Ported from pso-utils/quest_util/import_quest.py. The on-card format and the
// ciphers are from zeroz41/pso-decomp. A download quest is two card files: the
// even index holds the .bin (script + quest header), the odd holds the .dat
// (map + enemy layout), each encrypted with the player's serial.

import { PSOV2Encryption, ShuffleTables } from "./encryption.js";
import { crc32 } from "./binary.js";
import { prsCompress, prsDecompress, sniffCompressed } from "./prs.js";
import { decodeMarked, encodeMarked } from "./text.js";

export const BLOCK = 0x2000;
export const CARD_HEADER = 0x2048;
export const BANNER_BYTES = 96 * 32 * 2; // RGB5A3 96x32
export const ICON_BYTES = 32 * 32 * 2; // RGB5A3 32x32
export const QUEST_FIRST_INDEX = 4;
export const QUEST_INDEX_LIMIT = 95;

export const LANGUAGES = { japanese: 0, english: 1, german: 2, french: 3, spanish: 4 };

// Editable text fields in the GameCube (V3) quest-bin header (PSOQuestHeaderV3,
// newserv src/QuestScript.hh): fixed-size MARKED strings before the quest code.
const META_FIELDS = {
  name: { off: 0x14, size: 0x20 },
  shortDescription: { off: 0x34, size: 0x80 },
  longDescription: { off: 0xb4, size: 0x120 },
};
const HEADER_END = 0x1d4; // end of long_description = start of a full V3 header's body

// ---------------------------------------------------------------- ciphers
// Each pass runs a fresh keystream (PSOV2Encryption) seeded with the given
// value, matching import_quest.py's one-shot Rng(seed) per call.

function rand32() {
  const a = new Uint32Array(1);
  globalThis.crypto.getRandomValues(a);
  return a[0] >>> 0;
}

// data[i] = (next() - data[i]) mod 2^32 over big-endian words; self-inverse.
function applyRngCipher(bytes, seed) {
  const r = new PSOV2Encryption(seed >>> 0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = 0; o + 4 <= bytes.length; o += 4) {
    view.setUint32(o, (r.next() - view.getUint32(o, false)) >>> 0, false);
  }
}

// data[i] ^= next() over words in [start, start+len), either endianness.
function xorBuffer(bytes, seed, { bigEndian = true, start = 0, len = bytes.length - start } = {}) {
  const r = new PSOV2Encryption(seed >>> 0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = !bigEndian;
  for (let o = start; o + 4 <= start + len; o += 4) {
    view.setUint32(o, (view.getUint32(o, little) ^ r.next()) >>> 0, little);
  }
}

function shuffleBytes(bytes, seed, reverse) {
  const tables = new ShuffleTables(new PSOV2Encryption(seed >>> 0));
  return tables.shuffle(bytes, bytes.length, reverse);
}

function roundUp4(n) {
  return (n + 3) & ~3;
}

// ---------------------------------------------------------------- save build
// The QuestDownloadFile bytes: [decompressed_size LE][seed LE][PRS, crypted].
function buildInner(component, compressed) {
  let prs;
  let decSize;
  if (compressed) {
    prs = component;
    decSize = prsDecompress(component).length;
  } else {
    prs = prsCompress(component);
    decSize = component.length;
  }
  const padded = new Uint8Array(roundUp4(prs.length));
  padded.set(prs);
  const seed = rand32();
  xorBuffer(padded, seed, { bigEndian: false }); // crypt_data_be: little-endian XOR
  const inner = new Uint8Array(8 + padded.length);
  const dv = new DataView(inner.buffer);
  dv.setUint32(0, decSize, true);
  dv.setUint32(4, seed, true);
  inner.set(padded, 8);
  return inner;
}

// encrypt_download_data: [s0][crc32][inner], XORed with s0 then ciphered and
// shuffled with the serial. Returns { payload, size } (size before encryption).
function buildPayload(inner, serial) {
  const s0 = rand32();
  const size = roundUp4(8 + inner.length);
  const payload = new Uint8Array(size);
  const dv = new DataView(payload.buffer);
  dv.setUint32(0, s0, false);
  payload.set(inner, 8);
  dv.setUint32(4, crc32(payload), false); // CRC over the whole payload, crc field zeroed
  xorBuffer(payload, s0, { bigEndian: true, start: 4 });
  applyRngCipher(payload, serial);
  return { payload: shuffleBytes(payload, serial, false), size };
}

function asciiBytes(str, len) {
  const out = new Uint8Array(len);
  for (let i = 0; i < str.length && i < len; i++) {
    const c = str.charCodeAt(i);
    out[i] = c <= 0x7f ? c : 0x3f; // "replace" non-ASCII with '?'
  }
  return out;
}

// The game reads a whole quest file into a fixed buffer before decrypting it
// (TQuestListVM, QUEST_CARD_BUFFER_SIZE); a larger file overruns that buffer and
// crashes the download-quest scanner on the console. Keep the card file under it.
export const QUEST_CARD_BUFFER_SIZE = 0x20000;

function buildCardFile(payload, size, comment0, comment1, banner, icon) {
  const fileBytes = size + CARD_HEADER;
  if (fileBytes > QUEST_CARD_BUFFER_SIZE) {
    throw new Error(
      `quest file is ${fileBytes} bytes, over the console's ${QUEST_CARD_BUFFER_SIZE}-byte ` +
        `limit — it would crash the download-quest list. The quest is too large to import.`
    );
  }
  const header = new Uint8Array(CARD_HEADER);
  header.set(asciiBytes(comment0, 32), 0);
  header.set(asciiBytes(comment1, 32), 32);
  header.set(banner.subarray(0, BANNER_BYTES), 0x40);
  header.set(icon.subarray(0, ICON_BYTES), 0x1840);
  const dv = new DataView(header.buffer);
  dv.setInt32(0x2040, size, false);
  dv.setUint32(0x2044, 0, false);
  dv.setUint32(0x2044, crc32(header), false);
  const blocks = Math.ceil((size + CARD_HEADER) / BLOCK);
  const data = new Uint8Array(blocks * BLOCK);
  data.set(header, 0);
  data.set(payload, CARD_HEADER);
  return { data, blocks };
}

// The 0x40 directory entry + the card-file data = one .gci file.
function buildGci(name, data, blocks) {
  const ent = new Uint8Array(0x40).fill(0xff);
  const dv = new DataView(ent.buffer);
  ent.set(asciiBytes("GPOE", 4), 0);
  ent.set(asciiBytes("8P", 2), 4);
  ent[7] = 2; // banner format: RGB5A3
  ent.set(asciiBytes(name, 0x20), 8); // name, zero-padded to 0x20
  dv.setUint32(0x28, 0, false); // modification time (0 is fine)
  dv.setUint32(0x2c, 0x40, false); // image (banner/icon) offset
  dv.setUint16(0x30, 2, false); // icon 0: RGB5A3
  dv.setUint16(0x32, 3, false); // icon 0 speed
  ent[0x34] = 0x1c; // permissions, as the game writes them
  ent[0x35] = 0; // copy counter
  dv.setUint16(0x36, 0, false); // first block (assigned on import into a card)
  dv.setUint16(0x38, blocks, false);
  dv.setUint16(0x3a, 0xffff, false);
  dv.setUint32(0x3c, 0, false); // comment offset
  const out = new Uint8Array(0x40 + data.length);
  out.set(ent, 0);
  out.set(data, 0x40);
  return out;
}

function questFilename(index) {
  return `PSO______0${String(index).padStart(2, "0")}`;
}

function asciiString(bytes) {
  let s = "";
  for (const b of bytes) s += b <= 0x7f ? String.fromCharCode(b) : "?";
  return s;
}

// text_offset (start of the quest code) is little-endian in the file, like the
// rest of the quest-bin header offsets.
function textOffsetOf(plain) {
  if (plain.length < 4) return 0;
  return new DataView(plain.buffer, plain.byteOffset, plain.byteLength).getUint32(0, true);
}

// Read one MARKED header field as a C-string: the text runs up to the first
// null within the fixed buffer. Bytes after the terminator can be leftover
// garbage (not all quests zero the whole field), so decodeMarked's trailing-
// null trim isn't enough — it would return that tail as text.
function readHeaderText(plain, field) {
  const end = field.off + field.size;
  if (plain.length < end) return "";
  const region = plain.subarray(field.off, end);
  let n = 0;
  while (n < region.length && region[n] !== 0) n++;
  return decodeMarked(region.subarray(0, n)).text ?? "";
}

// Read the editable header text (name, short/long description) from a quest
// .bin. `compressed` true/false/null (auto). Returns strings ("" when a field
// is absent or the header is too short to hold it).
export function readQuestMeta(binBytes, compressed) {
  const isCompressed = compressed ?? sniffCompressed(binBytes, true);
  const plain = isCompressed ? prsDecompress(binBytes) : binBytes;
  return {
    name: readHeaderText(plain, META_FIELDS.name),
    shortDescription: readHeaderText(plain, META_FIELDS.shortDescription),
    longDescription: readHeaderText(plain, META_FIELDS.longDescription),
  };
}

// The quest name alone (used as the default card-manager title).
export function questNameFromBin(binBytes, compressed) {
  return readQuestMeta(binBytes, compressed).name;
}

// Write a MARKED header field in place, but only when the whole field fits
// before the quest code (text_offset) and within the bin. Returns whether it
// wrote. Guards against corrupting a short or non-standard header.
function writeMetaField(plain, textOffset, field, value, langCode) {
  const end = field.off + field.size;
  if (plain.length < end || textOffset < end) return false;
  const encoding = langCode === LANGUAGES.japanese ? "sjis" : "latin1";
  plain.set(encodeMarked(value, field.size, encoding), field.off);
  return true;
}

// Build the two .gci files for a download quest.
//   bin, dat: { bytes, compressed } where compressed is true/false/null (auto)
//   name, shortDescription, longDescription: optional header-text overrides
//     (each written in place when given; undefined leaves the quest's own text)
//   returns { questName, index, names, warnings, files: [{name, filename, bytes, blocks}] }
export function buildDownloadQuest({
  bin,
  dat,
  serial,
  title,
  language = "english",
  banner,
  icon,
  index = QUEST_FIRST_INDEX,
  name,
  shortDescription,
  longDescription,
}) {
  const langCode = LANGUAGES[language];
  if (langCode === undefined) throw new Error(`unknown language ${language}`);

  let binBytes = bin.bytes;
  let binCompressed = bin.compressed ?? sniffCompressed(bin.bytes, true);
  const datBytes = dat.bytes;
  const datCompressed = dat.compressed ?? sniffCompressed(dat.bytes, false);

  const binPlain = binCompressed ? prsDecompress(binBytes) : binBytes;
  if (binPlain.length < 0x14) throw new Error("the .bin is too short to be a quest");

  // Work on a copy so header-text edits and the language patch are made once,
  // then recompressed together by buildInner.
  const working = binPlain.slice();
  const textOffset = textOffsetOf(working);
  const warnings = [];
  let changed = false;

  const metaWrites = [
    ["name", name, META_FIELDS.name],
    ["short description", shortDescription, META_FIELDS.shortDescription],
    ["long description", longDescription, META_FIELDS.longDescription],
  ];
  for (const [label, value, field] of metaWrites) {
    if (value === undefined || value === null) continue;
    if (writeMetaField(working, textOffset, field, value, langCode)) changed = true;
    else warnings.push(`couldn't set the ${label}: this quest's header has no room for it`);
  }

  // The game lists a download quest only if the .bin header's language matches
  // its own and its download_type (0x11) is 0. Patch both, as a server would.
  if (working[0x10] !== langCode || working[0x11] !== 0) {
    working[0x10] = langCode;
    working[0x11] = 0;
    changed = true;
  }

  const questName = readHeaderText(working, META_FIELDS.name);
  if (changed) {
    binBytes = working;
    binCompressed = false; // recompressed by buildInner
  }

  const components = [
    { kind: "bin", bytes: binBytes, compressed: binCompressed },
    { kind: "dat", bytes: datBytes, compressed: datCompressed },
  ];
  const resolvedTitle = (title || questName || "DOWNLOAD QUEST").slice(0, 31);

  const names = [questFilename(index), questFilename(index + 1)];
  const files = components.map((c, i) => {
    const inner = buildInner(c.bytes, c.compressed);
    const { payload, size } = buildPayload(inner, serial >>> 0);
    const { data, blocks } = buildCardFile(payload, size, "PSO EPISODE I & II", resolvedTitle, banner, icon);
    const gci = buildGci(names[i], data, blocks);
    return { name: names[i], filename: `8P-GPOE-${names[i]}_00.gci`, bytes: gci, blocks };
  });

  return { questName, title: resolvedTitle, index, names, warnings, files };
}

// ---------------------------------------------------------------- .qst parsing
// crypt_data_be the other way: decode one download-quest file to PRS bytes.
function decodeDlq(blob) {
  if (blob.length < 8) throw new Error("a download-quest file in the .qst is too short");
  const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const decSize = dv.getUint32(0, true);
  const seed = dv.getUint32(4, true);
  const body = blob.subarray(8);
  const padded = new Uint8Array(roundUp4(body.length));
  padded.set(body);
  xorBuffer(padded, seed, { bigEndian: false });
  const out = padded.subarray(0, body.length);
  let ok = false;
  try {
    ok = prsDecompress(out).length === decSize;
  } catch {
    ok = false;
  }
  if (!ok) throw new Error("a download-quest file in the .qst did not decode (wrong format or corrupt)");
  return out.slice();
}

// Pull the quest files out of a GameCube/DC quest .qst. Returns
// { files: {name: bytes}, download }. A .qst is a stream of file-transfer
// commands: open-file (0x44 online / 0xA6 download) then write-file chunks
// (0x13 / 0xA7) of up to 0x400 bytes.
export function parseQst(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 4 || ![0x44, 0xa6].includes(data[0]) || dv.getUint16(2, true) !== 0x3c) {
    throw new Error("not a GameCube/DC quest .qst (PC, Blue Burst and Xbox .qst are not supported)");
  }
  const download = data[0] === 0xa6;
  const OPEN = 0x38;
  const WRITE = 0x414;
  const files = new Map(); // name -> { size, blocks: [[index, bytes]] }
  let pos = 0;
  const n = data.length;
  const nameAt = (off, len) => {
    let end = off;
    while (end < off + len && data[end] !== 0) end++;
    return asciiString(data.subarray(off, end));
  };
  while (pos + 4 <= n) {
    const cmd = data[pos];
    const flag = data[pos + 1];
    if (cmd === 0x44 || cmd === 0xa6) {
      if (pos + 4 + OPEN > n) break;
      const base = pos + 4;
      const name = nameAt(base + 0x24, 0x10);
      const size = dv.getUint32(base + 0x34, true);
      if (!files.has(name)) files.set(name, { size, blocks: [] });
      pos += 4 + OPEN;
    } else if (cmd === 0x13 || cmd === 0xa7) {
      if (pos + 4 + WRITE > n) break;
      const base = pos + 4;
      const name = nameAt(base, 0x10);
      const dsize = dv.getUint32(base + 0x410, true);
      if (dsize > 0x400) throw new Error(`a .qst write command has a bad chunk size (0x${dsize.toString(16)})`);
      const f = files.get(name);
      if (!f) throw new Error(`the .qst writes to a file ${JSON.stringify(name)} it never opened`);
      f.blocks.push([flag, data.subarray(base + 0x10, base + 0x10 + dsize)]);
      pos += 4 + WRITE;
    } else {
      throw new Error(`unexpected command 0x${cmd.toString(16)} in the .qst at offset ${pos}`);
    }
    pos = (pos + 3) & ~3; // commands are 4-byte aligned
  }
  const out = {};
  for (const [name, f] of files) {
    const indexed = f.blocks.some(([i]) => i !== 0);
    if (indexed) {
      const buf = new Uint8Array(f.size);
      for (const [i, ch] of f.blocks) buf.set(ch, i * 0x400);
      out[name] = buf.subarray(0, f.size).slice();
    } else {
      const total = f.blocks.reduce((a, [, ch]) => a + ch.length, 0);
      const buf = new Uint8Array(total);
      let o = 0;
      for (const [, ch] of f.blocks) {
        buf.set(ch, o);
        o += ch.length;
      }
      out[name] = buf.subarray(0, f.size).slice();
    }
  }
  return { files: out, download };
}

// From a parsed .qst, the .bin and .dat ready for buildDownloadQuest (both
// PRS-compressed once a download .qst is decoded).
export function questFilesFromQst(data) {
  const { files, download } = parseQst(data);
  const names = Object.keys(files);
  const binName = names.find((k) => k.toLowerCase().endsWith(".bin"));
  const datName = names.find((k) => k.toLowerCase().endsWith(".dat"));
  if (!binName || !datName) {
    throw new Error(`the .qst does not hold both a .bin and a .dat (found: ${names.join(", ") || "nothing"})`);
  }
  let binBytes = files[binName];
  let datBytes = files[datName];
  if (download) {
    binBytes = decodeDlq(binBytes);
    datBytes = decodeDlq(datBytes);
  }
  return {
    bin: { bytes: binBytes, compressed: true },
    dat: { bytes: datBytes, compressed: true },
    binName,
    datName,
    download,
  };
}
