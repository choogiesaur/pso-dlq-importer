// Add .gci files to a GameCube memory-card image, and grow a card that is out
// of room. Ported from pso-utils/quest_util/import_gci.py and resize_card.py.
//
// The card is a standard GameCube image (Dolphin's .raw layout), 4-64 Mbit:
// block 0 header, blocks 1-2 directory + backup, blocks 3-4 block allocation
// table (BAT) + backup, data from block 5. A file with the same game code,
// maker code and name as an imported one is replaced. PSO_SYSTEM files get the
// card's serial written in and their PSO CRC redone (Dolphin's
// PSO_MakeSaveGameValid); quest files (PSO______0NN) are copied unchanged.

const BLOCK = 0x2000;
const DENTRY = 0x40;

function be16(buf, o) {
  return (buf[o] << 8) | buf[o + 1];
}
function setBe16(buf, o, v) {
  buf[o] = (v >> 8) & 0xff;
  buf[o + 1] = v & 0xff;
}
function setBe32(buf, o, v) {
  buf[o] = (v >>> 24) & 0xff;
  buf[o + 1] = (v >>> 16) & 0xff;
  buf[o + 2] = (v >>> 8) & 0xff;
  buf[o + 3] = v & 0xff;
}

// The CARD checksum pair (runtime/src/exi.c card_checksum): two big-endian u16.
function cardChecksum(data, off, len) {
  let c1 = 0;
  let c2 = 0;
  for (let i = off; i < off + len; i += 2) {
    const w = (data[i] << 8) | data[i + 1];
    c1 = (c1 + w) & 0xffff;
    c2 = (c2 + (~w & 0xffff)) & 0xffff;
  }
  if (c1 === 0xffff) c1 = 0;
  if (c2 === 0xffff) c2 = 0;
  const out = new Uint8Array(4);
  setBe16(out, 0, c1);
  setBe16(out, 2, c2);
  return out;
}

function checksumOk(block, sumOff, sumLen, sumAt) {
  const got = cardChecksum(block, sumOff, sumLen);
  return got[0] === block[sumAt] && got[1] === block[sumAt + 1] && got[2] === block[sumAt + 2] && got[3] === block[sumAt + 3];
}

// Is update counter `a` newer than `b`? The counters are UNSIGNED 16-bit and
// wrap, so compare modulo 2^16 (a is newer when a-b falls in the first half),
// exactly as the console and Dolphin do. Comparing them as signed (the old bug
// here) flips the choice once a counter crosses 0x8000, so the importer could
// pick the stale directory/BAT copy as live and then allocate blocks already in
// use - corrupting the card. gcMemoryCard.js already reads these unsigned.
function counterNewer(a, b) {
  return ((a - b) & 0xffff) !== 0 && ((a - b) & 0xffff) < 0x8000;
}

// The valid directory/BAT copy with the newer update counter, as a mutable copy.
function pickLive(card, a, b, sumOff, sumLen, ctrOff, sumAt) {
  let best = null;
  let bestCtr = -1;
  for (const blk of [a, b]) {
    const d = card.slice(blk * BLOCK, (blk + 1) * BLOCK);
    if (!checksumOk(d, sumOff, sumLen, sumAt)) continue;
    const ctr = be16(d, ctrOff);
    if (ctr === 0xffff) continue; // uninitialised copy
    if (best === null || counterNewer(ctr, bestCtr)) {
      best = d;
      bestCtr = ctr;
    }
  }
  if (best === null) throw new Error("the card's directory or allocation table is damaged (both copies fail their checksum)");
  return { block: best, counter: bestCtr };
}

const CRC_LUT = (() => {
  const lut = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    lut[i] = c >>> 0;
  }
  return lut;
})();

function psoCrc(block1, end) {
  let crc = 0xdebb20e3;
  for (let i = 0x4c; i < end; i++) crc = ((crc >>> 8) & 0xffffff) ^ CRC_LUT[(crc ^ block1[i]) & 0xff];
  const out = new Uint8Array(4);
  setBe32(out, 0, (crc ^ 0xffffffff) >>> 0);
  return out;
}

const decode = (bytes) => {
  let s = "";
  for (const b of bytes) {
    if (b === 0) break;
    s += String.fromCharCode(b);
  }
  return s;
};

