// Hình nền tự vẽ (nét doodle): sách mở, trăng khuyết, ngôi sao, bút lông, địa cầu, mây, lấp lánh. Ô lặp 280×280.
export function doodleTile(stroke, opacity) {
  const g = `fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="280" height="280" viewBox="0 0 280 280"><g ${g} opacity="${opacity}">
<path d="M22 58c10-6 22-7 32-2v30c-10-5-22-4-32 2Z M54 56c10-5 22-4 32 2v30c-10-6-22-7-32-2"/><path d="M28 66c7-3 14-3 20 0M28 73c7-3 14-3 20 0M60 66c6-3 13-3 20 0M60 73c6-3 13-3 20 0"/>
<path d="M150 22l4.5 9.5 10.5 1.3-7.7 7.2 2 10.4-9.3-5.1-9.3 5.1 2-10.4-7.7-7.2 10.5-1.3Z"/>
<path d="M236 76a20 20 0 1 0 14 34 16 16 0 1 1-14-34Z"/>
<path d="M40 214c18-30 44-48 70-56-10 22-30 44-58 58M52 214l-12 14M66 190l14 2M58 202l12 1"/>
<circle cx="190" cy="190" r="22"/><ellipse cx="190" cy="190" rx="9" ry="22"/><path d="M168 190h44M171 179h38M171 201h38"/>
<path d="M120 258c-10 0-14-10-6-15 0-9 12-12 17-5 6-6 17-2 17 6 8 0 10 14 0 14Z"/>
<path d="M248 248v8M244 252h8M14 130v8M10 134h8M232 18v8M228 22h8M200 250v6M197 253h6"/>
<path d="M96 120c4 0 6-2 6-6 0 4 2 6 6 6-4 0-6 2-6 6 0-4-2-6-6-6Z M140 160c3 0 5-2 5-5 0 3 2 5 5 5-3 0-5 2-5 5 0-3-2-5-5-5Z"/>
</g><g fill="${stroke}" opacity="${opacity}"><circle cx="128" cy="78" r="1.6"/><circle cx="252" cy="160" r="1.6"/><circle cx="20" cy="262" r="1.6"/><circle cx="168" cy="110" r="1.2"/><circle cx="84" cy="250" r="1.2"/></g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
