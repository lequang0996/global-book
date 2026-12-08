// Logo Global Book (tự vẽ): quả địa cầu lưới phát sáng xanh ngọc + cuốn sách mở có dải đánh dấu.
// Hệ toạ độ 128×128. Dùng chung cho logo trong app (icons.tsx) và icon launcher/splash/store (scripts/make-icons.mjs).

const NAVY = '#0B2340';
const CYAN = '#43D4F2';

/** Lưới địa cầu (chỉ nét). */
function globe(stroke, w) {
  return `<g fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round">
    <circle cx="64" cy="62" r="50"/>
    <ellipse cx="64" cy="62" rx="20" ry="50"/>
    <ellipse cx="64" cy="62" rx="38" ry="50"/>
    <path d="M64 12v100M14 62h100M21 37h86M21 87h86"/>
  </g>`;
}

/**
 * @param {string} p tiền tố id (mỗi lần vẽ phải khác nhau để gradient/filter không trùng trong cùng trang)
 * @param {{ bg?: 'square' | 'round' | 'none', mono?: boolean, rx?: number }} [o]
 */
export function logoSvgInner(p, o = {}) {
  const bg = o.bg ?? 'square';
  if (o.mono) {
    return `${globe('#fff', 4)}
    <path d="M18 50v46c16-3 32-1 46 6 14-7 30-9 46-6V50" fill="#fff"/>
    <path d="M64 44c-12-7-26-9-40-7v52c14-2 28 0 40 7 12-7 26-9 40-7V37c-14-2-28 0-40 7Z" fill="#fff" stroke="#000" stroke-width="0"/>`;
  }
  const defs = `<defs>
    <radialGradient id="${p}bg" cx=".5" cy=".42" r=".75"><stop offset="0" stop-color="#14406B"/><stop offset=".6" stop-color="#0B2443"/><stop offset="1" stop-color="#06121F"/></radialGradient>
    <linearGradient id="${p}pg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#DCEBF7"/></linearGradient>
    <linearGradient id="${p}cv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2A86CF"/><stop offset="1" stop-color="#155A98"/></linearGradient>
    <filter id="${p}gl" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.6"/></filter>
    <filter id="${p}gs" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.2"/></filter>
  </defs>`;
  const back =
    bg === 'square'
      ? `<rect width="128" height="128" rx="${o.rx ?? 28}" fill="url(#${p}bg)"/>`
      : bg === 'round'
        ? `<circle cx="64" cy="64" r="64" fill="url(#${p}bg)"/>`
        : '';
  return `${defs}${back}
  <g filter="url(#${p}gl)">${globe(CYAN, 5.5)}</g>
  <g opacity=".9" filter="url(#${p}gs)">${globe('#9BEFFF', 3.4)}</g>
  ${globe('#F4FDFF', 2.6)}
  <g transform="translate(64 76) scale(.82) translate(-64 -72)">
  <path d="M64 50c-14-7-31-9-50-7v57c18-3 35-1 50 6 15-7 32-9 50-6V43c-19-2-36 0-50 7Z" fill="url(#${p}cv)" stroke="${NAVY}" stroke-width="3.4" stroke-linejoin="round"/>
  <path d="M64 47c-13-7-28-9-43-7v53c15-2 30 0 43 7 13-7 28-9 43-7V40c-15-2-30 0-43 7Z" fill="#C5DDF0" stroke="${NAVY}" stroke-width="3.4" stroke-linejoin="round"/>
  <path d="M64 44c-12-7-26-9-40-7v52c14-2 28 0 40 7Z" fill="url(#${p}pg)" stroke="${NAVY}" stroke-width="3.4" stroke-linejoin="round"/>
  <path d="M64 44c12-7 26-9 40-7v43l-10 10c-11-1-21 1-30 6Z" fill="url(#${p}pg)" stroke="${NAVY}" stroke-width="3.4" stroke-linejoin="round"/>
  <path d="M104 80l-10 10c0-5 3-9 10-10Z" fill="#A9C9E6" stroke="${NAVY}" stroke-width="2.6" stroke-linejoin="round"/>
  <g fill="none" stroke="${NAVY}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round">
    <path d="M30 45.5c8-.6 15 .4 27 3.5v12c-12-3-19-4-27-3.5Z"/>
    <path d="M30 62c4-.2 7 0 11 .7v10c-4-.7-7-.9-11-.7ZM45 63.4c4 .7 8 1.8 12 3v9.6c-4-1.2-8-2.3-12-3Z"/>
    <path d="M30 76.5c8-.4 15 .6 27 3.6v8.6c-12-3-19-4-27-3.6Z"/>
    <path d="M71 53c5-2 9-3.3 13-4M71 60c5-2 9-3.3 13-4M71 67c8-3 16-4.4 26-4.4M71 74c8-3 16-4.4 26-4.4M71 81c6-2.4 12-3.6 18-4"/>
    <path d="M64 44v57"/>
  </g>
  <path d="M88 37.4V57l4.5-3.6L97 57V37.4" fill="${CYAN}" stroke="${NAVY}" stroke-width="2.6" stroke-linejoin="round"/>
  </g>`;
}

/** SVG hoàn chỉnh (dùng cho script tạo icon). */
export function logoSvg(p = 'gb', o = {}, size) {
  const wh = size ? ` width="${size}" height="${size}"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"${wh}>${logoSvgInner(p, o)}</svg>`;
}
