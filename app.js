// UI for the PSO download-quest importer. All the real work is in ./lib/*; this
// wires the four steps together: read the serial, load the quest, build the
// banner, and generate the .gci pair or a card image with the quest imported.

import { GciFile, GciDataType } from "./lib/gci.js";
import {
  serialFromCard,
  serialFromGciPair,
  serialFromCharacterAndSeed,
  serialFromManual,
} from "./lib/serial.js";
import {
  isMemoryCard,
  cardInfo,
  findFreeQuestIndex,
  importGciFiles,
  resizeCard,
} from "./lib/cardImport.js";
import { buildDownloadQuest, readQuestMeta, questFilesFromQst } from "./lib/quest.js";
import { sniffCompressed } from "./lib/prs.js";
import {
  loadImage,
  drawToCanvas,
  canvasToRgb5a3,
  placeholderBanner,
  placeholderIcon,
  rgb5a3ToCanvas,
  BANNER_W,
  BANNER_H,
  ICON_W,
  ICON_H,
} from "./lib/banner.js";
import { downloadBytes } from "./lib/download.js";

const $ = (id) => document.getElementById(id);

const state = {
  serial: null,
  serialText: "",
  cardBytes: null,
  cardName: "",
  systemBytes: null,
  characterBytes: null,
  bin: null, // { bytes, compressed }
  dat: null,
  questName: "",
  bannerImg: null,
  iconImg: null,
  banner: placeholderBanner(),
  icon: placeholderIcon(),
  grownCard: false,
};

// ---------------------------------------------------------------- utilities
function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result));
    r.onerror = () => reject(new Error(`could not read ${file.name}`));
    r.readAsArrayBuffer(file);
  });
}

// Live "used / max" counter for a length-limited field. Reads the max from the
// element's maxlength. Marks the count red if the value (e.g. one loaded from a
// quest) exceeds the limit.
function setupCounter(fieldId, countId) {
  const el = $(fieldId);
  const out = $(countId);
  const max = el.maxLength;
  const update = () => {
    out.textContent = `${el.value.length} / ${max}`;
    out.classList.toggle("over", el.value.length > max);
  };
  el.addEventListener("input", update);
  update();
}

function setMsg(el, text, kind = "") {
  el.textContent = text || "";
  el.className = kind === "error" ? "error" : kind === "ok" ? "status ok" : "status";
}

function anchorDownload(bytes, filename) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showLoadedFiles(zone, listEl, names) {
  listEl.innerHTML = "";
  if (names.length === 0) {
    zone.classList.remove("has-files");
    return;
  }
  zone.classList.add("has-files");
  for (const name of names) {
    const row = document.createElement("div");
    row.className = "loaded-file";
    row.textContent = name;
    listEl.appendChild(row);
  }
}

function setupDropZone(zoneId, inputId, onFiles) {
  const zone = $(zoneId);
  const input = $(inputId);
  zone.addEventListener("click", () => input.click());
  zone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      input.click();
    }
  });
  input.addEventListener("change", () => {
    if (input.files.length) onFiles([...input.files]);
    input.value = "";
  });
  zone.addEventListener("dragover", (e) => {
    e.preventDefault();
    zone.classList.add("dragover");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("dragover"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("dragover");
    if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]);
  });
}

// ---------------------------------------------------------------- step 1: serial
function applySerial(result) {
  state.serial = result.serial;
  state.serialText = result.serialText;
  setMsg($("serial-status"), `Serial: ${result.serial} (0x${(result.serial >>> 0).toString(16).padStart(8, "0")}) — ${result.detail}.`, "ok");
  setMsg($("serial-error"), "");
  updateButtons();
}

function refreshCardSpace() {
  if (!state.cardBytes) {
    $("grow-area").hidden = true;
    return;
  }
  $("grow-area").hidden = false;
  try {
    const info = cardInfo(state.cardBytes);
    const next = findFreeQuestIndex(state.cardBytes);
    $("card-space").textContent =
      `${info.mbits} Mbit — ${info.freeBlocks} of ${info.dataBlocks} blocks free` +
      (next === null ? ". No free quest slot — grow the card." : `. Next free quest pair: index ${next}.`);
  } catch (e) {
    $("card-space").textContent = `Could not read the card's layout: ${e.message}`;
  }
}

