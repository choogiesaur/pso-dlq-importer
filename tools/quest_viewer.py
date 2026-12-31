#!/usr/bin/env python3
"""PSO Quest Viewer - a small GUI to open PSO GameCube quest files and read
their metadata.

Opens:
  * .qst                  online or download quest archives
  * .bin / .dat           raw or PRS-compressed quest files
  * .gci                  memory-card download quests (even index = .bin)

Serial-encrypted .gci (quests saved onto your own card) need your card's
serial number - type it in the Serial box (decimal, as the Hunter's License
shows it, or 0x-hex) and it is tried automatically. Embedded-key and
unencrypted-PRS packs decode with no serial.

Run:  python3 quest_viewer.py [file ...]
"""

import os
import sys

import tkinter as tk
from tkinter import filedialog, ttk

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pso_quest import open_quest   # noqa: E402

FIELDS = [
    ("name", "Quest name"),
    ("episode", "Episode"),
    ("quest_number", "Quest number"),
    ("language", "Language code"),
    ("short_description", "Short description"),
    ("long_description", "Long description"),
    ("format", "File format"),
    ("bin_storage", "Bin storage"),
    ("decompressed_size", "Decompressed size"),
    ("size_field", "Header size field"),
    ("file_size", "File size on disk"),
    ("dat_partner", "Map (.dat) partner"),
    ("embedded_files", "Embedded files"),
]


def parse_serial(text):
    text = text.strip()
    if not text:
        return None
    try:
        return int(text, 16) if text.lower().startswith("0x") else int(text, 10)
    except ValueError:
        return None


