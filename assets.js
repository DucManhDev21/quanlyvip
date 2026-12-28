/* Phần chỉ dành cho Worker: nạp wasm và font rồi vẽ thẻ/banner thành PNG. */
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import wasmModule from '@resvg/resvg-wasm/index_bg.wasm';
import fontBold from './fonts/BeVietnamPro-Bold.ttf';
import fontRegular from './fonts/BeVietnamPro-Regular.ttf';
import fontBlack from './fonts/BeVietnamPro-Black.ttf';
import { buildSvg, buildBannerSvg, svgToPng } from './render.js';

let ready = null;

function ensureWasm() {
  if (!ready) {
    ready = initWasm(wasmModule).catch((err) => {
      if (String(err?.message || err).includes('Already initialized')) return;
      ready = null;
      throw err;
    });
  }
  return ready;
}

function fontsOf() {
  return [fontBold, fontRegular, fontBlack].map((f) => new Uint8Array(f));
}

/** Vẽ thẻ người chơi (brutal | glass | neon) và trả về PNG. */
export async function renderCardPng(style, data) {
  await ensureWasm();
  return svgToPng(buildSvg(style, data), Resvg, fontsOf());
}

/** Vẽ banner (versus | list | single) và trả về PNG. */
export async function renderBannerPng(style, kind, spec) {
  await ensureWasm();
  return svgToPng(buildBannerSvg(style, kind, spec), Resvg, fontsOf());
}