// PSO_SYSTEM / PSO3_SYSTEM: write this card's serial and a fresh PSO CRC.
function psoFix(name, data, header) {
  const extra = { PSO_SYSTEM: 0, PSO3_SYSTEM: 0x10 }[name];
  if (extra === undefined) return { data, note: "" };
  const b1 = data.slice(BLOCK, 2 * BLOCK);
  const end = 0x164 + extra;
  const expect = psoCrc(b1, end);
  for (let i = 0; i < 4; i++) {
    if (expect[i] !== b1[0x48 + i]) throw new Error(`${name}: its CRC does not match; nothing changed`);
  }
  const s1 = new Uint8Array(4);
  const s2 = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    s1[i] = header[i] ^ header[8 + i] ^ header[16 + i] ^ header[24 + i];
    s2[i] = header[4 + i] ^ header[12 + i] ^ header[20 + i] ^ header[28 + i];
  }
  b1.set(s1, 0x158);
  b1.set(s2, 0x15c);
  b1.set(psoCrc(b1, end), 0x48);
  const out = data.slice();
  out.set(b1, BLOCK);
  return { data: out, note: "card serial written, CRC checked and redone" };
}

export function isMemoryCard(bytes) {
  return bytes.length >= 5 * BLOCK && bytes.length % BLOCK === 0;
}

// Read-only summary for the UI.
export function cardInfo(cardBytes) {
  if (!isMemoryCard(cardBytes)) throw new Error("not a memory card image");
  const nblocks = cardBytes.length / BLOCK;
  const { block: bat } = pickLive(cardBytes, 3, 4, 4, 0x1ffc, 4, 0);
  const batGet = (blk) => be16(bat, 0x0a + (blk - 5) * 2);
  let used = 0;
  for (let b = 5; b < nblocks; b++) if (batGet(b) !== 0) used++;
  return {
    totalBlocks: nblocks,
    dataBlocks: nblocks - 5,
    usedBlocks: used,
    freeBlocks: nblocks - 5 - used,
    mbits: Math.round((cardBytes.length / 0x20000) * 10) / 10,
  };
}

// Names of the files currently on the card (live directory).
export function cardFilenames(cardBytes) {
  const { block: dirb } = pickLive(cardBytes, 1, 2, 0, 0x1ffc, 0x1ffa, 0x1ffc);
  const names = [];
  for (let n = 0; n < 127; n++) {
    const e = dirb.subarray(n * DENTRY, (n + 1) * DENTRY);
    if (e[0] === 0xff && e[1] === 0xff && e[2] === 0xff && e[3] === 0xff) continue;
    names.push(decode(e.subarray(8, 0x28)));
  }
  return names;
}

// The first free even/odd quest-file index pair (PSO______0NN) from 4.
export function findFreeQuestIndex(cardBytes) {
  const used = new Set(cardFilenames(cardBytes));
  const fname = (i) => `PSO______0${String(i).padStart(2, "0")}`;
  for (let i = 4; i < 95; i += 2) {
    if (!used.has(fname(i)) && !used.has(fname(i + 1))) return i;
  }
  return null;
}