async function handleCardFiles(files) {
  setMsg($("serial-error"), "");
  const names = [];
  for (const file of files) {
    let bytes;
    try {
      bytes = await readFile(file);
    } catch (e) {
      setMsg($("serial-error"), e.message, "error");
      continue;
    }
    if (isMemoryCard(bytes)) {
      state.cardBytes = bytes;
      state.cardName = file.name;
      state.grownCard = false;
      $("grow-download").hidden = true;
      names.push(`${file.name} (memory card)`);
      continue;
    }
    let gci;
    try {
      gci = new GciFile(bytes);
    } catch {
      setMsg($("serial-error"), `${file.name} is not a memory card or a .gci save file.`, "error");
      continue;
    }
    if (gci.dataType === GciDataType.SYSTEM) {
      state.systemBytes = bytes;
      names.push(`${file.name} (system)`);
    } else if (gci.dataType === GciDataType.CHARACTER) {
      state.characterBytes = bytes;
      names.push(`${file.name} (character)`);
    } else {
      setMsg($("serial-error"), `${file.name} is a .gci save, but not a PSO_SYSTEM or Episode I & II PSO_CHARACTER file.`, "error");
    }
  }

  // Show everything currently loaded.
  const loaded = [];
  if (state.cardName) loaded.push(`${state.cardName} (memory card)`);
  if (state.systemBytes) loaded.push("PSO_SYSTEM .gci");
  if (state.characterBytes) loaded.push("PSO_CHARACTER .gci");
  showLoadedFiles($("card-drop"), $("card-files"), loaded);

  refreshCardSpace();
  resolveSerialFromLoaded();
  updateButtons();
}

function resolveSerialFromLoaded() {
  $("seed-row").hidden = true;
  try {
    if (state.cardBytes) {
      applySerial(serialFromCard(state.cardBytes));
      return;
    }
    if (state.systemBytes && state.characterBytes) {
      applySerial(serialFromGciPair(state.systemBytes, state.characterBytes));
      return;
    }
    if (state.characterBytes && !state.systemBytes) {
      $("seed-row").hidden = false;
      setMsg($("serial-status"), "Character file loaded. Add its PSO_SYSTEM file, or enter the round-1 seed below.", "");
      return;
    }
    if (state.systemBytes && !state.characterBytes) {
      setMsg($("serial-status"), "System file loaded. Also drop the PSO_CHARACTER file to read the serial.", "");
      return;
    }
  } catch (e) {
    setMsg($("serial-error"), e.message, "error");
    setMsg($("serial-status"), "");
  }
}

// ---------------------------------------------------------------- step 2: quest
// Classify one quest file (by name + bytes) into state.bin/state.dat. A .qst
// yields both; a .bin or .dat fills one half. Throws on a bad .qst; sets a
// per-file message for an unrecognised extension.
function classifyQuestFile(name, bytes) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".qst")) {
    const q = questFilesFromQst(bytes);
    state.bin = { ...q.bin, label: `${name} → ${q.binName} (${q.download ? "download" : "online"} .qst)` };
    state.dat = { ...q.dat, label: `${name} → ${q.datName} (${q.download ? "download" : "online"} .qst)` };
  } else if (lower.endsWith(".bin")) {
    const compressed = sniffCompressed(bytes, true);
    state.bin = { bytes, compressed, label: `${name} (.bin, ${compressed ? "compressed" : "raw"})` };
  } else if (lower.endsWith(".dat")) {
    const compressed = sniffCompressed(bytes, false);
    state.dat = { bytes, compressed, label: `${name} (.dat, ${compressed ? "compressed" : "raw"})` };
  } else {
    setMsg($("quest-error"), `${name}: expected a .qst, .bin or .dat file.`, "error");
  }
}

// After one or more files are classified: refresh the file list, fill the
// editable detail fields from the .bin, and report what's loaded.
function finishQuestLoad() {
  const labels = [state.bin?.label, state.dat?.label].filter(Boolean);
  showLoadedFiles($("quest-drop"), $("quest-files"), labels);

  if (state.bin) {
    try {
      const meta = readQuestMeta(state.bin.bytes, state.bin.compressed);
      state.questName = meta.name;
      // Fill the editable fields from the quest (step 3).
      $("quest-name").value = meta.name;
      $("short-desc").value = meta.shortDescription;
      $("long-desc").value = meta.longDescription;
      // Refresh the character counters for the values just loaded.
      for (const id of ["quest-name", "short-desc", "long-desc"]) $(id).dispatchEvent(new Event("input"));
      if (meta.name) $("title-input").placeholder = meta.name;
    } catch {
      state.questName = "";
    }
  }
  const have = [state.bin ? "bin" : null, state.dat ? "dat" : null].filter(Boolean);
  if (state.bin && state.dat) {
    setMsg($("quest-status"), `Quest ready${state.questName ? `: “${state.questName}”` : ""}.`, "ok");
  } else {
    setMsg($("quest-status"), `Loaded the ${have.join(" and ")}. Still need the ${state.bin ? ".dat" : ".bin"}.`, "");
  }
  updateButtons();
}