class Viewer(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("PSO Quest Viewer")
        self.geometry("920x620")
        self.minsize(760, 480)
        self.quests = []          # list of (label, metadata dict)

        bar = ttk.Frame(self, padding=(10, 8))
        bar.pack(fill="x")
        ttk.Button(bar, text="Open files\u2026", command=self.open_files).pack(side="left")
        ttk.Button(bar, text="Open folder\u2026", command=self.open_folder).pack(side="left", padx=(6, 0))
        ttk.Label(bar, text="Serial:").pack(side="left", padx=(16, 4))
        self.serial_var = tk.StringVar()
        e = ttk.Entry(bar, textvariable=self.serial_var, width=14)
        e.pack(side="left")
        e.bind("<Return>", lambda _e: self.reload())
        ttk.Button(bar, text="Apply", command=self.reload).pack(side="left", padx=(6, 0))
        ttk.Label(bar, text="(for quests saved on your own card)",
                  foreground="#888").pack(side="left", padx=(8, 0))

        pane = ttk.PanedWindow(self, orient="horizontal")
        pane.pack(fill="both", expand=True, padx=10, pady=(0, 10))

        left = ttk.Frame(pane)
        cols = ("episode", "format")
        self.tree = ttk.Treeview(left, columns=cols, show="tree headings", selectmode="browse")
        self.tree.heading("#0", text="Quest")
        self.tree.heading("episode", text="Ep")
        self.tree.heading("format", text="Format")
        self.tree.column("#0", width=240, anchor="w")
        self.tree.column("episode", width=60, anchor="w")
        self.tree.column("format", width=120, anchor="w")
        sb = ttk.Scrollbar(left, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=sb.set)
        self.tree.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")
        self.tree.bind("<<TreeviewSelect>>", self.on_select)
        pane.add(left, weight=2)

        right = ttk.Frame(pane)
        self.detail = tk.Text(right, wrap="word", width=50, state="disabled",
                              font=("Menlo", 12), padx=10, pady=10,
                              background="#1e1e1e", foreground="#e6e6e6",
                              insertbackground="#e6e6e6")
        dsb = ttk.Scrollbar(right, orient="vertical", command=self.detail.yview)
        self.detail.configure(yscrollcommand=dsb.set)
        self.detail.pack(side="left", fill="both", expand=True)
        dsb.pack(side="right", fill="y")
        self.detail.tag_configure("h", foreground="#7ec8ff", font=("Menlo", 12, "bold"))
        self.detail.tag_configure("warn", foreground="#ffb86c")
        self.detail.tag_configure("ok", foreground="#8aff8a")
        pane.add(right, weight=3)

        self.status = ttk.Label(self, text="Open a .qst, .bin/.dat or .gci file.",
                                relief="sunken", anchor="w", padding=(8, 3))
        self.status.pack(fill="x", side="bottom")

        self._paths = []

    # ---------------------------------------------------------------- opening
    def open_files(self):
        paths = filedialog.askopenfilenames(
            title="Open quest files",
            filetypes=[("PSO quests", "*.qst *.bin *.dat *.gci"),
                       ("All files", "*.*")])
        if paths:
            self._paths = list(paths)
            self.reload()

    def open_folder(self):
        d = filedialog.askdirectory(title="Open a folder of quests")
        if d:
            self._paths = [os.path.join(d, f) for f in sorted(os.listdir(d))
                           if f.lower().endswith((".qst", ".bin", ".gci"))]
            self.reload()

    def reload(self):
        serial = parse_serial(self.serial_var.get())
        if self.serial_var.get().strip() and serial is None:
            self.set_status("Serial must be a number (decimal) or 0x-hex.", warn=True)
            return
        # Collapse .gci/.bin+.dat pairs to the .bin half so each quest shows once.
        chosen, seen = [], set()
        for p in self._paths:
            low = p.lower()
            if low.endswith(".dat"):
                continue
            if low.endswith(".gci"):
                import re
                m = re.search(r"(\d+)\.gci$", low)
                if m and int(m.group(1)) % 2 == 1:
                    continue                      # odd = .dat half
            if p not in seen:
                seen.add(p)
                chosen.append(p)

        self.quests = []
        for p in chosen:
            try:
                self.quests.append((os.path.basename(p), open_quest(p, serial=serial)))
            except Exception as exc:              # noqa: BLE001 - show, don't crash
                self.quests.append((os.path.basename(p),
                                    {"path": p, "error": "%s: %s" % (type(exc).__name__, exc)}))

        for row in self.tree.get_children():
            self.tree.delete(row)
        for i, (label, meta) in enumerate(self.quests):
            name = meta.get("name") or label
            ep = {"Episode I": "I", "Episode II": "II", "Episode IV (BB)": "IV"}.get(
                meta.get("episode", ""), "")
            fmt = meta.get("format", "")
            self.tree.insert("", "end", iid=str(i), text=name, values=(ep, fmt))
        if self.quests:
            self.tree.selection_set("0")
            self.tree.focus("0")
            self.on_select()
        n = len(self.quests)
        self.set_status("%d quest%s loaded." % (n, "" if n == 1 else "s"))

    # ---------------------------------------------------------------- details
    def on_select(self, _evt=None):
        sel = self.tree.selection()
        if not sel:
            return
        _, meta = self.quests[int(sel[0])]
        self.detail.configure(state="normal")
        self.detail.delete("1.0", "end")

        if "error" in meta:
            self.detail.insert("end", "Could not read this file\n", "warn")
            self.detail.insert("end", meta["error"] + "\n")
        else:
            for key, label in FIELDS:
                if key not in meta or meta[key] in (None, ""):
                    continue
                val = meta[key]
                if isinstance(val, dict):
                    val = ", ".join("%s=%s" % (k, v) for k, v in val.items())
                self.detail.insert("end", "%s\n" % label, "h")
                self.detail.insert("end", "%s\n\n" % val)

            dec = meta.get("decode")
            if dec:
                self.detail.insert("end", "Decryption\n", "h")
                tag = "ok" if dec.get("crc_ok") else ("warn" if dec.get("crc_ok") is False else "")
                self.detail.insert("end", "%s\n" % dec.get("method", ""), tag)
                if dec.get("crc_ok") is True:
                    self.detail.insert("end", "CRC verified\n", "ok")
                elif dec.get("crc_ok") is False:
                    self.detail.insert("end", "CRC mismatch\n", "warn")
                self.detail.insert("end", "\n")

            if meta.get("note"):
                self.detail.insert("end", "Note\n", "h")
                self.detail.insert("end", meta["note"] + "\n\n", "warn")

        self.detail.insert("end", "\nPath\n", "h")
        self.detail.insert("end", meta.get("path", "") + "\n")
        self.detail.configure(state="disabled")

    def set_status(self, text, warn=False):
        self.status.configure(text=text, foreground=("#b00" if warn else ""))


def main():
    app = Viewer()
    if len(sys.argv) > 1:
        app._paths = sys.argv[1:]
        app.after(50, app.reload)
    app.mainloop()


if __name__ == "__main__":
    main()
