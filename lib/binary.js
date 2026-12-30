export class BufferView {
  constructor(buffer) {
    this.bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
  }

  get length() {
    return this.bytes.length;
  }

  slice(offset, length) {
    return new BufferView(this.bytes.slice(offset, offset + length));
  }

  u8(o) {
    return this.bytes[o];
  }

  setU8(o, v) {
    this.bytes[o] = v & 0xff;
  }

  i8(o) {
    return this.view.getInt8(o);
  }

  setI8(o, v) {
    this.view.setInt8(o, v);
  }

  u16(o, be) {
    return this.view.getUint16(o, !be);
  }

  setU16(o, v, be) {
    this.view.setUint16(o, v & 0xffff, !be);
  }

  i16(o, be) {
    return this.view.getInt16(o, !be);
  }

  setI16(o, v, be) {
    this.view.setInt16(o, v, !be);
  }

  u32(o, be) {
    return this.view.getUint32(o, !be) >>> 0;
  }

  setU32(o, v, be) {
    this.view.setUint32(o, v >>> 0, !be);
  }

  u64(o, be) {
    return this.view.getBigUint64(o, !be);
  }

  setU64(o, v, be) {
    this.view.setBigUint64(o, BigInt(v), !be);
  }

  f32(o, be) {
    return this.view.getFloat32(o, !be);
  }

  setF32(o, v, be) {
    this.view.setFloat32(o, v, !be);
  }

  bytes_(o, len) {
    return this.bytes.subarray(o, o + len);
  }

  setBytes(o, arr) {
    this.bytes.set(arr, o);
  }

  hex(o, len) {
    return bytesToHex(this.bytes_(o, len));
  }

  setHex(o, len, hexStr) {
    const arr = hexToBytes(hexStr);
    if (arr.length !== len) {
      throw new Error(`expected ${len} bytes (${len * 2} hex chars), got ${arr.length}`);
    }
    this.setBytes(o, arr);
  }
}

export function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hexStr) {
  const clean = hexStr.replace(/\s+/g, "");
  if (clean.length % 2 !== 0) {
    throw new Error("hex string must have an even number of digits");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  return out;
}

export function crc32(data) {
  const table = crc32.table || (crc32.table = makeCrc32Table());
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeCrc32Table() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
}
