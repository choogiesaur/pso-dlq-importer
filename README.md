# PSO Download Quest Importer

A browser tool that puts a custom **download quest** onto a *Phantasy Star
Online* Episode I & II **GameCube** memory card, keyed to your character so the
game will load it. Everything runs client-side — no file is ever uploaded
anywhere.

It's a JavaScript port of the `quest_util` tools in
[pso-utils](https://github.com/choogiesaur/pso-utils), and shares the look of
the [PSO Save Editor](https://www.firas.casa/pso-save-editor/web/). GameCube
only (no Dreamcast).

## What it does

1. **Read your serial.** A download quest is encrypted with your player serial,
   so a card only loads quests built for it. Drop a whole Dolphin **`.raw`**
   memory card, or your **`PSO_SYSTEM` + `PSO_CHARACTER` `.gci`** pair, and the
   serial is read automatically — or type it in by hand (the number on your
   Hunter's License), or choose offline (serial 0).
2. **Load the quest.** A GameCube quest **`.qst`** (online or download), or the
   quest's **`.bin` + `.dat`** pair. PRS-compressed or raw is detected
   automatically. Or pick one of the **bundled example quests** from the
   dropdown instead of supplying your own.
3. **Quest details.** The quest's **name**, **short description** and **long
   description** are read from its header and filled into editable fields — tweak
   any of them before converting — along with the game language it lists under.
4. **Banner & icon.** Optionally upload a **banner image** (96 × 32, a 3 : 1
   strip — any picture is scaled to fit and cropped if its shape doesn't match)
   and a custom icon (32 × 32), with a live preview. The defaults are the stock
   PSO Episode I & II banner and a download-arrow icon.
5. **Generate.** Download the two encrypted **`.gci`** files, or import the
   quest straight into the loaded `.raw` card and download the new card. A small
   card can be **grown** (up to 64 Mbit) in place, keeping every existing save.

## Running it locally

Plain ES modules, no build step, but browsers block `file://` module imports,
so serve the directory over HTTP:

```sh
python3 -m http.server 8000
# then open http://localhost:8000/
```

## Hosting on GitHub Pages

`index.html` is at the repository root and every path is relative, so it works
at any base path. In the repo's **Settings → Pages**, choose **Deploy from a
branch**, branch `main`, folder `/ (root)`.

## Getting files on and off real hardware

Use [GCMM](https://www.gc-forever.com/wiki/index.php?title=Memory_Card) or Swiss
to dump your memory card to a `.raw` and to copy the generated `.gci` files back
onto the card.

## Layout

```
index.html         the tool (five steps)
app.js             UI wiring
quests/            bundled example quests + quests.json manifest
style*.css         theme (shared with the PSO Save Editor) + this tool's layout
lib/
  quest.js         build the encrypted download-quest .gci pair; parse .qst
  cardImport.js    add .gci files to a .raw card; grow a card
  serial.js        read the player serial from a card or .gci pair
  banner.js        picture → GameCube RGB5A3 banner/icon (scale + crop)
  prs.js           PRS compression
  encryption.js    PSO V2 keystream + shuffle tables  ┐ shared, unchanged,
  gci.js           .gci / system-file parsing          │ from the PSO Save
  gcMemoryCard.js  memory-card directory/BAT reader     │ Editor
  binary.js text.js  helpers                           ┘
  download.js      Save-dialog / download helper
```

## How it's verified

The quest cipher, card-file format and PRS compressor are the delicate part,
and a quest the console rejects is useless. The build, card-import, card-grow
and `.qst`-parse paths were checked **byte-for-byte** against `pso-utils`'
proven Python tools (feeding both the same inputs and the same random seeds);
the serial reader was checked against the PSO Save Editor's GameCube save
fixtures. A correctly built file is still only confirmed for sure by a real load
on the console or an emulator.

Built on the file-format reverse-engineering in
[pso-utils](https://github.com/choogiesaur/pso-utils) (on-card format and
ciphers from [zeroz41/pso-decomp](https://github.com/zeroz41/pso-decomp)).