// Import one or more .gci files; returns a new card image (the input is not
// mutated). Throws if the card is full.
export function importGciFiles(cardBytes, gciList) {
  if (!isMemoryCard(cardBytes)) throw new Error("that file is not a memory card image");
  const card = cardBytes.slice();
  const nblocks = card.length / BLOCK;
  const header = card.subarray(0, 0x20);
  const { block: dirb, counter: dctr0 } = pickLive(card, 1, 2, 0, 0x1ffc, 0x1ffa, 0x1ffc);
  const { block: bat, counter: bctr0 } = pickLive(card, 3, 4, 4, 0x1ffc, 4, 0);

  const batGet = (blk) => be16(bat, 0x0a + (blk - 5) * 2);
  const batSet = (blk, v) => setBe16(bat, 0x0a + (blk - 5) * 2, v);

  const notes = [];
  for (const gci of gciList) {
    if (gci.length < DENTRY + BLOCK || (gci.length - DENTRY) % BLOCK) {
      throw new Error("one of the files is not a valid .gci");
    }
    const ent = gci.slice(0, DENTRY);
    let data = gci.subarray(DENTRY);
    const count = data.length / BLOCK;
    if (be16(ent, 0x38) !== count) throw new Error("a .gci's block count does not match its size");
    const name = decode(ent.subarray(8, 0x28));
    const fixed = psoFix(name, data, header);
    data = fixed.data;

    // identity = game code + maker code + filename
    const sameFile = (e) => {
      for (let i = 0; i < 6; i++) if (e[i] !== ent[i]) return false;
      for (let i = 8; i < 0x28; i++) if (e[i] !== ent[i]) return false;
      return true;
    };
    for (let n = 0; n < 127; n++) {
      const e = dirb.subarray(n * DENTRY, (n + 1) * DENTRY);
      const empty = e[0] === 0xff && e[1] === 0xff && e[2] === 0xff && e[3] === 0xff;
      if (!empty && sameFile(e)) {
        let blk = be16(e, 0x36);
        const cnt = be16(e, 0x38);
        for (let k = 0; k < cnt; k++) {
          const nxt = batGet(blk);
          batSet(blk, 0);
          blk = nxt;
        }
        dirb.fill(0xff, n * DENTRY, (n + 1) * DENTRY);
        notes.push(`replaced the card's ${name}`);
      }
    }

    let slot = -1;
    for (let n = 0; n < 127; n++) {
      const o = n * DENTRY;
      if (dirb[o] === 0xff && dirb[o + 1] === 0xff && dirb[o + 2] === 0xff && dirb[o + 3] === 0xff) {
        slot = n;
        break;
      }
    }
    const free = [];
    for (let b = 5; b < nblocks; b++) if (batGet(b) === 0) free.push(b);
    if (slot === -1 || free.length < count) {
      throw new Error(`the card is full (${free.length} free blocks, ${count} needed). Grow the card and try again.`);
    }
    const use = free.slice(0, count);
    for (let i = 0; i < count; i++) {
      batSet(use[i], i + 1 < count ? use[i + 1] : 0xffff);
      card.set(data.subarray(i * BLOCK, (i + 1) * BLOCK), use[i] * BLOCK);
    }
    const slotEnt = ent.slice();
    setBe16(slotEnt, 0x36, use[0]);
    dirb.set(slotEnt, slot * DENTRY);
    notes.push(`${name}: ${count} blocks at ${use[0]}${fixed.note ? ", " + fixed.note : ""}`);
  }

  let nfree = 0;
  let last = 4;
  for (let b = 5; b < nblocks; b++) {
    if (batGet(b) === 0) nfree++;
    else last = b;
  }
  setBe16(bat, 6, nfree);
  setBe16(bat, 8, last);
  const dctr = (dctr0 + 1) & 0xffff;
  const bctr = (bctr0 + 1) & 0xffff;
  setBe16(dirb, 0x1ffa, dctr);
  dirb.set(cardChecksum(dirb, 0, 0x1ffc), 0x1ffc);
  setBe16(bat, 4, bctr);
  bat.set(cardChecksum(bat, 4, 0x1ffc), 0);
  for (const k of [1, 2]) card.set(dirb, k * BLOCK);
  for (const k of [3, 4]) card.set(bat, k * BLOCK);
  return { card, notes, freeBlocks: nfree };
}

// Grow a card to `mbits` Mbit (8/16/32/64), keeping every file. Returns a new
// image. Growing only; refuses to shrink.
export function resizeCard(cardBytes, mbits) {
  if (!isMemoryCard(cardBytes)) throw new Error("that file is not a memory card image");
  const oldLen = cardBytes.length;
  const newLen = mbits * 0x20000;
  const newTotal = newLen / BLOCK;
  if (newLen <= oldLen) {
    throw new Error(`the card already holds ${oldLen / BLOCK - 5} blocks; ${mbits} Mbit would be smaller (this only grows a card)`);
  }
  const oldTotal = oldLen / BLOCK;
  const { block: dirb, counter: dctr0 } = pickLive(cardBytes, 1, 2, 0, 0x1ffc, 0x1ffa, 0x1ffc);
  const { block: bat, counter: bctr0 } = pickLive(cardBytes, 3, 4, 4, 0x1ffc, 4, 0);
  const batGet = (blk) => be16(bat, 0x0a + (blk - 5) * 2);

  let used = 0;
  let last = 4;
  for (let b = 5; b < oldTotal; b++) {
    if (batGet(b) !== 0) {
      used++;
      last = b;
    }
  }
  const newFree = newTotal - 5 - used;

  const card = new Uint8Array(newLen);
  card.set(cardBytes, 0);
  card.fill(0xff, oldLen); // new blocks erased

  setBe16(card, 0x22, mbits); // header size field (Mbit)
  card.set(cardChecksum(card, 0, 0x1fc), 0x1fc);

  setBe16(bat, 6, newFree);
  setBe16(bat, 8, last);
  const bctr = (bctr0 + 1) & 0xffff;
  setBe16(bat, 4, bctr);
  bat.set(cardChecksum(bat, 4, 0x1ffc), 0);
  const dctr = (dctr0 + 1) & 0xffff;
  setBe16(dirb, 0x1ffa, dctr);
  dirb.set(cardChecksum(dirb, 0, 0x1ffc), 0x1ffc);
  for (const k of [1, 2]) card.set(dirb, k * BLOCK);
  for (const k of [3, 4]) card.set(bat, k * BLOCK);
  return { card, freeBlocks: newFree, totalBlocks: newTotal, mbits };
}
