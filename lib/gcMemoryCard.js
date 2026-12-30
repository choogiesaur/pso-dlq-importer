// GameCube memory card image (a raw .raw/.bin dump, e.g. Dolphin's
// "Emulated Card 01.raw"), as opposed to a single .gci file exported from one
// - the GC counterpart of src/vmu.js.
//
// Layout: 8KB blocks. Block 0 is the card header, blocks 1 and 2 are the file
// directory and its backup, blocks 3 and 4 the block allocation table and its
// backup, and blocks 5 upward hold file data. Both directory and BAT carry an
// update counter; the copy with the higher counter is the live one, which is
// what this reads (an image whose two copies disagree would otherwise list
// stale files).
//
// extract() returns a file in .gci form - the 0x40-byte directory entry
// followed by the file's data blocks - which is exactly what src/gci.js's
// GciFile parses, so a file pulled out of a card image and one exported by an
// emulator are the same bytes.

import { BufferView } from "./binary.js";
import { decodeAscii } from "./text.js";

export const BLOCK_SIZE = 8192;
export const FIRST_DATA_BLOCK = 5;
const DIR_BLOCKS = [1, 2];
const BAT_BLOCKS = [3, 4];
const DIR_ENTRY_SIZE = 0x40;
const DIR_ENTRIES = 127;
const DIR_OFF = { game_id: 0, maker_id: 4, filename: 8, mod_time: 0x28, first_block: 0x36, block_count: 0x38 };
const DIR_UPDATE_COUNTER = 0x1ffa;
const BAT_OFF = { update_counter: 4, map: 0x0a };
const BAT_END = 0xffff;
// Total blocks on each card size sold (or emulated): 4 Mbit (59 usable
// blocks) through 128 Mbit (2043).
const CARD_SIZES_IN_BLOCKS = [64, 128, 256, 512, 1024, 2048];

// Whether a file is the size of a whole memory card. That alone separates one
// from a .gci: those are whole blocks plus a 0x40-byte directory entry.
export function isMemoryCardImage(bytes) {
  return CARD_SIZES_IN_BLOCKS.includes(bytes.length / BLOCK_SIZE);
}

export class GcMemoryCard {
  constructor(bytes) {
    if (bytes.length % BLOCK_SIZE !== 0 || bytes.length < 6 * BLOCK_SIZE) {
      throw new Error(`expected a GameCube memory card image (a multiple of ${BLOCK_SIZE} bytes), got ${bytes.length}`);
    }
    this.buf = new BufferView(bytes);
  }

  get totalBlocks() {
    return this.buf.length / BLOCK_SIZE;
  }

  // Of a pair of block copies, the one whose update counter is higher. The
  // counter wraps, but a card written by a real console never has the two far
  // enough apart for that to matter.
  _liveBlock(candidates, counterOffset) {
    let best = candidates[0];
    let bestCounter = -1;
    for (const block of candidates) {
      const counter = this.buf.u16(block * BLOCK_SIZE + counterOffset, true);
      if (counter !== 0xffff && counter > bestCounter) {
        bestCounter = counter;
        best = block;
      }
    }
    return best;
  }

  _batMap() {
    const base = this._liveBlock(BAT_BLOCKS, BAT_OFF.update_counter) * BLOCK_SIZE + BAT_OFF.map;
    return (block) => this.buf.u16(base + (block - FIRST_DATA_BLOCK) * 2, true);
  }

  get files() {
    const dirBase = this._liveBlock(DIR_BLOCKS, DIR_UPDATE_COUNTER) * BLOCK_SIZE;
    const out = [];
    for (let i = 0; i < DIR_ENTRIES; i++) {
      const o = dirBase + i * DIR_ENTRY_SIZE;
      // An unused slot is filled with 0xff (and 0x00 on some cards).
      if (this.buf.u8(o) === 0xff || this.buf.u8(o) === 0x00) continue;
      const firstBlock = this.buf.u16(o + DIR_OFF.first_block, true);
      const blockCount = this.buf.u16(o + DIR_OFF.block_count, true);
      out.push({
        gameId: decodeAscii(this.buf.bytes_(o + DIR_OFF.game_id, 4)),
        makerId: decodeAscii(this.buf.bytes_(o + DIR_OFF.maker_id, 2)),
        filename: decodeAscii(this.buf.bytes_(o + DIR_OFF.filename, 0x20)),
        modifiedTimestamp: this.buf.u32(o + DIR_OFF.mod_time, true),
        firstBlock,
        blockCount,
        sizeBytes: blockCount * BLOCK_SIZE,
        entryOffset: o,
        extract: () => this._extract(o, firstBlock, blockCount),
      });
    }
    return out;
  }

  _blockNumbers(firstBlock, blockCount) {
    const next = this._batMap();
    const blocks = [];
    let block = firstBlock;
    for (let i = 0; i < blockCount; i++) {
      if (block < FIRST_DATA_BLOCK || block >= this.totalBlocks) {
        throw new Error(`block chain leaves the card at block ${block}`);
      }
      blocks.push(block);
      const following = next(block);
      if (following === BAT_END) break;
      block = following;
    }
    if (blocks.length !== blockCount) {
      throw new Error(`block chain ended after ${blocks.length} blocks, directory says ${blockCount}`);
    }
    return blocks;
  }

  _extract(entryOffset, firstBlock, blockCount) {
    const blocks = this._blockNumbers(firstBlock, blockCount);
    const out = new Uint8Array(DIR_ENTRY_SIZE + blocks.length * BLOCK_SIZE);
    out.set(this.buf.bytes_(entryOffset, DIR_ENTRY_SIZE), 0);
    blocks.forEach((block, i) => out.set(this.buf.bytes_(block * BLOCK_SIZE, BLOCK_SIZE), DIR_ENTRY_SIZE + i * BLOCK_SIZE));
    return out;
  }

  // Overwrites an existing file's data blocks in place with those of a .gci
  // of the same size. The directory entry and block chain are left alone, so
  // none of the card's own checksums (which cover only the header, directory
  // and BAT) need updating. Mutates the underlying bytes - pass the
  // constructor a copy to keep the original image intact.
  writeFile({ gameId, filename }, gciBytes) {
    const entry = this.files.find((f) => f.gameId === gameId && f.filename === filename);
    if (!entry) throw new Error(`no file named "${filename}" (${gameId}) on this memory card`);
    const expected = DIR_ENTRY_SIZE + entry.sizeBytes;
    if (gciBytes.length !== expected) {
      throw new Error(`replacement for "${filename}" is ${gciBytes.length} bytes, expected ${expected} - resizing isn't supported`);
    }
    this._blockNumbers(entry.firstBlock, entry.blockCount).forEach((block, i) => {
      const start = DIR_ENTRY_SIZE + i * BLOCK_SIZE;
      this.buf.setBytes(block * BLOCK_SIZE, gciBytes.subarray(start, start + BLOCK_SIZE));
    });
  }
}