async function handleQuestFiles(files) {
  setMsg($("quest-error"), "");
  try {
    for (const file of files) classifyQuestFile(file.name, await readFile(file));
  } catch (e) {
    setMsg($("quest-error"), e.message, "error");
  }
  finishQuestLoad();
}

// Load one of the repo's bundled example quests over fetch(), then run it
// through exactly the same path as a dropped file.
async function loadBundledQuest(file) {
  setMsg($("quest-error"), "");
  try {
    const res = await fetch(`./quests/${file}`);
    if (!res.ok) throw new Error(`could not load ${file} (${res.status})`);
    classifyQuestFile(file, new Uint8Array(await res.arrayBuffer()));
  } catch (e) {
    setMsg($("quest-error"), e.message, "error");
  }
  finishQuestLoad();
}

// Fetch the bundled-quest manifest and fill the picker. A missing or broken
// manifest just hides the picker; dropping files still works.
async function loadBundledManifest() {
  const field = document.querySelector(".bundled-field");
  const select = $("bundled-select");
  try {
    const res = await fetch("./quests/quests.json");
    if (!res.ok) throw new Error(String(res.status));
    const manifest = await res.json();
    const quests = manifest.quests || [];
    if (quests.length === 0) throw new Error("empty");
    const byCategory = new Map();
    for (const q of quests) {
      const cat = q.category || "Quests";
      if (!byCategory.has(cat)) byCategory.set(cat, []);
      byCategory.get(cat).push(q);
    }
    const blurbs = {};
    for (const [cat, list] of byCategory) {
      const group = document.createElement("optgroup");
      group.label = cat;
      for (const q of list) {
        const opt = document.createElement("option");
        opt.value = q.file;
        opt.textContent = q.name;
        group.appendChild(opt);
        blurbs[q.file] = q.blurb || "";
      }
      select.appendChild(group);
    }
    select.addEventListener("change", () => {
      $("bundled-load").disabled = !select.value;
      $("bundled-blurb").textContent = blurbs[select.value] || "";
    });
    $("bundled-load").addEventListener("click", () => {
      if (select.value) loadBundledQuest(select.value);
    });
  } catch {
    if (field) field.hidden = true;
  }
}

// ---------------------------------------------------------------- step 3: banner
function renderPreviews() {
  const bp = $("banner-preview");
  const ip = $("icon-preview");
  bp.innerHTML = "";
  ip.innerHTML = "";
  // Same scale for both, so the 32px-tall banner and icon render the same height.
  bp.appendChild(rgb5a3ToCanvas(state.banner, BANNER_W, BANNER_H, 4));
  ip.appendChild(rgb5a3ToCanvas(state.icon, ICON_W, ICON_H, 4));
}

function recomputeBanner() {
  if (state.bannerImg) {
    const canvas = drawToCanvas(state.bannerImg, BANNER_W, BANNER_H, $("banner-mode").value);
    state.banner = canvasToRgb5a3(canvas);
  } else {
    state.banner = placeholderBanner();
  }
  renderPreviews();
}

function recomputeIcon() {
  if (state.iconImg) {
    const canvas = drawToCanvas(state.iconImg, ICON_W, ICON_H, "cover");
    state.icon = canvasToRgb5a3(canvas);
  } else {
    state.icon = placeholderIcon();
  }
  renderPreviews();
}

// ---------------------------------------------------------------- step 4: generate
function resolveIndex() {
  const raw = $("index-input").value.trim();
  if (raw) {
    const n = parseInt(raw, 10);
    if (!Number.isInteger(n) || n < 4 || n % 2 !== 0) {
      throw new Error("the index must be an even number of at least 4");
    }
    return n;
  }
  if (state.cardBytes) {
    const free = findFreeQuestIndex(state.cardBytes);
    if (free === null) throw new Error("no free quest-file pair on the card — grow it first");
    return free;
  }
  return 4;
}

function buildQuest(index) {
  return buildDownloadQuest({
    bin: state.bin,
    dat: state.dat,
    serial: state.serial,
    title: $("title-input").value.trim(),
    language: $("language-select").value,
    banner: state.banner,
    icon: state.icon,
    index,
    name: $("quest-name").value,
    shortDescription: $("short-desc").value,
    longDescription: $("long-desc").value,
  });
}

function warningSuffix(res) {
  return res.warnings?.length ? ` (${res.warnings.join("; ")})` : "";
}

