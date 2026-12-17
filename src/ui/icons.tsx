/** Bộ icon tự vẽ (chỉ những icon ứng dụng thực sự dùng). Nét 1.75, khung 24×24, màu theo currentColor. */
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { logoSvgInner } from '../assets/logo-mark.js';

const P: Record<string, JSX.Element> = {
  compass: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m15.6 8.4-2.2 5-5 2.2 2.2-5 5-2.2Z" />
    </>
  ),
  library: (
    <>
      <path d="M4 19.5V5a2 2 0 0 1 2-2h3v16.5" />
      <path d="M9 3h3a2 2 0 0 1 2 2v14.5" />
      <path d="m14.5 5.2 3-0.9a1.5 1.5 0 0 1 1.9 1l3.3 11.6a1.5 1.5 0 0 1-1 1.9l-3 .9" />
      <path d="M2.5 21h19" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  reorder: (
    <>
      <path d="M4 8h12M13 4.5 16.5 8 13 11.5" />
      <path d="M20 16H8m3-3.5L7.5 16l3.5 3.5" />
    </>
  ),
  home: (
    <>
      <path d="M3.5 10.5 12 3.5l8.5 7" />
      <path d="M5.5 9v10a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V9" />
      <path d="M9.8 20.5v-5.3a1 1 0 0 1 1-1h2.4a1 1 0 0 1 1 1v5.3" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
    </>
  ),
  crown: (
    <>
      <path d="m3 7 4.5 4L12 4l4.5 7L21 7l-2 11H5L3 7Z" />
      <path d="M5 21h14" />
    </>
  ),
  gem: (
    <>
      <path d="M6 3h12l4 6-10 12L2 9l4-6Z" />
      <path d="M2 9h20M12 21 8.5 9 12 3l3.5 6L12 21" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M9.2 9.2a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.6-2.8 2.6M12 17h.01" />
    </>
  ),
  back: <path d="M15 5l-7 7 7 7" />,
  chevronRight: <path d="m9 5 7 7-7 7" />,
  chevronLeft: <path d="m15 5-7 7 7 7" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  check: <path d="m4.5 12.5 5 5 10-11" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.6-3.6" />
    </>
  ),
  file: (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1" />
      <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M2.5 12h19M12 2.5c2.6 2.8 3.8 6 3.8 9.5s-1.2 6.7-3.8 9.5c-2.6-2.8-3.8-6-3.8-9.5S9.4 5.3 12 2.5Z" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" />,
  play: <path d="M7 4.5v15l12-7.5-12-7.5Z" fill="currentColor" stroke="none" />,
  pause: (
    <>
      <rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none" />
      <rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none" />
    </>
  ),
  stop: <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />,
  speaker: (
    <>
      <path d="M4 9.5h3.5L12 5v14l-4.5-4.5H4v-5Z" />
      <path d="M15.5 9a4 4 0 0 1 0 6M18.5 6a8 8 0 0 1 0 12" />
    </>
  ),
  headphones: (
    <>
      <path d="M3.5 18v-5a8.5 8.5 0 0 1 17 0v5" />
      <path d="M20.5 15v3a2.5 2.5 0 0 1-2.5 2.5h-1v-7h1a2.5 2.5 0 0 1 2.5 2.5M3.5 15v3A2.5 2.5 0 0 0 6 20.5h1v-7H6A2.5 2.5 0 0 0 3.5 16" />
    </>
  ),
  skipPrev: (
    <>
      <path d="M18 5.5v13L9 12l9-6.5Z" fill="currentColor" stroke="none" />
      <path d="M6 5.5v13" stroke-width="2.2" />
    </>
  ),
  skipNext: (
    <>
      <path d="M6 5.5v13l9-6.5-9-6.5Z" fill="currentColor" stroke="none" />
      <path d="M18 5.5v13" stroke-width="2.2" />
    </>
  ),
  rewind: (
    <>
      <path d="M11.5 6.5v11L4 12l7.5-5.5Z" />
      <path d="M20 6.5v11L12.5 12 20 6.5Z" />
    </>
  ),
  forward: (
    <>
      <path d="M4 6.5v11l7.5-5.5L4 6.5Z" />
      <path d="M12.5 6.5v11L20 12l-7.5-5.5Z" />
    </>
  ),
  chevronDown: <path d="m5 9 7 7 7-7" />,
  chevronUp: <path d="m5 15 7-7 7 7" />,
  sortAsc: <path d="M7 4v16M3.5 16.5 7 20l3.5-3.5M13 6h3M13 11h5M13 16h7" />,
  sortDesc: <path d="M7 20V4M3.5 7.5 7 4l3.5 3.5M13 6h7M13 11h5M13 16h3" />,
  filter: <path d="M4 5h16l-6 7.5V19l-4 1.5v-8L4 5Z" />,
  gauge: (
    <>
      <path d="M4.2 17.5a9 9 0 1 1 15.6 0" />
      <path d="m12 13.5 4-5" stroke-width="2.2" />
    </>
  ),
  list: <path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" />,
  pen: (
    <>
      <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  sparkles: (
    <>
      <path d="M11 3.5 12.6 8a3 3 0 0 0 1.9 1.9L19 11.5l-4.5 1.6a3 3 0 0 0-1.9 1.9L11 19.5 9.4 15a3 3 0 0 0-1.9-1.9L3 11.5l4.5-1.6A3 3 0 0 0 9.4 8L11 3.5Z" />
      <path d="M19 2.5v4M17 4.5h4" />
    </>
  ),
  type: <path d="M4 7V5h16v2M9 19h6M12 5v14" />,
  download: <path d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 20h16" />,
  upload: <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M4 20h16" />,
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
      <path d="M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16" />
      <path d="M20 20v-4h-4" />
    </>
  ),
  trash: <path d="M4 7h16M10 11v6M14 11v6M5.5 7l1 12.5A1.6 1.6 0 0 0 8 21h8a1.6 1.6 0 0 0 1.6-1.5L18.5 7M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />,
  userSearch: (
    <>
      <circle cx="9" cy="8" r="4" />
      <path d="M2.5 20a6.5 6.5 0 0 1 10-5.5" />
      <circle cx="17.5" cy="16.5" r="3" />
      <path d="m21.5 20.5-1.8-1.8" />
    </>
  ),
  book: (
    <>
      <path d="M12 6.5c-2-1.7-5-2.3-8.5-2v14c3.5-.3 6.5.3 8.5 2 2-1.7 5-2.3 8.5-2v-14c-3.5-.3-6.5.3-8.5 2Z" />
      <path d="M12 6.5v14" />
    </>
  ),
  share: (
    <>
      <circle cx="18" cy="5" r="2.5" />
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="19" r="2.5" />
      <path d="m8.2 10.8 7.6-4.5M8.2 13.2l7.6 4.5" />
    </>
  ),
  flag: <path d="M5 21V4m0 0h11l-2 4 2 4H5" />,
  manga: (
    <>
      <rect x="3" y="3.5" width="18" height="17" rx="2" />
      <path d="M12 3.5v8M3 11.5h18" />
      <path d="M14.5 14.5h4v3.2h-2.2l-1.8 1.3v-1.3" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  more: (
    <>
      <circle cx="5" cy="12" r="1.3" fill="currentColor" />
      <circle cx="12" cy="12" r="1.3" fill="currentColor" />
      <circle cx="19" cy="12" r="1.3" fill="currentColor" />
    </>
  ),
  cloud: <path d="M7 18.5h10.5a4 4 0 0 0 .6-8A6 6 0 0 0 6.6 9.2 4.7 4.7 0 0 0 7 18.5Z" />,
  shield: (
    <>
      <path d="M12 3 4.5 6v5.5c0 4.5 3.2 8.3 7.5 9.5 4.3-1.2 7.5-5 7.5-9.5V6L12 3Z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.8" />
      <path d="m4 18 5-5 3.5 3.5L15 14l5 4.5" />
    </>
  ),
  mail: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3.5 6.5 8.5 6.5 8.5-6.5" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>
  ),
  star: <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9L12 3.5Z" />,
  grid: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.8" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.8" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </>
  ),
  eraser: (
    <>
      <path d="m14.5 4.5 5 5-9.5 9.5H5.5l-2-2a1.8 1.8 0 0 1 0-2.5L14.5 4.5Z" />
      <path d="M9 9.5l5 5M10 19h10" />
    </>
  ),
  timer: (
    <>
      <circle cx="12" cy="13.5" r="7.5" />
      <path d="M12 9.5v4l2.5 2M9.5 2.5h5" />
    </>
  ),
  ad: (
    <>
      <rect x="2.5" y="5" width="19" height="14" rx="3" />
      <path d="m10 9.5 4.5 2.5-4.5 2.5v-5Z" fill="currentColor" />
    </>
  ),
  bolt: <path d="M13 2.5 4.5 13.5h6.5l-1 8 8.5-11h-6.5l1-8Z" />,
};

