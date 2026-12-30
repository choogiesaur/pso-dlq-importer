// Port of newserv's PSOLFGEncryption / PSOV2Encryption / ShuffleTables
// (src/PSOEncryption.cc, src/SaveFileFormats.cc in fuzziqersoftware/newserv).
// This is the stream cipher used by DC, PC, and GC clients (PSO "V2"
// encryption); PSOBB uses a different cipher and is out of scope here.

import { crc32 } from "./binary.js";

const STREAM_LENGTH = 0x38;

export class PSOV2Encryption {
  constructor(seed) {
    this.stream = new Uint32Array(STREAM_LENGTH + 1);
    this.offset = 0;
    this.endOffset = STREAM_LENGTH;
    this.cycles = 0;

    let a = 1 >>> 0;
    let b = seed >>> 0;
    this.stream[0x37] = b;
    for (let virtualIndex = 0x15; virtualIndex <= 0x36 * 0x15; virtualIndex += 0x15) {
      this.stream[virtualIndex % 0x37] = a;
      const c = (b - a) >>> 0;
      b = a;
      a = c;
    }
    for (let x = 0; x < 5; x++) {
      this.updateStream();
    }
    this.cycles = 0;
  }

  updateStream() {
    const s = this.stream;
    for (let z = 1; z < 0x19; z++) {
      s[z] = (s[z] - s[z + 0x1f]) >>> 0;
    }
    for (let z = 0x19; z < 0x38; z++) {
      s[z] = (s[z] - s[z - 0x18]) >>> 0;
    }
    this.offset = 1;
    this.cycles++;
  }

  next(advance = true) {
    if (this.offset === this.endOffset) {
      this.updateStream();
    }
    const ret = this.stream[this.offset];
    if (advance) this.offset++;
    return ret;
  }
}

export class ShuffleTables {
  // Builds the tables from an already-known reverse table, for saves whose
  // shuffle seed isn't known. The shuffle seed and the round-1 keystream seed
  // are separate values (see src/dcSeedRecovery.js), and when they differ the
  // shuffle seed can't be searched for - but the table itself can be solved
  // from the data, which is just as good since only the table is ever used.
  static fromReverse(reverse) {
    const tables = Object.create(ShuffleTables.prototype);
    tables.reverse = Uint8Array.from(reverse);
    tables.forward = new Uint8Array(0x100);
    for (let x = 0; x < 0x100; x++) tables.forward[tables.reverse[x]] = x;
    return tables;
  }

  constructor(crypt) {
    this.forward = new Uint8Array(0x100);
    this.reverse = new Uint8Array(0x100);
    for (let x = 0; x < 0x100; x++) this.forward[x] = x;

    let r28 = 0xff;
    let r31 = 0xff;
    while (r28 >= 0) {
      const r3 = pseudorand(crypt, r28 + 1);
      if (r3 >= 0x100) throw new Error("bad shuffle index");
      const t = this.forward[r3];
      this.forward[r3] = this.forward[r31];
      this.forward[r31] = t;
      this.reverse[t] = r28;
      r31--;
      r28--;
    }
  }

  // Writes exactly `size` bytes, reading only the first `size` bytes of
  // `src` (any bytes beyond that, e.g. from 4-byte padding upstream, are
  // ignored) - this must allocate `dest` to `size`, not `src.length`, or
  // output silently grows past what the caller expects whenever `src` is
  // longer than `size`.
  shuffle(src, size, reverse) {
    const dest = new Uint8Array(size);
    const table = reverse ? this.reverse : this.forward;
    const blockEnd = size & 0xffffff00;
    for (let blockOffset = 0; blockOffset < blockEnd; blockOffset += 0x100) {
      for (let z = 0; z < 0x100; z++) {
        dest[blockOffset + table[z]] = src[blockOffset + z];
      }
    }
    const tailLen = size & 0xff;
    dest.set(src.subarray(blockEnd, blockEnd + tailLen), blockEnd);
    return dest;
  }
}

function pseudorand(crypt, prev) {
  return (((prev & 0xffff) * ((crypt.next() >>> 16) & 0xffff)) >>> 16) & 0xffff;
}

// Applies `data[x] = next() - data[x]` (mod 2^32) over `size` bytes of
// `bytes`, starting at `offset`, treating groups of 4 bytes as uint32 in the
// given endianness. Mutates `bytes` in place. `size` must be a multiple of 4.
function encryptMinusInPlace(crypt, bytes, offset, size, isBigEndian) {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, size);
  const count = size >>> 2;
  for (let x = 0; x < count; x++) {
    const key = crypt.next();
    const cur = view.getUint32(x * 4, !isBigEndian);
    view.setUint32(x * 4, (key - cur) >>> 0, !isBigEndian);
  }
}

// Applies `data[x] ^= next()` over `size` bytes of `bytes` starting at
// `offset`. `size` must be a multiple of 4.
function encryptXorInPlace(crypt, bytes, offset, size, isBigEndian) {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, size);
  const count = size >>> 2;
  for (let x = 0; x < count; x++) {
    const key = crypt.next();
    const cur = view.getUint32(x * 4, !isBigEndian);
    view.setUint32(x * 4, (cur ^ key) >>> 0, !isBigEndian);
  }
}

