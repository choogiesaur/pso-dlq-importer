// PRS compression, the scheme PSO quest files are stored in. Ported from
// pso-utils/quest_util/import_quest.py (which in turn follows
// zeroz41/pso-decomp's src/pso/system/prs.cpp).
//
// The compressor emits a real LZ77 stream with back-references, matching the
// decoder below (and the game's PrsDecoder::prs_decompress). This matters: the
// game reads a whole quest file into a fixed 0x20000-byte buffer before
// decrypting (TQuestListVM::QUEST_CARD_BUFFER_SIZE), so a quest file must stay
// under that. An all-literal stream inflates a quest ~9/8x, which pushed a large
// quest (e.g. Gallon's Shop, ~170 KB decompressed) past the buffer and crashed
// the console's download-quest scanner. Proper compression keeps it well under.

// A little bit-writer: control bits are packed LSB-first into a byte that is
// emitted lazily, interleaved with the literal/offset bytes.
class PrsWriter {
  constructor() {
    this.out = [];
    this.nbits = 0;
    this.ctrlIndex = 0;
  }
  bit(b) {
    if (this.nbits % 8 === 0) {
      this.ctrlIndex = this.out.length;
      this.out.push(0);
    }
    if (b) this.out[this.ctrlIndex] |= 1 << (this.nbits % 8);
    this.nbits++;
  }
  byte(b) {
    this.out.push(b & 0xff);
  }
}

// Encode one back-reference. dist in [1, 0x1fff], len in [3, 256]. The caller has
// already written the control bit that ends the current literal run.
function emitCopy(w, dist, len) {
  const off = -dist;
  if (dist <= 256 && len <= 5) {
    // short form: control bit 0, then two control bits for (len-2), then one
    // offset byte (off + 256 lands in 0..255).
    w.bit(0);
    const v = len - 2; // 0..3
    w.bit((v >> 1) & 1);
    w.bit(v & 1);
    w.byte((off + 256) & 0xff);
  } else {
    // long form: control bit 1, then two bytes b1,b2 holding the 13-bit distance
    // and a 3-bit length field; length 10..256 uses the field 0 + an extra byte.
    w.bit(1);
    const o = (off + 0x2000) & 0x1fff; // 0x2000 - dist, always >= 1 since dist <= 0x1fff
    let lenField, ext = -1;
    if (len <= 9) {
      lenField = len - 2; // 1..7
    } else {
      lenField = 0;
      ext = len - 1; // len 10..256 -> 9..255
    }
    w.byte(((o & 0x1f) << 3) | lenField);
    w.byte((o >> 5) & 0xff);
    if (ext >= 0) w.byte(ext);
  }
}

const PRS_MIN_MATCH = 3;
const PRS_MAX_MATCH = 256;
const PRS_MAX_DIST = 0x1fff; // 8191; distance 0x2000 would collide with the EOF marker
const PRS_MAX_CHAIN = 256;