export type IconName = keyof typeof P;

export function Icon({ name, size = 22, class: cls = '', stroke = 1.75 }: { name: IconName; size?: number; class?: string; stroke?: number }) {
  return (
    <svg
      class={`icon ${cls}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={stroke}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {P[name]}
    </svg>
  );
}

/** Cờ nhỏ cho bảng chọn ngôn ngữ. */
export function Flag({ code, size = 28 }: { code: 'vi' | 'en'; size?: number }) {
  if (code === 'vi')
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" class="flag" aria-hidden="true">
        <circle cx="16" cy="16" r="16" fill="#DA251D" />
        <path d="m16 7.5 2.3 7h7.3l-5.9 4.3 2.3 7-6-4.3-6 4.3 2.3-7-5.9-4.3h7.3z" fill="#FFDD00" />
      </svg>
    );
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" class="flag" aria-hidden="true">
      <defs>
        <clipPath id="fc">
          <circle cx="16" cy="16" r="16" />
        </clipPath>
      </defs>
      <g clip-path="url(#fc)">
        <rect width="32" height="32" fill="#012169" />
        <path d="M0 0l32 32M32 0 0 32" stroke="#fff" stroke-width="6" />
        <path d="M0 0l32 32M32 0 0 32" stroke="#C8102E" stroke-width="2.4" />
        <path d="M16 0v32M0 16h32" stroke="#fff" stroke-width="9" />
        <path d="M16 0v32M0 16h32" stroke="#C8102E" stroke-width="5" />
      </g>
    </svg>
  );
}

/** Logo ứng dụng (địa cầu phát sáng + sách mở), id gradient riêng cho từng lần vẽ. */
let logoSeq = 0;
export function Logo({ size = 40 }: { size?: number }) {
  const [id] = useState(() => `lg${++logoSeq}-`);
  return <svg width={size} height={size} viewBox="0 0 128 128" aria-hidden="true" class="logo" dangerouslySetInnerHTML={{ __html: logoSvgInner(id, { rx: 30 }) }} />;
}