function roundUp4(n) {
  return (n + 3) & ~3;
}

// `shuffleTables` overrides the tables that would otherwise be derived from
// `round1Seed`. The shuffle and the round-1 keystream are seeded separately by
// the game, and passing the same seed for both is only correct when a console's
// two values happen to coincide - see src/dcSeedRecovery.js.
export function decryptDataSection(dataSection, round1Seed, isBigEndian, maxDecryptBytes = 0, shuffleTables = null) {
  const size = maxDecryptBytes === 0 ? dataSection.length : Math.min(maxDecryptBytes, dataSection.length);

  const shuf = shuffleTables ?? new ShuffleTables(new PSOV2Encryption(round1Seed));
  let decrypted = shuf.shuffle(dataSection.subarray(0, size), size, true);

  const origSize = decrypted.length;
  const paddedSize = roundUp4(origSize);
  if (paddedSize !== origSize) {
    const padded = new Uint8Array(paddedSize);
    padded.set(decrypted);
    decrypted = padded;
  }

  const round1Crypt = new PSOV2Encryption(round1Seed);
  encryptMinusInPlace(round1Crypt, decrypted, 0, paddedSize, isBigEndian);

  return decrypted.subarray(0, origSize);
}

export function encryptDataSection(dataSection, round1Seed, isBigEndian, shuffleTables = null) {
  const size = dataSection.length;
  const paddedSize = roundUp4(size);
  const encrypted = new Uint8Array(paddedSize);
  encrypted.set(dataSection);

  const crypt = new PSOV2Encryption(round1Seed);
  encryptMinusInPlace(crypt, encrypted, 0, paddedSize, isBigEndian);

  const shuf = shuffleTables ?? new ShuffleTables(new PSOV2Encryption(round1Seed));
  return shuf.shuffle(encrypted, size, false);
}

// Decrypts a fixed-size struct-shaped data section: round1 (shuffle +
// subtract keystream), then round2 (XOR keystream, seeded from the last 4
// bytes of the struct, covering everything except those last 4 bytes), then
// verifies/strips the checksum stored in the struct's first 4 bytes.
export function decryptFixedSizeSection(dataSection, round1Seed, isBigEndian, options = {}) {
  const { skipChecksum = false, overrideRound2Seed = null, shuffleTables = null } = options;

  const decrypted = decryptDataSection(dataSection, round1Seed, isBigEndian, 0, shuffleTables);
  if (decrypted.length < 8) throw new Error("data section too small");

  const view = new DataView(decrypted.buffer, decrypted.byteOffset, decrypted.length);
  const round2SeedOffset = decrypted.length - 4;
  const round2Seed = overrideRound2Seed !== null ? overrideRound2Seed >>> 0 : view.getUint32(round2SeedOffset, !isBigEndian);

  const round2Crypt = new PSOV2Encryption(round2Seed);
  encryptXorInPlace(round2Crypt, decrypted, 0, round2SeedOffset, isBigEndian);

  if (!skipChecksum) {
    const expectedCrc = view.getUint32(0, !isBigEndian);
    view.setUint32(0, 0, !isBigEndian);
    const actualCrc = crc32(decrypted);
    view.setUint32(0, expectedCrc, !isBigEndian);
    if (expectedCrc !== actualCrc) {
      throw new Error(
        `incorrect decrypted data section checksum: expected ${expectedCrc.toString(16)}; got ${actualCrc.toString(16)}`
      );
    }
  }

  return decrypted;
}

export function encryptFixedSizeSection(structBytes, round1Seed, isBigEndian, options = {}) {
  // writeChecksum controls whether the first 4 bytes are overwritten with a
  // freshly computed CRC-32 (as GC/PC do). Set to false for formats where the
  // checksum field's location/algorithm hasn't been confirmed, so existing
  // bytes there are round-tripped untouched instead of being clobbered.
  const { round2Seed = randomUint32(), writeChecksum = true, shuffleTables = null } = options;

  const encrypted = new Uint8Array(structBytes);
  const view = new DataView(encrypted.buffer, encrypted.byteOffset, encrypted.length);
  const round2SeedOffset = encrypted.length - 4;

  if (writeChecksum) view.setUint32(0, 0, !isBigEndian);
  view.setUint32(round2SeedOffset, round2Seed >>> 0, !isBigEndian);
  if (writeChecksum) view.setUint32(0, crc32(encrypted), !isBigEndian);

  const round2Crypt = new PSOV2Encryption(round2Seed);
  encryptXorInPlace(round2Crypt, encrypted, 0, round2SeedOffset, isBigEndian);

  return encryptDataSection(encrypted, round1Seed, isBigEndian, shuffleTables);
}

function randomUint32() {
  const arr = new Uint32Array(1);
  globalThis.crypto.getRandomValues(arr);
  return arr[0];
}
