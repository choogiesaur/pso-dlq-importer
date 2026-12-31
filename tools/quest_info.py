#!/usr/bin/env python3
"""Print PSO quest metadata on the terminal (the GUI's headless companion).

Usage:
    python3 quest_info.py FILE [FILE ...]
    python3 quest_info.py --serial 1457546382 quest*.gci

A serial (decimal, or 0x-hex) is only needed for .gci quests saved onto your
own memory card; embedded-key and unencrypted-PRS packs decode without one.
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pso_quest import open_quest   # noqa: E402

ORDER = ["name", "episode", "quest_number", "language", "format", "bin_storage",
         "decompressed_size", "size_field", "file_size", "dat_partner",
         "embedded_files", "short_description", "long_description", "note"]


def parse_serial(text):
    if text is None:
        return None
    return int(text, 16) if text.lower().startswith("0x") else int(text, 10)


def main():
    ap = argparse.ArgumentParser(description="Show PSO GameCube quest metadata.")
    ap.add_argument("files", nargs="+")
    ap.add_argument("--serial", help="card serial (decimal or 0x-hex) for serial-encrypted .gci")
    args = ap.parse_args()
    serial = parse_serial(args.serial) if args.serial else None

    for path in args.files:
        print("=" * 70)
        print(os.path.basename(path))
        try:
            meta = open_quest(path, serial=serial)
        except Exception as exc:                 # noqa: BLE001
            print("  ERROR %s: %s" % (type(exc).__name__, exc))
            continue
        for key in ORDER:
            if key not in meta or meta[key] in (None, ""):
                continue
            val = meta[key]
            if isinstance(val, dict):
                val = ", ".join("%s=%s" % (k, v) for k, v in val.items())
            if isinstance(val, str) and "\n" in val:
                val = val.replace("\n", "\n" + " " * 20)
            print("  %-18s %s" % (key + ":", val))
        dec = meta.get("decode")
        if dec:
            crc = {True: "verified", False: "MISMATCH", None: "n/a"}[dec.get("crc_ok")]
            print("  %-18s %s (crc %s)" % ("decryption:", dec.get("method"), crc))


if __name__ == "__main__":
    main()