async function generateGci() {
  setMsg($("gen-error"), "");
  try {
    const index = resolveIndex();
    const res = buildQuest(index);
    for (const f of res.files) anchorDownload(f.bytes, f.filename);
    setMsg(
      $("gen-status"),
      `Built “${res.title}” for serial ${state.serial} at index ${res.index}: downloaded ${res.files.map((f) => f.filename).join(" and ")}.${warningSuffix(res)}`,
      "ok"
    );
  } catch (e) {
    setMsg($("gen-error"), e.message, "error");
  }
}

async function generateCard() {
  setMsg($("gen-error"), "");
  if (!state.cardBytes) {
    setMsg($("gen-error"), "Load a .raw memory card in step 1 first.", "error");
    return;
  }
  let res;
  let result;
  try {
    const index = resolveIndex();
    res = buildQuest(index);
    result = importGciFiles(state.cardBytes, res.files.map((f) => f.bytes));
  } catch (e) {
    setMsg($("gen-error"), e.message, "error");
    return;
  }
  // Keep the imported card as the working copy so further imports stack.
  state.cardBytes = result.card;
  refreshCardSpace();
  const saved = await downloadBytes(result.card, withQuestSuffix(state.cardName));
  if (saved) {
    setMsg(
      $("gen-status"),
      `Imported “${res.title}” into the card at index ${res.index}; ${result.freeBlocks} blocks free. ${result.notes.join("; ")}.${warningSuffix(res)}`,
      "ok"
    );
  }
}

function withQuestSuffix(name) {
  const base = name && name.trim() ? name : "memory-card.raw";
  return base.replace(/(\.\w+)?$/, "-with-quest$1");
}

function growCard() {
  setMsg($("gen-error"), "");
  if (!state.cardBytes) return;
  try {
    const mbits = parseInt($("grow-size").value, 10);
    const { card } = resizeCard(state.cardBytes, mbits);
    state.cardBytes = card;
    state.grownCard = true;
    $("grow-download").hidden = false;
    refreshCardSpace();
    setMsg($("gen-status"), `Grew the loaded card to ${mbits} Mbit. Import the quest above, then download the card.`, "ok");
  } catch (e) {
    setMsg($("gen-error"), e.message, "error");
  }
}

function updateButtons() {
  const haveQuest = Boolean(state.bin && state.dat);
  const haveSerial = state.serial !== null;
  $("gen-gci").disabled = !(haveQuest && haveSerial);
  $("gen-card").disabled = !(haveQuest && haveSerial && state.cardBytes);
}

// ---------------------------------------------------------------- wiring
function init() {
  setupDropZone("card-drop", "card-input", handleCardFiles);
  setupDropZone("quest-drop", "quest-input", handleQuestFiles);

  $("serial-apply").addEventListener("click", () => {
    try {
      applySerial(serialFromManual($("serial-input").value));
    } catch (e) {
      setMsg($("serial-error"), e.message, "error");
    }
  });
  $("serial-offline").addEventListener("click", () => {
    applySerial({ serial: 0, serialText: "0", detail: "offline (no online serial)" });
  });
  $("seed-apply").addEventListener("click", () => {
    try {
      const seed = parseInt($("seed-input").value.trim(), 16);
      if (!Number.isFinite(seed)) throw new Error("enter the seed as a hex number");
      applySerial(serialFromCharacterAndSeed(state.characterBytes, seed));
    } catch (e) {
      setMsg($("serial-error"), e.message, "error");
    }
  });

  $("banner-input").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      state.bannerImg = await loadImage(file);
      recomputeBanner();
    } catch (err) {
      setMsg($("gen-error"), err.message, "error");
    }
  });
  $("banner-mode").addEventListener("change", recomputeBanner);
  $("icon-input").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      state.iconImg = await loadImage(file);
      recomputeIcon();
    } catch (err) {
      setMsg($("gen-error"), err.message, "error");
    }
  });
  $("icon-reset").addEventListener("click", () => {
    state.iconImg = null;
    $("icon-input").value = "";
    recomputeIcon();
  });

  $("gen-gci").addEventListener("click", generateGci);
  $("gen-card").addEventListener("click", generateCard);
  $("grow-apply").addEventListener("click", growCard);
  $("grow-download").addEventListener("click", () => anchorDownload(state.cardBytes, withQuestSuffix(state.cardName)));

  loadBundledManifest();

  setupCounter("quest-name", "quest-name-count");
  setupCounter("short-desc", "short-desc-count");
  setupCounter("long-desc", "long-desc-count");

  renderPreviews();
  updateButtons();
}

init();
