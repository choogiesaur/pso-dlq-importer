"""Open PSO GameCube quest files and read their metadata.

Supports:
  * .bin / .dat        raw or PRS-compressed quest files (the .bin carries the
                       header; the .dat is the map/enemy layout)
  * .qst               online (0x44/0x13) or download (0xA6/0xA7) quest archive
  * .gci               a memory-card download quest (two files: even index =
                       .bin, odd = .dat). Decrypts with an embedded key, the
                       "plain"/unencrypted-PRS form, or an explicit serial.

Episode byte: 0 = Episode I, 1 = Episode II, 2 = Episode IV (Blue Burst).
"""

import os
import re
import struct

from . import prs
from .crypto import (apply_rng_cipher, crc32, crypt_data_le, shuffle,
                     xor_words_be)

CARD_HEADER = 0x2048          # CardSaveHeader size, payload starts here
GCI_DIR = 0x40               # .gci directory entry before the card data


# ---------------------------------------------------------------- bin header
def _text(data, off, length):
    """Read a NUL-terminated single-byte text field; newline -> '\\n'."""
    raw = bytes(data[off:off + length])
    nul = raw.find(0)
    if nul >= 0:
        raw = raw[:nul]
    out = []
    for b in raw:
        if b in (0x0A, 0x0D):
            out.append("\n")
        elif 0x20 <= b < 0x7F:
            out.append(chr(b))
        elif b >= 0x80:
            out.append(raw[raw.index(b):raw.index(b) + 1].decode("latin-1"))
        # else drop other control bytes (colour codes etc.)
    return "".join(out).strip()


def valid_bin(d):
    if not d or len(d) < 0x34:
        return False
    code_off, func_off = struct.unpack_from("<II", d, 0)
    if not (0 < code_off <= len(d) and 0 < func_off <= len(d)):
        return False
    if d[0x13] not in (0, 1, 2):
        return False
    name = _text(d, 0x14, 32)
    return len(name) > 0


def bin_metadata(d):
    """Pull the QuestBinHeader fields from a decompressed .bin."""
    code_off, func_off, size = struct.unpack_from("<III", d, 0)
    ep = d[0x13]
    return {
        "name": _text(d, 0x14, 32),
        "episode": {0: "Episode I", 1: "Episode II", 2: "Episode IV (BB)"}.get(ep, "? (%d)" % ep),
        "episode_byte": ep,
        "language": d[0x10],
        "download_type": d[0x11],
        "quest_number": d[0x12],
        "short_description": _text(d, 0x34, 128),
        "long_description": _text(d, 0xB4, 288),
        "code_offset": code_off,
        "function_table_offset": func_off,
        "size_field": size,
        "decompressed_size": len(d),
    }


# ---------------------------------------------------------------- PRS helpers
def as_bin(raw):
    """Return (decompressed_bin, how) for a .bin stored raw or PRS-compressed."""
    if valid_bin(raw):
        return raw[:struct.unpack_from("<I", raw, 8)[0] or len(raw)], "raw"
    out, _eof = prs.decompress(raw, limit=0x60000)
    if valid_bin(out):
        sz = struct.unpack_from("<I", out, 8)[0]
        return out[:sz or len(out)], "prs"
    return None, "?"


# ---------------------------------------------------------------- download quest decode
def decode_card_payload(payload, serial):
    """Reverse the three encryption layers of a card download quest.

    Returns (inner, crc_ok).  inner = [decSize LE][seed LE][PRS].
    """
    p = shuffle(payload, serial, inverse=True)
    p = apply_rng_cipher(p, serial)
    s0 = struct.unpack_from(">I", p, 0)[0]
    p = xor_words_be(p, s0, start=4)
    stored = struct.unpack_from(">I", p, 4)[0]
    zeroed = bytearray(p)
    struct.pack_into(">I", zeroed, 4, 0)
    return p[8:], crc32(zeroed) == stored


def decode_inner(inner):
    """inner = [decSize LE][seed LE][PRS]; returns (decompressed_bin, decSize)."""
    dec_size, seed = struct.unpack_from("<II", inner, 0)
    stream = crypt_data_le(inner[8:], seed)
    # Real decompressed size is the stored field minus 8 for Sega quests;
    # prefer the stream's own end marker, fall back to the capped size.
    out, eof = prs.decompress(stream, limit=max(0, dec_size))
    real = max(0, dec_size - 8)
    if not eof and real and len(out) > real:
        out = out[:real]
    return out, dec_size


def _gci_payload(data):
    card = data[GCI_DIR:]
    size = struct.unpack_from(">i", card, 0x2040)[0]
    return card[CARD_HEADER:CARD_HEADER + size]


def decode_gci(data, serial=None):
    """Decode one download-quest .gci. Tries, in order: an embedded key at card
    offset 0x1C, the explicit `serial`, then the unencrypted-PRS ("plain") form.

    Returns (decompressed_bytes, info). info has 'method' and 'crc_ok'.
    """
    payload = _gci_payload(data)
    embedded = struct.unpack_from(">I", data, 0x5C)[0]
    attempts = []
    if embedded:
        attempts.append(("embedded key 0x%08X" % embedded, embedded))
    if serial is not None:
        attempts.append(("serial %d (0x%08X)" % (serial, serial & 0xFFFFFFFF), serial & 0xFFFFFFFF))
    for label, s in attempts:
        inner, crc_ok = decode_card_payload(payload, s)
        if crc_ok:
            out, dsz = decode_inner(inner)
            return out, {"method": label, "crc_ok": True, "dec_size_field": dsz}
    # plain / unencrypted-PRS form: payload = [8 bytes][decSize][seed=0][PRS]
    out, dsz = decode_inner(payload[8:])
    return out, {"method": "plain (unencrypted PRS)", "crc_ok": None, "dec_size_field": dsz}


