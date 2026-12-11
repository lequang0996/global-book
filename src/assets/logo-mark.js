// Logo Global Book (tự vẽ): cuốn sách mở màu kem, phía sau là quả địa cầu vàng như mặt trời mọc, ngôi sao lấp lánh (AI).
// Nét dày, ít chi tiết để nhìn rõ ở cỡ icon nhỏ. Hệ toạ độ 128×128.
// Dùng chung cho logo trong app (icons.tsx) và icon launcher/splash/store (scripts/make-icons.mjs).

const NAVY = '#13294F';
const GOLD = '#F5B841';
const GOLD_2 = '#FFD978';
const PAGE = '#FFF8EB';
const PAGE_2 = '#F1E3C8';

// cuốn sách: hai trang cong, gáy ở giữa (x = 64)
const LEFT = 'M64 58C52 50 36 47 18 49v44c18-2 34 1 46 9Z';
const RIGHT = 'M64 58c12-8 28-11 46-9v44c-18-2-34 1-46 9Z';
const COVER = 'M64 104c-12-8-29-11-50-9V51l-4 1v48c22-2 39 1 54 9 15-8 32-11 54-9V52l-4-1v44c-21-2-38 1-50 9Z';
// ngôi sao 4 cánh (AI)
const star = (x, y, r) =>
  `M${x} ${y - r}C${x + r * 0.18} ${y - r * 0.18} ${x + r * 0.18} ${y - r * 0.18} ${x + r} ${y}C${x + r * 0.18} ${y + r * 0.18} ${x + r * 0.18} ${y + r * 0.18} ${x} ${y + r}C${x - r * 0.18} ${y + r * 0.18} ${x - r * 0.18} ${y + r * 0.18} ${x - r} ${y}C${x - r * 0.18} ${y - r * 0.18} ${x - r * 0.18} ${y - r * 0.18} ${x} ${y - r}Z`;

/** Quả địa cầu (mặt trời mọc) sau cuốn sách: hình tròn + kinh tuyến/vĩ tuyến. */
function globe(fill, line, w) {
  return `<circle cx="64" cy="50" r="30" fill="${fill}"/>
  <g fill="none" stroke="${line}" stroke-width="${w}" stroke-linecap="round">
    <ellipse cx="64" cy="50" rx="13" ry="30"/>
    <path d="M64 20v38M39 34c16 5 34 5 50 0M35 47c19 6 39 6 58 0"/>
  </g>`;
}

/**
 * @param {string} p tiền tố id (mỗi lần vẽ phải khác nhau để gradient không trùng trong cùng trang)
 * @param {{ bg?: 'square' | 'round' | 'none', mono?: boolean, rx?: number }} [o]
 */
export function logoSvgInner(p, o = {}) {
  const bg = o.bg ?? 'square';
  if (o.mono) {
    // icon đơn sắc (Android 13 themed icon): chỉ hình bóng màu trắng, nét bên trong khoét bằng màu đen
    return `<circle cx="64" cy="50" r="30" fill="#fff"/>
    <path d="${LEFT}" fill="#fff" stroke="#000" stroke-width="5" stroke-linejoin="round"/>
    <path d="${RIGHT}" fill="#fff" stroke="#000" stroke-width="5" stroke-linejoin="round"/>
    <path d="${star(100, 22, 9)}" fill="#fff"/>`;
  }
  const defs = `<defs>
    <linearGradient id="${p}bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2B4F8C"/><stop offset=".55" stop-color="#1B3768"/><stop offset="1" stop-color="#0F2147"/></linearGradient>
    <linearGradient id="${p}gd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${GOLD_2}"/><stop offset="1" stop-color="${GOLD}"/></linearGradient>
    <linearGradient id="${p}pl" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${PAGE}"/><stop offset="1" stop-color="${PAGE_2}"/></linearGradient>
    <linearGradient id="${p}pr" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="${PAGE}"/><stop offset="1" stop-color="${PAGE_2}"/></linearGradient>
  </defs>`;
  const back =
    bg === 'square'
      ? `<rect width="128" height="128" rx="${o.rx ?? 28}" fill="url(#${p}bg)"/>`
      : bg === 'round'
        ? `<circle cx="64" cy="64" r="64" fill="url(#${p}bg)"/>`
        : '';
  return `${defs}${back}
  <circle cx="64" cy="50" r="37" fill="${GOLD_2}" opacity=".18"/>
  ${globe(`url(#${p}gd)`, NAVY, 2.8)}
  <path d="${COVER}" fill="${GOLD}" stroke="${NAVY}" stroke-width="3" stroke-linejoin="round"/>
  <path d="${LEFT}" fill="url(#${p}pl)" stroke="${NAVY}" stroke-width="3" stroke-linejoin="round"/>
  <path d="${RIGHT}" fill="url(#${p}pr)" stroke="${NAVY}" stroke-width="3" stroke-linejoin="round"/>
  <g fill="none" stroke="${NAVY}" stroke-width="3" stroke-linecap="round" opacity=".55">
    <path d="M28 62c9-.5 17 1 26 4.5M28 72c9-.5 17 1 26 4.5M28 82c7-.4 13 .6 19 2.6"/>
    <path d="M100 62c-9-.5-17 1-26 4.5M100 72c-9-.5-17 1-26 4.5M100 82c-7-.4-13 .6-19 2.6"/>
  </g>
  <path d="${star(100, 22, 9)}" fill="${GOLD_2}"/>
  <path d="${star(111, 38, 4.5)}" fill="${GOLD_2}" opacity=".8"/>`;
}

/** SVG hoàn chỉnh (dùng cho script tạo icon). */
export function logoSvg(p = 'gb', o = {}, size) {
  const wh = size ? ` width="${size}" height="${size}"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"${wh}>${logoSvgInner(p, o)}</svg>`;
}