export function prsCompress(data) {
  const w = new PrsWriter();
  const n = data.length;
  const HASH_SIZE = 1 << 16;
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(Math.max(n, 1)).fill(-1);
  const hash = (i) => ((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & (HASH_SIZE - 1);
  const insert = (i) => {
    if (i + 2 < n) {
      const h = hash(i);
      prev[i] = head[h];
      head[h] = i;
    }
  };

  let pending = [];
  const flushLits = () => {
    for (let k = 0; k < pending.length; k++) {
      w.bit(1);
      w.byte(pending[k]);
    }
    pending.length = 0;
  };

  let i = 0;
  while (i < n) {
    let bestLen = 0;
    let bestDist = 0;
    if (i + PRS_MIN_MATCH <= n) {
      const maxLen = Math.min(PRS_MAX_MATCH, n - i);
      let cand = head[hash(i)];
      let chain = PRS_MAX_CHAIN;
      while (cand >= 0 && chain-- > 0) {
        const dist = i - cand;
        if (dist > PRS_MAX_DIST) break;
        if (bestLen === 0 || data[cand + bestLen] === data[i + bestLen]) {
          let l = 0;
          while (l < maxLen && data[cand + l] === data[i + l]) l++;
          if (l > bestLen) {
            bestLen = l;
            bestDist = dist;
            if (l >= maxLen) break;
          }
        }
        cand = prev[cand];
      }
    }
    if (bestLen >= PRS_MIN_MATCH) {
      flushLits();
      w.bit(0); // end the (empty) literal run before a copy
      emitCopy(w, bestDist, bestLen);
      const end = i + bestLen;
      while (i < end) {
        insert(i);
        i++;
      }
    } else {
      pending.push(data[i]);
      insert(i);
      i++;
    }
  }
  flushLits();
  w.bit(0);
  w.bit(1);
  w.byte(0);
  w.byte(0); // EOF: long form with both bytes zero
  return Uint8Array.from(w.out);
}

// Returns { out, consumed }: the decompressed bytes and how many input bytes
// the stream used (for the "cleanly ends at input end" check).
function prsDecode(src) {
  const out = [];
  let si = 0;
  let ctrl = 0;
  let bits = 0;

  const rb = () => src[si++];
  const cbit = () => {
    if (bits === 0) {
      ctrl = rb();
      bits = 8;
    }
    const bit = ctrl & 1;
    ctrl >>>= 1;
    bits--;
    return bit;
  };

  for (;;) {
    while (cbit()) out.push(rb());
    let size;
    let off;
    if (cbit()) {
      size = rb();
      const hi = rb();
      if ((hi | size) === 0) break;
      off = (hi << 5) + (size >> 3) - 0x2000;
      size &= 7;
      size = size ? size + 2 : rb() + 1;
    } else {
      const a = cbit();
      const b = cbit();
      size = (a << 1) + b + 2;
      off = rb() - 256;
    }
    let start = out.length + off;
    for (let k = 0; k < size; k++) {
      out.push(start >= 0 && start < out.length ? out[start] : 0);
      start++;
    }
  }
  return { out: Uint8Array.from(out), consumed: si };
}

export function prsDecompress(src) {
  return prsDecode(src).out;
}

// Decompress `data` and return the output only if the stream ends exactly at
// the input's end (trailing zero padding allowed); else null. A format check,
// independent of the compression ratio.
function prsCleanDecompress(data) {
  let result;
  try {
    result = prsDecode(data);
  } catch {
    return null;
  }
  const { out, consumed } = result;
  if (consumed > data.length) return null;
  for (let i = consumed; i < data.length; i++) if (data[i] !== 0) return null;
  return out;
}

// Is `data` already PRS-compressed? It must decompress cleanly; a .bin must
// also decompress to a plausible QuestBinHeader.
export function sniffCompressed(data, isBin) {
  const out = prsCleanDecompress(data);
  if (out === null || out.length === 0) return false;
  if (!isBin) return true;
  if (out.length < 0x34) return false;
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  // GC/DC/PC quest-bin offsets are little-endian in the file (the format came
  // from Dreamcast). import_quest.py reads these big-endian, which only passes
  // because its .qst path forces compression; for a raw .bin upload we must
  // read them correctly or a compressed .bin is misdetected as raw.
  const codeOff = view.getUint32(0, true);
  const funcOff = view.getUint32(4, true);
  if (!(codeOff > 0 && codeOff <= out.length && funcOff > 0 && funcOff <= out.length)) return false;
  if (![0, 1, 2].includes(out[0x13])) return false; // episode
  let nameEnd = 0x14;
  while (nameEnd < 0x34 && out[nameEnd] !== 0) nameEnd++;
  if (nameEnd === 0x14) return false; // empty name
  for (let i = 0x14; i < nameEnd; i++) if (out[i] > 0x7f) return false; // not ASCII
  return true;
}
