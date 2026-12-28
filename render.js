/* Vẽ thẻ người dùng bằng SVG. Không có import, chạy được cả trong Worker lẫn Node để test. */

export const STYLES = ['brutal', 'glass', 'neon'];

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

function glass(d) {
  const W = 900, H = 1100;
  const pills = [
    ['TỔNG TIN', d.total],
    ['TUẦN NÀY', d.week],
    ['HẠNG', rankLabel(d.rank)],
  ];
  const pillSvg = pills
    .map(
      ([label, value], i) => `
    <rect x="${110 + i * 230}" y="740" width="200" height="150" rx="40" fill="#fff" fill-opacity="0.12" stroke="#fff" stroke-opacity="0.5" stroke-width="2"/>
    <text x="${210 + i * 230}" y="800" text-anchor="middle" font-family="${FONT}" font-weight="600" font-size="24" fill="#fff" fill-opacity="0.75">${label}</text>
    <text x="${210 + i * 230}" y="862" text-anchor="middle" font-family="${FONT}" font-weight="800" font-size="58" fill="#fff">${esc(value)}</text>`
    )
    .join('');
  const bars = Array.from({ length: 10 }, (_, i) => {
    const on = i < d.power;
    return `<rect x="${110 + i * 68}" y="1000" width="58" height="30" rx="15" fill="#fff" fill-opacity="${on ? 0.95 : 0.15}"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b1020"/><stop offset="1" stop-color="#1b1245"/></linearGradient>
    <filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="70"/></filter>
    <linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.26"/><stop offset="1" stop-color="#fff" stop-opacity="0.05"/></linearGradient>
    <linearGradient id="edge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.9"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.12"/><stop offset="1" stop-color="#fff" stop-opacity="0.55"/></linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <g filter="url(#blur)">
    <circle cx="160" cy="180" r="220" fill="#ff5fa2"/>
    <circle cx="760" cy="420" r="260" fill="#4fd1ff"/>
    <circle cx="300" cy="900" r="240" fill="#8b5cf6"/>
    <circle cx="820" cy="1000" r="170" fill="#ffb86b"/>
  </g>
  <rect x="60" y="60" width="780" height="980" rx="80" fill="url(#fill)" stroke="#fff" stroke-opacity="0.5" stroke-width="3"/>
  <text x="450" y="130" text-anchor="middle" font-family="${FONT}" font-weight="600" font-size="28" letter-spacing="6" fill="#fff" fill-opacity="0.8">${esc(d.title)}</text>
  <circle cx="450" cy="330" r="150" fill="none" stroke="#fff" stroke-opacity="0.5" stroke-width="6"/>
  ${avatarBlock(d, 320, 200, 260, { shape: 'circle', fill: 'rgba(255,255,255,0.25)', text: '#fff', clipId: 'avg' })}
  <text x="450" y="620" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="72" fill="#fff">${esc(clip(d.name, 18))}</text>
  <text x="450" y="675" text-anchor="middle" font-family="${FONT}" font-weight="400" font-size="28" fill="#fff" fill-opacity="0.7">${esc(d.subtitle || '')}</text>
  ${pillSvg}
  <text x="110" y="985" font-family="${FONT}" font-weight="600" font-size="24" fill="#fff" fill-opacity="0.75">ĐỘ GẮT</text>
  ${bars}
</svg>`;
}

function neon(d) {
  const W = 900, H = 1100;
  const grid = Array.from({ length: 19 }, (_, i) =>
    `<line x1="0" y1="${i * 60}" x2="${W}" y2="${i * 60}" stroke="#1d1d33" stroke-width="2"/>`
  ).join('');
  const rows = [
    ['TỔNG TIN', d.total, '#00f0ff'],
    ['TUẦN NÀY', d.week, '#ff2e88'],
    ['HẠNG', rankLabel(d.rank), '#c6ff00'],
  ];
  const rowSvg = rows
    .map(
      ([label, value, color], i) => `
    <text x="90" y="${700 + i * 110}" font-family="${FONT}" font-weight="600" font-size="30" fill="#9aa0c8">${label}</text>
    <text x="810" y="${700 + i * 110}" text-anchor="end" font-family="${FONT}" font-weight="900" font-size="64" fill="${color}" filter="url(#glow)">${esc(value)}</text>`
    )
    .join('');
  const bars = Array.from({ length: 10 }, (_, i) => {
    const on = i < d.power;
    return `<rect x="${90 + i * 70}" y="984" width="58" height="30" fill="${on ? '#ff2e88' : '#1d1d33'}" filter="${on ? 'url(#glow)' : ''}"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="7" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <rect width="${W}" height="${H}" fill="#07070d"/>
  ${grid}
  <rect x="50" y="50" width="800" height="1000" rx="30" fill="none" stroke="#ff2e88" stroke-width="6" filter="url(#glow)"/>
  <text x="450" y="150" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="72" fill="#00f0ff" filter="url(#glow)">${esc(d.title)}</text>
  ${avatarBlock(d, 300, 200, 300, { fill: '#1d1d33', text: '#00f0ff' })}
  <rect x="300" y="200" width="300" height="300" fill="none" stroke="#00f0ff" stroke-width="5" filter="url(#glow)"/>
  <text x="450" y="580" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="78" fill="#fff">${esc(clip(d.name.toUpperCase(), 18))}</text>
  ${rowSvg}
  <text x="90" y="968" font-family="${FONT}" font-weight="600" font-size="26" fill="#9aa0c8">ĐỘ GẮT</text>
  ${bars}
</svg>`;
}

/** Dựng SVG cho phong cách đã chọn. d: { title, name, subtitle, total, week, rank, power, avatar } */
export function buildSvg(style, d) {
  const data = { title: 'PLAYER CARD', subtitle: '', avatar: null, ...d };
  data.level = d.level ?? Math.max(1, Math.floor(Math.log2((d.total || 0) + 1)));
  if (style === 'glass') return glass(data);
  if (style === 'neon') return neon(data);
  return brutal(data);
}

/** Chuyển SVG sang PNG. Resvg là lớp của @resvg/resvg-wasm đã khởi tạo; fontBuffers là danh sách TTF. */
export function svgToPng(svg, Resvg, fontBuffers) {
  const r = new Resvg(svg, {
    fitTo: { mode: 'width', value: 600 },
    font: {
      fontBuffers,
      loadSystemFonts: false,
      defaultFontFamily: 'Be Vietnam Pro',
    },
  });
  // Giải phóng bộ nhớ wasm sau mỗi lần vẽ, tránh lỗi khi vẽ nhiều ảnh trong cùng một instance.
  const img = r.render();
  try {
    return img.asPng();
  } finally {
    img.free();
    r.free();
  }
}

/* ======================================================================
 * THẺ BANNER: đấu xúc xắc (versus), bảng xếp hạng (list), thẻ một người (single)
 * Mỗi kiểu có 3 phong cách: brutal, glass, neon.
 * ====================================================================== */

const INK = { brutal: '#000', glass: '#fff', neon: '#fff' };
const ACCENT = { brutal: '#000', glass: '#fff', neon: '#00f0ff' };

function bannerBg(style) {
  if (style === 'glass') {
    return `<defs>
      <linearGradient id="bgg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b1020"/><stop offset="1" stop-color="#1b1245"/></linearGradient>
      <radialGradient id="ba"><stop offset="0" stop-color="#ff5fa2" stop-opacity="0.9"/><stop offset="1" stop-color="#ff5fa2" stop-opacity="0"/></radialGradient>
      <radialGradient id="bb"><stop offset="0" stop-color="#4fd1ff" stop-opacity="0.9"/><stop offset="1" stop-color="#4fd1ff" stop-opacity="0"/></radialGradient>
      <radialGradient id="bc"><stop offset="0" stop-color="#8b5cf6" stop-opacity="0.9"/><stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="900" height="1100" fill="url(#bgg)"/>
    <circle cx="150" cy="150" r="300" fill="url(#ba)"/>
    <circle cx="780" cy="500" r="320" fill="url(#bb)"/>
    <circle cx="250" cy="950" r="320" fill="url(#bc)"/>`;
  }
  if (style === 'neon') {
    const grid = Array.from({ length: 19 }, (_, i) =>
      `<line x1="0" y1="${i * 60}" x2="900" y2="${i * 60}" stroke="#1d1d33" stroke-width="2"/>`
    ).join('');
    return `<rect width="900" height="1100" fill="#07070d"/>${grid}`;
  }
  return '<rect width="900" height="1100" fill="#FFE600"/>';
}

/** Khung chứa nội dung, mỗi phong cách một kiểu. */
function bannerPanel(style, x, y, w, h) {
  if (style === 'glass') {
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="40" fill="#fff" fill-opacity="0.12" stroke="#fff" stroke-opacity="0.5" stroke-width="2"/>`;
  }
  if (style === 'neon') {
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="20" fill="#0d0d18" stroke="#ff2e88" stroke-width="4"/>`;
  }
  return `<rect x="${x + 12}" y="${y + 12}" width="${w}" height="${h}" fill="#000"/>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff" stroke="#000" stroke-width="10"/>`;
}

function bannerTitle(style, text, y = 130) {
  const color = style === 'neon' ? '#00f0ff' : INK[style];
  return `<text x="60" y="${y}" font-family="${FONT}" font-weight="900" font-size="60" fill="${color}">${esc(clip(text, 26))}</text>`;
}

function bannerHeadline(style, text, y) {
  const color = style === 'neon' ? '#ff2e88' : INK[style];
  return `<text x="450" y="${y}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="52" fill="${color}">${esc(clip(text, 26))}</text>`;
}

function avatarFor(style, d, x, y, size) {
  return avatarBlock(d, x, y, size, {
    shape: style === 'glass' ? 'circle' : 'rect',
    fill: style === 'brutal' ? '#000' : style === 'neon' ? '#1d1d33' : 'rgba(255,255,255,0.25)',
    text: style === 'brutal' ? '#fff' : style === 'neon' ? '#00f0ff' : '#fff',
    clipId: 'bav' + (x | 0),
  });
}

/** Đấu hai người: s = { title, headline, left:{name,avatar,value}, right:{...}, footer:[] } */
function versusBanner(style, s) {
  const ink = INK[style];
  const sides = [
    { p: s.left, x: 60 },
    { p: s.right, x: 470 },
  ];
  const sideSvg = sides
    .map(({ p, x }) => `
    ${bannerPanel(style, x, 300, 370, 500)}
    ${avatarFor(style, { name: p.name, avatar: p.avatar }, x + 55, 340, 260)}
    <text x="${x + 185}" y="660" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="42" fill="${ink}">${esc(clip(String(p.name).toUpperCase(), 14))}</text>
    <text x="${x + 185}" y="760" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="96" fill="${style === 'neon' ? '#00f0ff' : ink}">${esc(p.value)}</text>`)
    .join('');
  const footer = (s.footer || []).slice(0, 2).map((line, i) =>
    `<text x="450" y="${880 + i * 60}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="38" fill="${ink}">${esc(clip(line, 34))}</text>`
  ).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1100" viewBox="0 0 900 1100">
  ${bannerBg(style)}
  ${bannerTitle(style, s.title)}
  ${bannerHeadline(style, s.headline, 240)}
  ${sideSvg}
  ${footer}
</svg>`;
}

/** Bảng xếp hạng: s = { title, headline, rows:[{ name, value }] } */
function listBanner(style, s) {
  const ink = INK[style];
  const rows = (s.rows || []).slice(0, 8);
  const rowSvg = rows
    .map((r, i) => {
      const y = 330 + i * 95;
      return `
      <circle cx="120" cy="${y - 12}" r="32" fill="${style === 'brutal' ? '#000' : style === 'neon' ? '#ff2e88' : 'rgba(255,255,255,0.25)'}"/>
      <text x="120" y="${y}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="36" fill="${style === 'brutal' ? '#FFE600' : '#fff'}">${i + 1}</text>
      <text x="180" y="${y}" font-family="${FONT}" font-weight="800" font-size="40" fill="${ink}">${esc(clip(r.name, 20))}</text>
      <text x="800" y="${y}" text-anchor="end" font-family="${FONT}" font-weight="900" font-size="40" fill="${style === 'neon' ? '#00f0ff' : ink}">${esc(r.value)}</text>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1100" viewBox="0 0 900 1100">
  ${bannerBg(style)}
  ${bannerTitle(style, s.title)}
  ${bannerHeadline(style, s.headline, 215)}
  ${bannerPanel(style, 60, 260, 780, 780)}
  ${rowSvg}
</svg>`;
}

/** Thẻ một người: s = { title, headline, name, avatar, lines:[] } */
function singleBanner(style, s) {
  const ink = INK[style];
  const lines = (s.lines || []).slice(0, 4).map((line, i) =>
    `<text x="450" y="${850 + i * 52}" text-anchor="middle" font-family="${FONT}" font-weight="600" font-size="36" fill="${ink}">${esc(clip(line, 34))}</text>`
  ).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1100" viewBox="0 0 900 1100">
  ${bannerBg(style)}
  ${bannerTitle(style, s.title)}
  ${bannerPanel(style, 60, 200, 780, 840)}
  ${avatarFor(style, { name: s.name, avatar: s.avatar }, 260, 250, 380)}
  <text x="450" y="700" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="64" fill="${ink}">${esc(clip(String(s.name).toUpperCase(), 18))}</text>
  ${bannerHeadline(style, s.headline, 780)}
  ${lines}
</svg>`;
}

/**
 * Dựng thẻ banner. kind: 'versus' | 'list' | 'single'.
 * Trả về SVG để svgToPng vẽ tiếp.
 */
export function buildBannerSvg(style, kind, spec) {
  const st = STYLES.includes(style) ? style : 'brutal';
  if (kind === 'versus') return versusBanner(st, spec);
  if (kind === 'dice') return diceBanner(st, spec);
  if (kind === 'list') return listBanner(st, spec);
  return singleBanner(st, spec);
}

/* ======================================================================
 * ẢNH XÚC XẮC: ba viên xúc xắc với chấm đúng vị trí
 * ====================================================================== */

const PIPS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function dieSvg(style, value, x, y, size) {
  const ink = style === 'brutal' ? '#000' : style === 'neon' ? '#00f0ff' : '#fff';
  const face =
    style === 'glass'
      ? `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="36" fill="#fff" fill-opacity="0.16" stroke="#fff" stroke-opacity="0.5" stroke-width="2"/>`
      : style === 'neon'
        ? `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="24" fill="#0d0d18" stroke="#ff2e88" stroke-width="4"/>`
        : `<rect x="${x + 8}" y="${y + 8}" width="${size}" height="${size}" rx="24" fill="#000"/>
           <rect x="${x}" y="${y}" width="${size}" height="${size}" rx="24" fill="#fff" stroke="#000" stroke-width="8"/>`;
  const pips = (PIPS[value] || []).map((i) => {
    const cx = x + size * (0.25 + 0.25 * (i % 3));
    const cy = y + size * (0.25 + 0.25 * Math.floor(i / 3));
    return `<circle cx="${cx}" cy="${cy}" r="${size * 0.075}" fill="${ink}"/>`;
  }).join('');
  return face + pips;
}

function diceBanner(style, s) {
  const ink = INK[style];
  const values = (s.values || []).slice(0, 3);
  const size = 220;
  const gap = (780 - size * values.length) / (values.length + 1);
  const diceSvg = values
    .map((v, i) => dieSvg(style, v, 60 + gap * (i + 1) + size * i, 360, size))
    .join('');
  const footer = (s.footer || []).filter(Boolean).slice(0, 2).map((line, i) =>
    `<text x="450" y="${720 + i * 60}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="38" fill="${ink}">${esc(clip(line, 34))}</text>`
  ).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1100" viewBox="0 0 900 1100">
  ${bannerBg(style)}
  ${bannerTitle(style, s.title)}
  ${bannerHeadline(style, s.headline, 240)}
  ${bannerPanel(style, 60, 290, 780, 360)}
  ${diceSvg}
  ${footer}
</svg>`;
}
