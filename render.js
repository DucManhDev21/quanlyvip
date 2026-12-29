/* Vẽ thẻ người dùng bằng SVG. Không có import, chạy được cả trong Worker lẫn Node để test. */

export const STYLES = ['brutal'];

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const clip = (s, n) => {
  const t = [...String(s ?? '')];
  return t.length > n ? t.slice(0, n - 1).join('') + '…' : t.join('');
};

const FONT = "'Be Vietnam Pro', sans-serif";

const rankLabel = (r) => (r === null || r === undefined || r === '' ? '—' : '#' + r);

/** Ảnh đại diện: nếu có thì nhúng vào, không thì vẽ chữ cái đầu. */
function avatarBlock(d, x, y, size, { shape = 'rect', fill = '#000', text = '#fff', clipId = 'avc' } = {}) {
  if (d.avatar) {
    const clipPath =
      shape === 'circle'
        ? `<clipPath id="${clipId}"><circle cx="${x + size / 2}" cy="${y + size / 2}" r="${size / 2}"/></clipPath>`
        : '';
    return `${clipPath}<image href="${d.avatar}" x="${x}" y="${y}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice"${
      shape === 'circle' ? ` clip-path="url(#${clipId})"` : ''
    }/>`;
  }
  const initial = esc([...String(d.name || '?')][0]?.toUpperCase() || '?');
  if (shape === 'circle') {
    return `<circle cx="${x + size / 2}" cy="${y + size / 2}" r="${size / 2}" fill="${fill}"/>
      <text x="${x + size / 2}" y="${y + size / 2 + size * 0.17}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="${size * 0.5}" fill="${text}">${initial}</text>`;
  }
  return `<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="${fill}"/>
    <text x="${x + size / 2}" y="${y + size / 2 + size * 0.17}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="${size * 0.5}" fill="${text}">${initial}</text>`;
}

function brutal(d) {
  const W = 900, H = 1100;
  const boxes = [
    ['TỔNG TIN', d.total],
    ['TUẦN NÀY', d.week],
    ['HẠNG', rankLabel(d.rank)],
  ];
  const boxSvg = boxes
    .map(
      ([label, value], i) => `
    <rect x="${60 + i * 270}" y="820" width="240" height="150" fill="#fff" stroke="#000" stroke-width="10"/>
    <text x="${80 + i * 270}" y="864" font-family="${FONT}" font-weight="800" font-size="24" fill="#000">${label}</text>
    <text x="${80 + i * 270}" y="940" font-family="${FONT}" font-weight="900" font-size="68" fill="#000">${esc(value)}</text>`
    )
    .join('');
  const blocks = Array.from({ length: 10 }, (_, i) => {
    const on = i < d.power;
    return `<rect x="${60 + i * 78}" y="1034" width="60" height="48" fill="${on ? '#000' : '#fff'}" stroke="#000" stroke-width="5"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#FFE600"/>
  <text x="60" y="140" font-family="${FONT}" font-weight="900" font-size="104" fill="#000">${esc(d.title)}</text>
  <rect x="60" y="170" width="780" height="14" fill="#000"/>
  <rect x="96" y="236" width="400" height="400" fill="#000"/>
  <rect x="536" y="220" width="300" height="380" fill="#000"/>
  <rect x="520" y="204" width="300" height="380" fill="#FFE600" stroke="#000" stroke-width="14"/>
  <text x="670" y="276" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="46" fill="#000">LEVEL</text>
  <text x="670" y="430" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="180" fill="#000">${d.level}</text>
  <text x="670" y="530" text-anchor="middle" font-family="${FONT}" font-weight="800" font-size="24" fill="#000">${esc(clip(d.subtitle || '', 20))}</text>
  <rect x="60" y="200" width="400" height="400" fill="#fff" stroke="#000" stroke-width="14"/>
  ${avatarBlock(d, 74, 214, 372)}
  <rect x="60" y="640" width="780" height="130" fill="#000"/>
  <text x="90" y="732" font-family="${FONT}" font-weight="900" font-size="80" fill="#FFE600">${esc(clip(d.name.toUpperCase(), 20))}</text>
  ${boxSvg}
  <text x="60" y="1018" font-family="${FONT}" font-weight="800" font-size="24" fill="#000">ĐỘ GẮT</text>
  ${blocks}
</svg>`;
}

/** Thẻ người chơi (chỉ có kiểu brutal). Tham số style giữ lại để tương thích, luôn là brutal. */
export function buildSvg(_style, d) {
  const data = { title: 'PLAYER CARD', subtitle: '', avatar: null, ...d };
  data.level = d.level ?? Math.max(1, Math.floor(Math.log2((d.total || 0) + 1)));
  return brutal(data);
}

/** Chuyển SVG sang PNG. Giải phóng bộ nhớ wasm sau mỗi lần vẽ. */
export function svgToPng(svg, Resvg, fontBuffers) {
  const r = new Resvg(svg, {
    fitTo: { mode: 'width', value: 900 },
    font: {
      fontBuffers,
      loadSystemFonts: false,
      defaultFontFamily: 'Be Vietnam Pro',
    },
  });
  const img = r.render();
  try {
    return img.asPng();
  } finally {
    img.free();
    r.free();
  }
}

/* ======================================================================
 * BANNER (chỉ brutal): đấu xúc xắc (versus), bảng xếp hạng (list), một người (single), xúc xắc (dice)
 * ====================================================================== */

const BRUTAL_YELLOW = '#FFE600';

function bannerTitle(text, y = 130) {
  return `<text x="60" y="${y}" font-family="${FONT}" font-weight="900" font-size="60" fill="#000">${esc(clip(text, 26))}</text>`;
}

function bannerHeadline(text, y) {
  return `<text x="450" y="${y}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="52" fill="#000">${esc(clip(text, 26))}</text>`;
}

function bannerPanel(x, y, w, h) {
  return `<rect x="${x + 12}" y="${y + 12}" width="${w}" height="${h}" fill="#000"/>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff" stroke="#000" stroke-width="10"/>`;
}

function avatarFor(d, x, y, size) {
  return avatarBlock(d, x, y, size, { shape: 'rect', fill: '#000', text: '#fff', clipId: 'bav' + (x | 0) });
}

function bannerSvg(inner) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1100" viewBox="0 0 900 1100">
  <rect width="900" height="1100" fill="${BRUTAL_YELLOW}"/>
  ${inner}
</svg>`;
}

/** Đấu hai người: s = { title, headline, left:{name,avatar,value}, right:{...}, footer:[] } */
function versusBanner(s) {
  const sides = [
    { p: s.left, x: 60 },
    { p: s.right, x: 470 },
  ];
  const sideSvg = sides
    .map(({ p, x }) => `
    ${bannerPanel(x, 300, 370, 500)}
    ${avatarFor({ name: p.name, avatar: p.avatar }, x + 55, 340, 260)}
    <text x="${x + 185}" y="660" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="42" fill="#000">${esc(clip(String(p.name).toUpperCase(), 14))}</text>
    <text x="${x + 185}" y="760" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="96" fill="#000">${esc(p.value)}</text>`)
    .join('');
  const footer = (s.footer || []).filter(Boolean).slice(0, 2).map((line, i) =>
    `<text x="450" y="${880 + i * 60}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="38" fill="#000">${esc(clip(line, 34))}</text>`
  ).join('');
  return bannerSvg(`${bannerTitle(s.title)}
  ${bannerHeadline(s.headline, 240)}
  ${sideSvg}
  ${footer}`);
}