# ---------------------------------------------------------------- .qst
def _qst_name(data, off, length=16):
    end = off
    while end < off + length and data[end] != 0:
        end += 1
    return bytes(data[off:end]).decode("latin-1", "replace")


def parse_qst(data):
    """Extract the embedded files from a GameCube/DC .qst.

    Returns (files, download). A .qst is a stream of PSO commands: open-file
    (0x44 online / 0xA6 download) then write-file chunks (0x13 / 0xA7) of up to
    0x400 bytes. Ported from lib/quest.js parseQst.
    """
    if len(data) < 4 or data[0] not in (0x44, 0xA6) or struct.unpack_from("<H", data, 2)[0] != 0x3C:
        raise ValueError("not a GameCube/DC .qst (PC, Blue Burst and Xbox .qst are not supported)")
    download = data[0] == 0xA6
    OPEN, WRITE = 0x38, 0x414
    files = {}               # name -> {"size": int, "blocks": [(index, bytes)]}
    pos, n = 0, len(data)
    while pos + 4 <= n:
        cmd, flag = data[pos], data[pos + 1]
        base = pos + 4
        if cmd in (0x44, 0xA6):
            if base + OPEN > n:
                break
            name = _qst_name(data, base + 0x24)
            size = struct.unpack_from("<I", data, base + 0x34)[0]
            files.setdefault(name, {"size": size, "blocks": []})
            pos = base + OPEN
        elif cmd in (0x13, 0xA7):
            if base + WRITE > n:
                break
            name = _qst_name(data, base)
            dsize = struct.unpack_from("<I", data, base + 0x410)[0]
            if dsize > 0x400:
                raise ValueError("a .qst write command has a bad chunk size (0x%X)" % dsize)
            files.setdefault(name, {"size": 0, "blocks": []})["blocks"].append(
                (flag, bytes(data[base + 0x10:base + 0x10 + dsize])))
            pos = base + WRITE
        else:
            raise ValueError("unexpected command 0x%X in the .qst at offset %d" % (cmd, pos))
        pos = (pos + 3) & ~3
    out = {}
    for name, f in files.items():
        if any(i != 0 for i, _ in f["blocks"]):
            buf = bytearray(f["size"])
            for i, ch in f["blocks"]:
                buf[i * 0x400:i * 0x400 + len(ch)] = ch
            out[name] = bytes(buf[:f["size"]])
        else:
            buf = b"".join(ch for _, ch in f["blocks"])
            out[name] = buf[:f["size"]] if f["size"] else buf
    return out, download


def decode_dlq(blob):
    """Unwrap a download-quest file from a download .qst: [decSize LE][seed LE]
    [PRS, xor'd with seed]. Returns the (still PRS-compressed) stream."""
    if len(blob) < 8:
        raise ValueError("download-quest file too short")
    dec_size, seed = struct.unpack_from("<II", blob, 0)
    return crypt_data_le(blob[8:], seed)


# ---------------------------------------------------------------- top-level open
def _pair_for(path):
    """Given one .gci/.bin/.dat path, find its partner by the trailing index."""
    d = os.path.dirname(path)
    base = os.path.basename(path)
    m = re.search(r"(\d+)(\.[^.]+)$", base)
    if not m:
        return None
    idx = int(m.group(1))
    partner = idx + 1 if idx % 2 == 0 else idx - 1
    width = len(m.group(1))
    cand = base[:m.start(1)] + str(partner).zfill(width) + m.group(2)
    p = os.path.join(d, cand)
    return p if os.path.exists(p) else None


def open_quest(path, serial=None, partner=None):
    """Open a quest file and return a metadata dict (and the decoded bin).

    `path` is a .qst, .bin, or .gci. For .bin/.gci a .dat partner is auto-found
    (or pass `partner`). `serial` (decimal) is tried for serial-encrypted files.
    """
    with open(path, "rb") as f:
        data = f.read()
    ext = os.path.splitext(path)[1].lower()
    info = {"path": path, "file_size": len(data), "format": ext}

    if ext == ".qst":
        files, download = parse_qst(data)
        info["format"] = ".qst (%s)" % ("download" if download else "online")
        info["embedded_files"] = {k: len(v) for k, v in files.items()}
        binname = next((k for k in files if k.lower().endswith(".bin")), None)
        if binname:
            stream = decode_dlq(files[binname]) if download else files[binname]
            b, how = as_bin(stream)
            if b:
                info.update(bin_metadata(b))
                info["bin_storage"] = how
        return info

    if ext == ".gci":
        idx = re.search(r"(\d+)\.gci$", path.lower())
        is_bin = (int(idx.group(1)) % 2 == 0) if idx else True
        if not is_bin:                      # a .dat .gci on its own: show its pair's bin
            partner = partner or _pair_for(path)
            if partner:
                return open_quest(partner, serial=serial)
            info["note"] = "This is a .dat half; open its .bin (even-indexed) partner."
            return info
        out, meta = decode_gci(data, serial=serial)
        info["decode"] = meta
        if valid_bin(out):
            info.update(bin_metadata(out))
        else:
            info["note"] = ("could not decode as a quest "
                            "(wrong serial? this file may need your card's serial)")
        partner = partner or _pair_for(path)
        info["dat_partner"] = os.path.basename(partner) if partner else None
        return info

    # .bin / .dat / raw
    b, how = as_bin(data)
    if b:
        info.update(bin_metadata(b))
        info["bin_storage"] = how
        partner = partner or _pair_for(path)
        info["dat_partner"] = os.path.basename(partner) if partner else None
    else:
        info["note"] = "no quest header here (a .dat map, or an encrypted/unknown file)"
    return info
