// PRS compression, the scheme PSO quest files are stored in. Ported from
// pso-utils/quest_util/import_quest.py (which in turn follows
// zeroz41/pso-decomp's src/pso/system/prs.cpp).
//
// The compressor here emits an all-literal stream: correct and accepted by the
// decoder, a little larger than the input. Quests pulled off a server are
// already compressed, so this only runs on raw .bin/.dat the user supplies.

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

export function prsCompress(data) {
  const w = new PrsWriter();
  for (let i = 0; i < data.length; i++) {
    w.bit(1);
    w.byte(data[i]);
  }
  w.bit(0);
  w.bit(1);
  w.byte(0);
  w.byte(0);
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
