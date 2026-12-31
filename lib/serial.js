// Work out the player serial a download quest must be encrypted with.
//
// A quest is keyed to the player's serial number (the online Hunter's License
// number); a card only loads quests built for that serial. The authoritative
// value lives in the PSO_CHARACTER save, which is encrypted; the PSO_SYSTEM
// file beside it holds the round-1 seed that decrypts it. So reading the serial
// off a card or a .gci pair means: find the system seed, decrypt the character
// file, and read its serial field (0x1152c, 16 bytes of ASCII hex).

import { GcMemoryCard, isMemoryCardImage } from "./gcMemoryCard.js";
import {
  GciFile,
  GciSystemFile,
  GciDataType,
  CHARACTER_FILE_SIZE,
  decryptGciCharacterData,
} from "./gci.js";
import { decodeAscii } from "./text.js";

const SEGA_MAKER_ID = "8P";
const SERIAL_OFFSET = 0x1152c;
const SERIAL_LENGTH = 0x10;
const M = 0xffffffff;

// The serial as stored in the character file is ASCII hex (what the game writes
// from the Hunter's License number); its numeric value keys the cipher. The game
// parses it with sscanf(serial_number, "%08x") (TAdEnterSerialAccessGC::
// parse_serial_value), i.e. the first up to 8 hex digits, so the cipher key is
// those 8 digits. Parsing the whole field would overflow a 16-char string past
// JS float precision and give the wrong key.
function serialFromDecryptedCharacter(decrypted) {
  const text = decodeAscii(decrypted.subarray(SERIAL_OFFSET, SERIAL_OFFSET + SERIAL_LENGTH)).trim();
  if (!text) return { serial: 0, serialText: "0" };
  const key = text.slice(0, 8);
  const value = parseInt(key, 16);
  if (!Number.isFinite(value)) throw new Error(`the character save's serial ${JSON.stringify(text)} is not a hex value`);
  return { serial: value >>> 0, serialText: text };
}

// Try each candidate system seed until one decrypts the character (its stored
// CRC then checks out), and read the serial from the result.
function readSerial(characterSection, seeds) {
  for (const seed of seeds) {
    try {
      const decrypted = decryptGciCharacterData(characterSection, seed >>> 0);
      return serialFromDecryptedCharacter(decrypted);
    } catch {
      /* wrong seed: CRC mismatch, try the next */
    }
  }
  return null;
}

// From a whole memory-card image. Returns { serial, serialText, detail } or
// throws with a clear reason.
export function serialFromCard(imageBytes) {
  if (!isMemoryCardImage(imageBytes)) throw new Error("that file is not a GameCube memory card image");
  const card = new GcMemoryCard(imageBytes);
  const systems = [];
  const characters = [];
  for (const file of card.files) {
    if (file.makerId !== SEGA_MAKER_ID) continue;
    let gci;
    try {
      gci = new GciFile(file.extract());
    } catch {
      continue;
    }
    if (gci.dataType === GciDataType.SYSTEM) systems.push({ file, gci });
    else if (gci.dataType === GciDataType.CHARACTER) characters.push({ file, gci });
  }
  if (characters.length === 0) {
    throw new Error("no Episode I & II character file (PSO_CHARACTER) was found on this card");
  }
  if (systems.length === 0) {
    throw new Error("no PSO_SYSTEM file was found on this card, so the character save can't be decrypted");
  }
  const seeds = systems.map((s) => new GciSystemFile(s.gci.dataSection).round1Seed);
  for (const { file } of characters) {
    const section = new GciFile(file.extract()).dataSection;
    const result = readSerial(section, seeds);
    if (result) {
      return { ...result, detail: `read from ${file.filename} (${file.gameId}) on the card` };
    }
  }
  throw new Error("found a character file but none of the card's system files decrypted it");
}

// From a separate system .gci and character .gci.
export function serialFromGciPair(systemBytes, characterBytes) {
  const system = new GciFile(systemBytes);
  if (system.dataType !== GciDataType.SYSTEM) throw new Error("the system file is not a PSO_SYSTEM .gci");
  const character = new GciFile(characterBytes);
  if (character.dataType !== GciDataType.CHARACTER) {
    throw new Error("the character file is not an Episode I & II PSO_CHARACTER .gci");
  }
  const seed = new GciSystemFile(system.dataSection).round1Seed;
  const result = readSerial(character.dataSection, [seed]);
  if (!result) throw new Error("the character save did not decrypt with this system file (wrong pair?)");
  return { ...result, detail: `read from ${character.fileName?.text || "the character .gci"}` };
}

// From a character .gci plus a round-1 seed entered by hand (hex).
export function serialFromCharacterAndSeed(characterBytes, seed) {
  const character = new GciFile(characterBytes);
  if (character.dataType !== GciDataType.CHARACTER) {
    throw new Error("the character file is not an Episode I & II PSO_CHARACTER .gci");
  }
  const result = readSerial(character.dataSection, [seed >>> 0]);
  if (!result) throw new Error("the character save did not decrypt with that seed");
  return { ...result, detail: "read from the character .gci with the seed you entered" };
}

// A serial typed in directly, as the game shows it on the Hunter's License
// (decimal). `offline` means serial 0.
export function serialFromManual(text, { hex = false } = {}) {
  const trimmed = String(text).trim();
  if (!trimmed) throw new Error("enter a serial number");
  const value = parseInt(trimmed, hex ? 16 : 10);
  if (!Number.isFinite(value)) throw new Error(`${JSON.stringify(trimmed)} is not a ${hex ? "hex" : "decimal"} number`);
  return { serial: (value & M) >>> 0, serialText: trimmed, detail: "entered by hand" };
}

export { CHARACTER_FILE_SIZE };
