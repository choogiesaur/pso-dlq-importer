function trimNulls(bytes) {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  return bytes.subarray(0, end);
}

const latin1Decoder = new TextDecoder("latin1");
const latin1Encoder = {
  encode(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  },
};

export function decodeAscii(bytes) {
  return latin1Decoder.decode(trimNulls(bytes));
}

export function encodeAscii(str, maxBytes) {
  const out = new Uint8Array(maxBytes);
  const encoded = latin1Encoder.encode(str);
  out.set(encoded.subarray(0, maxBytes), 0);
  return out;
}

let sjisDecoder = null;
function getSjisDecoder() {
  if (sjisDecoder === null) {
    try {
      sjisDecoder = new TextDecoder("shift_jis", { fatal: false });
    } catch {
      sjisDecoder = false;
    }
  }
  return sjisDecoder || null;
}

export function decodeSjis(bytes) {
  const decoder = getSjisDecoder();
  if (!decoder) return null;
  try {
    return decoder.decode(trimNulls(bytes));
  } catch {
    return null;
  }
}

export function encodeSjis(str, maxBytes) {
  try {
    const encoded = new TextEncoder().encode(str);
    const out = new Uint8Array(maxBytes);
    out.set(encoded.subarray(0, maxBytes), 0);
    return out;
  } catch {
    return null;
  }
}

// PSO "MARKED" text fields: optionally prefixed with a tab char followed by
// 'J' (Japanese/SJIS) or 'E' (English/Latin-1) to override the default
// encoding for the field. See newserv's src/Text.hh (pstring<MARKED>).
export function decodeMarked(bytes) {
  const trimmed = trimNulls(bytes);
  let offset = 0;
  let language = "latin1";
  if (trimmed[0] === 0x09 && (trimmed[1] === 0x4a || trimmed[1] === 0x45)) {
    language = trimmed[1] === 0x4a ? "sjis" : "latin1";
    offset = 2;
  }
  const rest = trimmed.subarray(offset);
  if (language === "sjis") {
    const decoded = decodeSjis(rest);
    if (decoded !== null) return { text: decoded, language };
    return { text: null, language, raw: bytesToHexLocal(rest) };
  }
  return { text: latin1Decoder.decode(rest), language };
}

function bytesToHexLocal(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

export function encodeMarked(str, maxBytes, language = "latin1") {
  const out = new Uint8Array(maxBytes);
  if (language === "sjis") {
    out[0] = 0x09;
    out[1] = 0x4a;
    const body = encodeSjis(str, maxBytes - 2);
    if (body) out.set(body, 2);
    return out;
  }
  const body = latin1Encoder.encode(str);
  out.set(body.subarray(0, maxBytes), 0);
  return out;
}

// Text typed in game, such as an info board: the game starts it with a language
// mark unless it's empty, and it needs a terminator.
export function encodeMessage(str, maxBytes) {
  const out = new Uint8Array(maxBytes);
  if (str !== "") out.set(latin1Encoder.encode(`\tE${str}`).subarray(0, maxBytes - 1));
  return out;
}
