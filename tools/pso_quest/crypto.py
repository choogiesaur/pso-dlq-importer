"""PSO GameCube download-quest crypto primitives.

Ported from the pso-dlq-importer JS (lib/encryption.js, lib/quest.js) and
cross-checked against zeroz41/pso-decomp and pso-utils. All verified byte-exact
against real quests (e.g. a pack-1 Requiem round-trips to the library copy).

A download quest's card payload is three layers over an inner blob:

    shuffle( apply_rng( xor_s0( [s0 BE][crc32 BE][inner] ) ) )      with the serial

and the inner is:

    [decompressed_size LE][seed LE][PRS, little-endian word XOR with seed]

To decode: unshuffle -> apply_rng (self-inverse) -> read s0 -> un-xor from
offset 4 -> check crc -> inner = payload[8:] -> un-xor PRS with seed.
"""

import struct

M = 0xFFFFFFFF


def _s32(x):
    x &= M
    return x - 0x100000000 if x & 0x80000000 else x


class Rng:
    """SubtractiveRng (src/pso/system/SubtractiveRng.cpp)."""

    def __init__(self, seed=0):
        self.table = [0] * 56
        self.set_seed(seed)

    def set_seed(self, seed):
        seed = _s32(seed)
        t = self.table
        t[55] = seed
        prev = 1
        for i in range(1, 55):
            idx = (21 * i) % 55
            t[idx] = prev
            prev = _s32(seed - prev)
            seed = t[idx]
        for _ in range(4):
            self.refill()
        self.pos = 55

    def refill(self):
        t = self.table
        for i in range(1, 25):
            t[i] = _s32(t[i] - t[i + 31])
        for i in range(25, 56):
            t[i] = _s32(t[i] - t[i - 24])

    def next(self):
        last = self.pos
        self.pos = last + 1
        if last + 1 > 55:
            self.refill()
            self.pos = 1
        return self.table[self.pos] & M

    def range(self, x):
        return ((x * (self.next() >> 16)) >> 16) & 0xFFFF

    def make_shuffle(self):
        perm = list(range(256))
        unperm = [0] * 256
        for i in range(255, -1, -1):
            idx = self.range(i + 1)
            v = perm[idx]
            perm[idx] = perm[i]
            unperm[v] = i
            perm[i] = v
        return perm, unperm


def apply_rng_cipher(buf, seed):
    """data[i] = next() - data[i] over big-endian words (self-inverse)."""
    r = Rng(seed)
    n = len(buf) // 4
    ws = list(struct.unpack(">%dI" % n, bytes(buf[:n * 4])))
    for i in range(n):
        ws[i] = (r.next() - ws[i]) & M
    out = bytearray(buf)
    out[:n * 4] = struct.pack(">%dI" % n, *ws)
    return bytes(out)


def xor_words_be(buf, seed, start=0):
    """data[i] ^= next() over big-endian words, from byte offset `start`."""
    r = Rng(seed)
    out = bytearray(buf)
    o = start
    while o + 4 <= len(out):
        w = struct.unpack_from(">I", out, o)[0] ^ r.next()
        struct.pack_into(">I", out, o, w & M)
        o += 4
    return bytes(out)


def crypt_data_le(buf, seed):
    """The inner PRS cipher: data[i] ^= next() over LITTLE-endian words.

    The final partial word (when len % 4 != 0) continues the keystream,
    low byte first -- Sega's packers leave non-4-aligned streams, and skipping
    the tail loses the PRS end marker so the decompressor runs away.
    """
    if (seed & M) == 0:
        return bytes(buf)                     # seed 0 = identity (pack-2 "plain")
    r = Rng(seed)
    out = bytearray(buf)
    o = 0
    while o + 4 <= len(out):
        w = struct.unpack_from("<I", out, o)[0] ^ r.next()
        struct.pack_into("<I", out, o, w & M)
        o += 4
    rem = len(out) - o
    if rem:
        kw = r.next()
        for i in range(rem):
            out[o + i] ^= (kw >> (8 * i)) & 0xFF
    return bytes(out)


def shuffle(buf, seed, inverse):
    """Shuffle/unshuffle 256-byte blocks; a short final block is left as is."""
    r = Rng(seed)
    perm, unperm = r.make_shuffle()
    p = unperm if inverse else perm
    out = bytearray(buf)
    for blk in range(len(buf) >> 8):
        base = blk << 8
        for i in range(256):
            out[base + p[i]] = buf[base + i]
    return bytes(out)


def crc32(data):
    """calc_crc32_bitwise (polynomial 0xEDB88320)."""
    crc = 0xFFFFFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ 0xEDB88320 if crc & 1 else crc >> 1
    return crc ^ 0xFFFFFFFF
