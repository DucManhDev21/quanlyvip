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
    <rect x="${110 + i * 230}" y="740" width="200" height="150" rx="40" fill="#fff" fill-opacity="0.12" stroke="url(#edge)" stroke-width="2"/>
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
  <rect x="60" y="60" width="780" height="980" rx="80" fill="url(#fill)" stroke="url(#edge)" stroke-width="3"/>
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
  return r.render().asPng();
}
