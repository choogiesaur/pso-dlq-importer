# tools — PSO quest decoder & viewer

A small, dependency-free Python toolkit for decoding and inspecting Phantasy
Star Online (GameCube) quest files. It is a port of the decryption logic in
this repo's browser app (`lib/encryption.js`, `lib/prs.js`, `lib/quest.js`),
verified byte-for-byte against real quests.

Requires Python 3.8+ and `tkinter` (bundled with the python.org macOS build and
most Linux `python3-tk` packages). No third-party packages.

## What it opens

| Format        | Notes                                                           |
|---------------|-----------------------------------------------------------------|
| `.qst`        | Online (`0x44`) or download (`0xA6`) GameCube/DC quest archives |
| `.bin`/`.dat` | Raw or PRS-compressed quest files (the `.bin` holds the header) |
| `.gci`        | Memory-card download quests — even index = `.bin`, odd = `.dat` |

Three `.gci` encryptions are handled automatically:

1. **Embedded key** — the "Decryption Key Enabler" packs: each file carries its
   own key at card offset `0x1C`.
2. **Unencrypted PRS** — the "PRS Compression Enabler" packs: no outer crypto.
3. **Serial-encrypted** — quests saved onto a real card are locked to that
   card's serial. Pass the serial (decimal, as the Hunter's License shows it,
   or `0x`-hex) and it is tried automatically.

## GUI

```sh
python3 quest_viewer.py            # then File ▸ Open
python3 quest_viewer.py quest*.gci # or pass files / a folder on the command line
```

Type your card serial in the **Serial** box for quests saved on your own card.
`.gci` / `.bin`+`.dat` pairs collapse to one entry each.

## Command line

```sh
python3 quest_info.py PSOTools.qst
python3 quest_info.py --serial 1457546382 8P-GPOE-PSO______008.gci
```

## As a library

```python
from pso_quest import open_quest, decode_gci

meta = open_quest("quest.qst")                       # -> dict of metadata
meta = open_quest("file.gci", serial=1457546382)     # serial-encrypted card quest

with open("file.gci", "rb") as f:
    raw_bin, info = decode_gci(f.read(), serial=1457546382)
```

### Module layout

- `pso_quest/crypto.py` — SubtractiveRng, shuffle, the RNG/XOR ciphers (with the
  partial-tail fix Sega's non-4-aligned streams need), CRC32.
- `pso_quest/prs.py` — PRS decompression (end-marker or size-capped).
- `pso_quest/formats.py` — `.gci` / `.qst` / `.bin` parsing and the
  `QuestBinHeader` metadata reader. `open_quest()` is the entry point.

Episode byte: `0` = Episode I, `1` = Episode II, `2` = Episode IV (Blue Burst).
