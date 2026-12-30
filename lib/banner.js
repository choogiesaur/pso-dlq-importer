// Turn an uploaded picture into the GameCube RGB5A3 banner (96x32) and icon
// (32x32) the card manager shows, scaling smartly and cropping when the aspect
// ratio doesn't match. Also the plain placeholder banner/icon from
// import_quest.py, used when no picture is given.

import { BANNER_BYTES, ICON_BYTES } from "./quest.js";

export const BANNER_W = 96;
export const BANNER_H = 32;
export const ICON_W = 32;
export const ICON_H = 32;

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);

// Encode RGBA pixels (row-major, w*h*4 bytes) as RGB5A3 in the console's 4x4
// tile order. Opaque pixels use the 5:5:5 form (top bit set); translucent ones
// the 3:4:4:4 form.
export function encodeRgb5a3(rgba, w, h) {
  const out = new Uint8Array(w * h * 2);
  let o = 0;
  for (let ty = 0; ty < h; ty += 4) {
    for (let tx = 0; tx < w; tx += 4) {
      for (let y = ty; y < ty + 4; y++) {
        for (let x = tx; x < tx + 4; x++) {
          const i = (y * w + x) * 4;
          const r = rgba[i];
          const g = rgba[i + 1];
          const b = rgba[i + 2];
          const a = rgba[i + 3];
          let v;
          if (a >= 0xe0) {
            v = 0x8000 | ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
          } else {
            v = ((a >> 5) << 12) | ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
          }
          out[o++] = (v >> 8) & 0xff;
          out[o++] = v & 0xff;
        }
      }
    }
  }
  return out;
}

export function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("that file could not be read as an image"));
    };
    img.src = url;
  });
}

// Draw `img` into a w x h canvas. mode:
//   "cover"   - fill the frame, cropping the overflowing edges (default)
//   "contain" - fit the whole picture, with transparent bars
//   "stretch" - squash to the exact frame, ignoring aspect ratio
export function drawToCanvas(img, w, h, mode = "cover") {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, w, h);
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const srcAspect = iw / ih;
  const tgtAspect = w / h;
  if (mode === "stretch") {
    ctx.drawImage(img, 0, 0, iw, ih, 0, 0, w, h);
  } else if (mode === "contain") {
    let dw = w;
    let dh = h;
    if (srcAspect > tgtAspect) dh = w / srcAspect;
    else dw = h * srcAspect;
    ctx.drawImage(img, 0, 0, iw, ih, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else {
    let sw = iw;
    let sh = ih;
    if (srcAspect > tgtAspect) sw = ih * tgtAspect;
    else sh = iw / tgtAspect;
    ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, w, h);
  }
  return canvas;
}

export function canvasToRgb5a3(canvas) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return encodeRgb5a3(data, canvas.width, canvas.height);
}

// ---------------------------------------------------------------- placeholders
// A blue-gradient banner and a down-arrow ("download") icon, drawn here with no
// game data - exactly import_quest.py's placeholder_banner_icon().
function fillRgba(w, h, pixel) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = pixel(x, y);
      const i = (y * w + x) * 4;
      rgba[i] = clamp(r);
      rgba[i + 1] = clamp(g);
      rgba[i + 2] = clamp(b);
      rgba[i + 3] = clamp(a);
    }
  }
  return rgba;
}

export function placeholderBanner() {
  const rgba = fillRgba(BANNER_W, BANNER_H, (x, y) => [0x10 + x, 0x30 + y * 2, 0x90 + y * 3, 0xff]);
  const out = encodeRgb5a3(rgba, BANNER_W, BANNER_H);
  return out.subarray(0, BANNER_BYTES);
}

export function placeholderIcon() {
  const rgba = fillRgba(ICON_W, ICON_H, (x, y) => {
    const cx = x - 15.5;
    if (!(x >= 2 && x <= 29 && y >= 2 && y <= 29)) return [0, 0, 0, 0];
    const shaft = Math.abs(cx) <= 4 && y >= 5 && y <= 17;
    const head = y >= 15 && y <= 26 && Math.abs(cx) <= 26 - y - 0.5 + 1;
    if (shaft || head) return [0xf0, 0xf8, 0xff, 0xff];
    return [0x20, 0x50 + y * 3, 0xb0, 0xff];
  });
  const out = encodeRgb5a3(rgba, ICON_W, ICON_H);
  return out.subarray(0, ICON_BYTES);
}

// Show encoded RGB5A3 bytes back as an RGBA canvas, for previewing exactly what
// the console will store (round-tripping any quantisation).
export function rgb5a3ToCanvas(encoded, w, h, scale = 1) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  let o = 0;
  for (let ty = 0; ty < h; ty += 4) {
    for (let tx = 0; tx < w; tx += 4) {
      for (let y = ty; y < ty + 4; y++) {
        for (let x = tx; x < tx + 4; x++) {
          const v = (encoded[o] << 8) | encoded[o + 1];
          o += 2;
          let r;
          let g;
          let b;
          let a;
          if (v & 0x8000) {
            r = ((v >> 10) & 0x1f) * 255 / 31;
            g = ((v >> 5) & 0x1f) * 255 / 31;
            b = (v & 0x1f) * 255 / 31;
            a = 255;
          } else {
            a = ((v >> 12) & 0x7) * 255 / 7;
            r = ((v >> 8) & 0xf) * 255 / 15;
            g = ((v >> 4) & 0xf) * 255 / 15;
            b = (v & 0xf) * 255 / 15;
          }
          const i = (y * w + x) * 4;
          rgba[i] = r;
          rgba[i + 1] = g;
          rgba[i + 2] = b;
          rgba[i + 3] = a;
        }
      }
    }
  }
  const base = document.createElement("canvas");
  base.width = w;
  base.height = h;
  base.getContext("2d").putImageData(new ImageData(rgba, w, h), 0, 0);
  if (scale === 1) return base;
  const scaled = document.createElement("canvas");
  scaled.width = w * scale;
  scaled.height = h * scale;
  const sctx = scaled.getContext("2d");
  sctx.imageSmoothingEnabled = false;
  sctx.drawImage(base, 0, 0, scaled.width, scaled.height);
  return scaled;
}
