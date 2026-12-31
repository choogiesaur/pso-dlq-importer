"""PRS (LZ + control-bit) decompression for PSO quest data.

Mirrors PrsDecoder::prs_decompress in zeroz41/pso-decomp. Control bits are read
LSB-first, one byte at a time:

    bit 1              -> copy one literal byte
    bit 0, bit 0       -> short copy: 2 size bits + 1 offset byte
    bit 0, bit 1       -> long copy:  2 bytes (13-bit offset, 3-bit size),
                          optional extra length byte; 0x0000 ends the stream
"""


def decompress(data, limit=None):
    """Decompress a PRS stream.

    Returns (output_bytes, hit_eof). Stops at the 0x0000 end marker, or when
    `limit` output bytes have been produced (used for Sega download quests,
    whose streams often have no end marker and rely on the stored size).
    """
    out = bytearray()
    src = 0
    control = 0
    bits_left = 0
    n = len(data)

    def read_byte():
        nonlocal src
        b = data[src] if src < n else 0
        src += 1
        return b

    def read_bit():
        nonlocal control, bits_left
        if bits_left == 0:
            control = read_byte()
            bits_left = 8
        bit = control & 1
        control >>= 1
        bits_left -= 1
        return bit

    cap = limit if limit is not None else (1 << 24)
    while True:
        while read_bit():
            out.append(read_byte())
            if len(out) >= cap:
                return bytes(out), False
        if read_bit():
            lo = read_byte()
            hi = read_byte()
            if (hi | lo) == 0:
                return bytes(out), True          # end-of-stream marker
            offset = ((hi << 5) | (lo >> 3)) - 0x2000
            size = lo & 7
            size = size + 2 if size else read_byte() + 1
        else:
            size = (read_bit() << 1) + read_bit() + 2
            offset = read_byte() - 0x100
        pos = len(out) + offset
        for _ in range(size):
            out.append(out[pos] if 0 <= pos < len(out) else 0)
            pos += 1
        if len(out) >= cap:
            return bytes(out), False
        if src > n + 8:
            return bytes(out), False
