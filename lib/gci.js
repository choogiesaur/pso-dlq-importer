// A single GameCube .gci save file (a 0x40-byte directory entry, then the save
// data), and the GC PSO system file that carries the round-1 encryption seed.
//
// Trimmed from the PSO Save Editor's src/gci.js for the quest importer: it only
// needs to recognise the system and character files on a card and decrypt a
// character file far enough to read its serial number, so the Episode III and
// Guild Card paths and the full character decoder are left out.

import { BufferView, crc32 } from "./binary.js";
import { decodeMarked } from "./text.js";
import { decryptFixedSizeSection } from "./encryption.js";

export const GCI_HEADER_SIZE = 0x2088;
// Ep1&2 character file (PSOGCCharacterFile, CharacterFileGC) data-section size.
export const CHARACTER_FILE_SIZE = 0x1156c;
const SYSTEM_FILE_SIZE = 0x11c;
const EP3_SYSTEM_FILE_SIZE = 0x12c;
const GUILD_CARD_FILE_SIZE = 0xe28c;
const EP3_CHARACTER_FILE_SIZE = 0x194b0;

export const GciDataType = {
  SYSTEM: "system",
  CHARACTER: "character",
  EP3_CHARACTER: "ep3-character",
  GUILD_CARD: "guild-card",
  UNKNOWN: "unknown",
};

export function detectGciDataType(dataSize) {
  switch (dataSize) {
    case SYSTEM_FILE_SIZE:
    case EP3_SYSTEM_FILE_SIZE:
      return GciDataType.SYSTEM;
    case CHARACTER_FILE_SIZE:
      return GciDataType.CHARACTER;
    case EP3_CHARACTER_FILE_SIZE:
      return GciDataType.EP3_CHARACTER;
    case GUILD_CARD_FILE_SIZE:
      return GciDataType.GUILD_CARD;
    default:
      return GciDataType.UNKNOWN;
  }
}

export class GciFile {
  constructor(bytes) {
    if (bytes.length <= GCI_HEADER_SIZE) {
      throw new Error("file is too small to be a .gci save file");
    }
    this.buf = new BufferView(bytes);
  }

  get gameId() { return String.fromCharCode(...this.buf.bytes_(0x00, 4)); }
  get developerId() { return String.fromCharCode(...this.buf.bytes_(0x04, 2)); }
  get internalFileName() { return decodeMarked(this.buf.bytes_(0x08, 0x20)); }
  get gameName() { return decodeMarked(this.buf.bytes_(0x40, 0x1c)); }
  get fileName() { return decodeMarked(this.buf.bytes_(0x60, 0x20)); }
  get embeddedSeed() { return this.buf.u32(0x5c, true); }

  get dataSize() { return this.buf.u32(0x2080, true); }
  get checksum() { return this.buf.u32(0x2084, true); }
  get dataType() { return detectGciDataType(this.dataSize); }

  get dataSection() {
    return this.buf.bytes_(GCI_HEADER_SIZE, this.dataSize);
  }

  get raw() {
    return this.buf.bytes;
  }
}

export class GciSystemFile {
  constructor(bytes) {
    if (bytes.length !== SYSTEM_FILE_SIZE && bytes.length !== EP3_SYSTEM_FILE_SIZE) {
      throw new Error(`expected ${SYSTEM_FILE_SIZE} (or ${EP3_SYSTEM_FILE_SIZE} for Ep3) bytes for a GC system file, got ${bytes.length}`);
    }
    this.buf = new BufferView(bytes);
  }

  get creationTimestamp() { return this.buf.u32(0x118, true); }
  get language() { return this.buf.u8(0x07); }

  // The round-1 encryption seed for the character/Guild Card files beside it.
  get round1Seed() { return this.creationTimestamp; }
}

export function decryptGciCharacterData(dataSection, round1Seed, options = {}) {
  return decryptFixedSizeSection(dataSection, round1Seed, true, options);
}
