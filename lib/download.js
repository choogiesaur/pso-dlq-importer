// Saves bytes to a file through the system's Save dialog, where the user picks
// the folder and name, or an existing file to replace.
//
// Chrome and Edge let a page open that dialog. Firefox and Safari don't: there
// this is a plain download, and the browser shows the dialog only if its own
// setting to ask about every download is on. A page can't tell whether it is,
// so addSaveHint() explains it.

const canOpenSaveDialog = () => Boolean(window.showSaveFilePicker);

// Resolves to whether the file was saved or handed to the browser. Has to be
// called straight from a click, or the browser won't open the dialog.
export async function downloadBytes(bytes, suggestedName) {
  if (!canOpenSaveDialog()) {
    startDownload(bytes, suggestedName);
    return true;
  }
  let writable = null;
  try {
    const handle = await window.showSaveFilePicker(pickerOptions(suggestedName));
    // The existing file, if any, stays as it was until close() succeeds.
    writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
    return true;
  } catch (e) {
    await writable?.abort().catch(() => {});
    // AbortError on its own means the user cancelled.
    if (e.name !== "AbortError" || writable) alert(`The file wasn't saved: ${e.message}`);
    return false;
  }
}

export function pickerOptions(suggestedName) {
  const extension = suggestedName.match(/\.\w{1,15}$/)?.[0];
  if (!extension) return { suggestedName };
  return { suggestedName, types: [{ accept: { "application/octet-stream": [extension] } }] };
}

// Tells users of browsers that need it how to get the Save dialog.
export function addSaveHint(downloadButton) {
  if (canOpenSaveDialog()) return;
  const setting = navigator.userAgent.includes("Firefox/")
    ? 'In Firefox, turn on Settings > General > Files and Applications > "Always ask you where to save files"'
    : 'In Safari, set Settings > General > "File download location" to "Ask for each download"';
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = `Want to choose the folder and name, or replace an existing file? ${setting}.`;
  downloadButton.after(hint);
}

function startDownload(bytes, filename) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
