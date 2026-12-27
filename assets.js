/* Phần chỉ dành cho Worker: nạp wasm và font rồi vẽ thẻ thành PNG. */
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import wasmModule from '@resvg/resvg-wasm/index_bg.wasm';
import fontBold from './fonts/BeVietnamPro-Bold.ttf';
import fontRegular from './fonts/BeVietnamPro-Regular.ttf';
import fontBlack from './fonts/BeVietnamPro-Black.ttf';
import { buildSvg, svgToPng } from './render.js';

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

/** Vẽ thẻ theo phong cách (brutal | glass | neon) và trả về PNG dạng Uint8Array. */
export async function renderCardPng(style, data) {
  await ensureWasm();
  const fonts = [fontBold, fontRegular, fontBlack].map((f) => new Uint8Array(f));
  return svgToPng(buildSvg(style, data), Resvg, fonts);
}
