/* Phần chỉ dành cho Worker: nạp wasm và font rồi vẽ thẻ/banner thành PNG. */
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import wasmModule from '@resvg/resvg-wasm/index_bg.wasm';
import fontBold from './fonts/BeVietnamPro-Bold.ttf';
import fontRegular from './fonts/BeVietnamPro-Regular.ttf';
import fontBlack from './fonts/BeVietnamPro-Black.ttf';
import { buildSvg, buildBannerSvg, svgToPng } from './render.js';

let ready = null;

/* Hàng đợi vẽ: mỗi lần chỉ vẽ một ảnh trong một instance, tránh tranh chấp bộ nhớ wasm. */
let renderChain = Promise.resolve();
let pendingRenders = 0;
const MAX_PENDING_RENDERS = 4;

/** Đang đông thì từ chối ngay, để bên gọi gửi bản chữ thay vì chờ mãi. */
function queued(job) {
  if (pendingRenders >= MAX_PENDING_RENDERS) {
    return Promise.reject(new Error('busy: bot đang bận vẽ ảnh'));
  }
  pendingRenders += 1;
  const run = renderChain.then(job);
  renderChain = run.catch(() => {}).finally(() => { pendingRenders -= 1; });
  return run;
}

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

const FONTS = [fontBold, fontRegular, fontBlack].map((f) => new Uint8Array(f));

function fontsOf() {
  return FONTS;
}

/** Vẽ thẻ người chơi (brutal | glass | neon) và trả về PNG. */
export function renderCardPng(style, data) {
  return queued(async () => {
    await ensureWasm();
    return svgToPng(buildSvg(style, data), Resvg, fontsOf());
  });
}

/** Vẽ banner (versus | list | single) và trả về PNG. */
export function renderBannerPng(style, kind, spec) {
  return queued(async () => {
    await ensureWasm();
    return svgToPng(buildBannerSvg(style, kind, spec), Resvg, fontsOf());
  });
}