/** Bảng xếp hạng: s = { title, headline, rows:[{ name, value }] } */
function listBanner(s) {
  const rows = (s.rows || []).slice(0, 8);
  const rowSvg = rows
    .map((r, i) => {
      const y = 330 + i * 95;
      return `
      <circle cx="120" cy="${y - 12}" r="32" fill="#000"/>
      <text x="120" y="${y}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="36" fill="${BRUTAL_YELLOW}">${i + 1}</text>
      <text x="180" y="${y}" font-family="${FONT}" font-weight="800" font-size="40" fill="#000">${esc(clip(r.name, 20))}</text>
      <text x="800" y="${y}" text-anchor="end" font-family="${FONT}" font-weight="900" font-size="40" fill="#000">${esc(r.value)}</text>`;
    })
    .join('');
  return bannerSvg(`${bannerTitle(s.title)}
  ${bannerHeadline(s.headline, 215)}
  ${bannerPanel(60, 260, 780, 780)}
  ${rowSvg}`);
}

/** Thẻ một người: s = { title, headline, name, avatar, lines:[] } */
function singleBanner(s) {
  const lines = (s.lines || []).slice(0, 4).map((line, i) =>
    `<text x="450" y="${850 + i * 52}" text-anchor="middle" font-family="${FONT}" font-weight="600" font-size="36" fill="#000">${esc(clip(line, 34))}</text>`
  ).join('');
  return bannerSvg(`${bannerTitle(s.title)}
  ${bannerPanel(60, 200, 780, 840)}
  ${avatarFor({ name: s.name, avatar: s.avatar }, 260, 250, 380)}
  <text x="450" y="700" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="64" fill="#000">${esc(clip(String(s.name).toUpperCase(), 18))}</text>
  ${bannerHeadline(s.headline, 780)}
  ${lines}`);
}

/* ----- Ảnh xúc xắc: ba viên với chấm đúng vị trí ----- */

const PIPS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function dieSvg(value, x, y, size) {
  const face = `<rect x="${x + 8}" y="${y + 8}" width="${size}" height="${size}" rx="24" fill="#000"/>
    <rect x="${x}" y="${y}" width="${size}" height="${size}" rx="24" fill="#fff" stroke="#000" stroke-width="8"/>`;
  const pips = (PIPS[value] || []).map((i) => {
    const cx = x + size * (0.25 + 0.25 * (i % 3));
    const cy = y + size * (0.25 + 0.25 * Math.floor(i / 3));
    return `<circle cx="${cx}" cy="${cy}" r="${size * 0.075}" fill="#000"/>`;
  }).join('');
  return face + pips;
}

function diceBanner(s) {
  const values = (s.values || []).slice(0, 3);
  const size = 220;
  const gap = (780 - size * values.length) / (values.length + 1);
  const diceSvg = values.map((v, i) => dieSvg(v, 60 + gap * (i + 1) + size * i, 360, size)).join('');
  const footer = (s.footer || []).filter(Boolean).slice(0, 2).map((line, i) =>
    `<text x="450" y="${720 + i * 60}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="38" fill="#000">${esc(clip(line, 34))}</text>`
  ).join('');
  return bannerSvg(`${bannerTitle(s.title)}
  ${bannerHeadline(s.headline, 240)}
  ${bannerPanel(60, 290, 780, 360)}
  ${diceSvg}
  ${footer}`);
}

/**
 * Dựng banner. kind: 'versus' | 'list' | 'single' | 'dice'. Tham số style giữ lại để tương thích, luôn là brutal.
 */
export function buildBannerSvg(_style, kind, spec) {
  if (kind === 'versus') return versusBanner(spec);
  if (kind === 'list') return listBanner(spec);
  if (kind === 'dice') return diceBanner(spec);
  return singleBanner(spec);
}
