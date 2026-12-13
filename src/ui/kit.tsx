/** Thành phần giao diện dùng chung: điều hướng, toast, sheet/modal, hộp xác nhận, bìa sách. */
import { signal } from '@preact/signals';
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from './icons';
import { t } from '../i18n';

// ---------------------------------------------------------------- ô nhập chữ
/**
 * Ô nhập không bị app ghi đè khi đang gõ: bàn phím tiếng Việt (Telex/VNI của Gboard, Laban Key…) soạn chữ ngay trong ô,
 * app ghi lại giá trị vào ô (kể cả giá trị cũ một nhịp) làm hỏng chữ đang soạn nên không gõ được dấu.
 * Chỉ ghi giá trị vào ô khi ô không được chọn hoặc khi xoá trắng (nút ×).
 */
function useOwnValue<T extends HTMLInputElement | HTMLTextAreaElement>(value: unknown) {
  const ref = useRef<T>(null);
  const v = value == null ? '' : String(value);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && el.value !== v && (document.activeElement !== el || v === '')) el.value = v;
  }, [v]);
  return [ref, v] as const;
}
export function TextInput({ value, ...rest }: JSX.IntrinsicElements['input']) {
  const [ref, v] = useOwnValue<HTMLInputElement>(value);
  return <input {...(rest as any)} ref={ref} defaultValue={v} />;
}
export function TextArea({ value, ...rest }: JSX.IntrinsicElements['textarea']) {
  const [ref, v] = useOwnValue<HTMLTextAreaElement>(value);
  return <textarea {...(rest as any)} ref={ref} defaultValue={v} />;
}

// ---------------------------------------------------------------- điều hướng
export type Route =
  | { name: 'hub' }
  | { name: 'library' }
  | { name: 'story'; id: string }
  | { name: 'reader'; id: string; idx: number }
  | { name: 'settings'; focus?: 'gemini' }
  | { name: 'premium' }
  | { name: 'guide' }
  | { name: 'policy' }
  | { name: 'stones' }
  | { name: 'resources' }
  | { name: 'online'; source?: string };

// mỗi lần mở app vào màn chọn chế độ đọc (Tiểu thuyết / Manga TTS / Tài liệu)
export const stack = signal<Route[]>([{ name: 'hub' }]);
export const route = () => stack.value[stack.value.length - 1];

export function go(r: Route, replace = false) {
  const s = stack.value;
  stack.value = replace ? [...s.slice(0, -1), r] : [...s, r];
}
export function goTab(r: Route) {
  stack.value = r.name === 'library' ? [r] : [{ name: 'library' }, r];
}
/** Về màn chọn chế độ đọc (icon nhà trên thanh trên). */
export function goHub() {
  stack.value = [{ name: 'hub' }];
}
export function back(): boolean {
  if (closeTopOverlay()) return true;
  if (stack.value.length > 1) {
    stack.value = stack.value.slice(0, -1);
    return true;
  }
  // Thư viện là gốc của chế độ Tiểu thuyết: back thì về màn chọn chế độ, ở màn đó back mới thoát app
  if (stack.value[0]?.name === 'library') {
    goHub();
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- lớp phủ (đóng bằng nút back Android)
const overlayClosers: (() => void)[] = [];
export function useOverlayClose(onClose: () => void) {
  useEffect(() => {
    overlayClosers.push(onClose);
    return () => {
      const i = overlayClosers.lastIndexOf(onClose);
      if (i >= 0) overlayClosers.splice(i, 1);
    };
  }, [onClose]);
}
function closeTopOverlay(): boolean {
  const c = overlayClosers[overlayClosers.length - 1];
  if (c) {
    c();
    return true;
  }
  return false;
}

export function Sheet({ onClose, children, title, wide, tall }: { onClose: () => void; children: ComponentChildren; title?: string; wide?: boolean; tall?: boolean }) {
  useOverlayClose(onClose);
  return (
    <div class="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class={`sheet${wide ? ' wide' : ''}${tall ? ' tall' : ''}`} role="dialog" aria-modal="true">
        {title ? (
          <div class="sheet-head">
            <div class="grip" />
            <div class="sheet-bar">
              <h2>{title}</h2>
              <button class="sheet-x" onClick={onClose} aria-label={t('close')}>
                <Icon name="close" size={18} stroke={2.2} />
              </button>
            </div>
          </div>
        ) : (
          <div class="grip" />
        )}
        {children}
      </div>
    </div>
  );
}

/** Tiêu đề trang dùng chung: dính trên cùng khi cuộn, nút quay lại tròn, dòng phụ nhỏ phía trên. */
export function PageHeader({ title, kicker, showBack, right }: { title: ComponentChildren; kicker?: ComponentChildren; showBack?: boolean; right?: ComponentChildren }) {
  const ref = useRef<HTMLElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    // tìm vùng cuộn gần nhất; khi đã cuộn thì header có nền đặc (trang truyện để trong suốt lúc ở đầu trang)
    let el: HTMLElement | null = ref.current?.parentElement ?? null;
    while (el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
    const target: HTMLElement | Window = el ?? window;
    const read = () => setStuck((el ? el.scrollTop : window.scrollY) > 4);
    read();
    target.addEventListener('scroll', read, { passive: true });
    return () => target.removeEventListener('scroll', read);
  }, []);
  return (
    <header ref={ref} class={stuck ? 'ph stuck' : 'ph'}>
      {showBack && (
        <button class="ph-back" onClick={back} aria-label={t('back')}>
          <Icon name="back" size={20} stroke={2.2} />
        </button>
      )}
      <div class="ph-t">
        {kicker && <small>{kicker}</small>}
        <h1>{title}</h1>
      </div>
      {right}
    </header>
  );
}

/** Ô chọn thay cho <select>: bấm mở danh sách dạng sheet, có dấu chọn. */
export function Select<T extends string | number>({
  value, options, onChange, title,
}: {
  value: T;
  options: { v: T; label: string; sub?: string }[];
  onChange: (v: T) => void;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const cur = options.find((o) => o.v === value);
  return (
    <>
      <button type="button" class="sel" onClick={() => setOpen(true)} aria-haspopup="listbox">
        <span class="sel-v">
          <b>{cur?.label ?? ''}</b>
          {cur?.sub && <small>{cur.sub}</small>}
        </span>
        <Icon name="chevronDown" size={18} />
      </button>
      {open && (
        <Sheet title={title} onClose={() => setOpen(false)}>
          <div class="opt-list" role="listbox">
            {options.map((o) => (
              <button
                key={String(o.v)}
                class={`opt ${o.v === value ? 'on' : ''}`}
                role="option"
                aria-selected={o.v === value}
                onClick={() => (onChange(o.v), setOpen(false))}
              >
                <span class="grow">
                  <b>{o.label}</b>
                  {o.sub && <small>{o.sub}</small>}
                </span>
                <span class="opt-check">{o.v === value && <Icon name="check" size={16} stroke={2.6} />}</span>
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  );
}

export function Modal({ onClose, children, dismissable = true }: { onClose: () => void; children: ComponentChildren; dismissable?: boolean }) {
  useOverlayClose(dismissable ? onClose : () => {});
  return (
    <div class="overlay centered" onClick={(e) => dismissable && e.target === e.currentTarget && onClose()}>
      <div class="modal" role="dialog" aria-modal="true">
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- toast
export const toastMsg = signal<{ text: string; id: number } | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, ms = 2600) {
  toastMsg.value = { text, id: Date.now() };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastMsg.value = null), ms);
}
export function Toasts() {
  const m = toastMsg.value;
  if (!m) return null;
  return (
    <div class="toast-wrap">
      <div class="toast" key={m.id}>
        {m.text}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- xác nhận
interface ConfirmState {
  text: string;
  danger?: boolean;
  okText?: string;
  resolve: (v: boolean) => void;
}
const confirmState = signal<ConfirmState | null>(null);
/** Biên tập / dịch cần API key Gemini: giải thích rồi mới chuyển đến ô nhập key trong Cài đặt. */
export async function askGeminiKey(text: string, okText: string) {
  if (await confirmBox(text, { okText })) go({ name: 'settings', focus: 'gemini' });
}
export function confirmBox(text: string, opts: { danger?: boolean; okText?: string } = {}): Promise<boolean> {
  return new Promise((resolve) => (confirmState.value = { text, ...opts, resolve }));
}
export function ConfirmHost() {
  const c = confirmState.value;
  if (!c) return null;
  const done = (v: boolean) => {
    confirmState.value = null;
    c.resolve(v);
  };
  return (
    <Modal onClose={() => done(false)}>
      <p style={{ fontSize: '16px', lineHeight: 1.55, margin: '4px 0 22px' }}>{c.text}</p>
      <div class="row" style={{ justifyContent: 'flex-end' }}>
        <button class="btn btn-ghost" onClick={() => done(false)}>
          {t('cancel')}
        </button>
        <button class={`btn ${c.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => done(true)}>
          {c.okText || t('yes')}
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- bìa
const PALETTES = [
  ['#5b3fc4', '#c05fb0'],
  ['#1f6f8b', '#4fd1c1'],
  ['#8a3b5c', '#e3a04a'],
  ['#2d2a6e', '#7b5cd6'],
  ['#3f5e2f', '#c9a227'],
  ['#7a2e2e', '#e07a5f'],
  ['#203a5c', '#9c6ade'],
];
function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
export function Cover({ title, src, width, seal }: { title: string; src?: string; width?: number; seal?: string }) {
  const [a, b] = PALETTES[hash(title) % PALETTES.length];
  const [failed, setFailed] = useState('');
  const img = src && failed !== src ? src : '';
  return (
    <div class="cover" style={width ? { width: `${width}px` } : undefined}>
      {img ? <img src={img} alt="" loading="lazy" referrerpolicy="no-referrer" onError={() => setFailed(img)} /> : null}
      {!img && (
        <div class="gen-cover" style={{ background: `linear-gradient(150deg, ${a}, ${b})` }}>
          <span class="orn" />
          <span class="t">{title}</span>
          <span class="seal">{seal || '✦'}</span>
        </div>
      )}
    </div>
  );
}

export function Item({
  icon, tone, title, desc, value, onClick, right,
}: {
  icon?: IconName;
  tone?: 'gold' | 'rose' | 'teal';
  title: ComponentChildren;
  desc?: ComponentChildren;
  value?: ComponentChildren;
  onClick?: () => void;
  right?: ComponentChildren;
}) {
  return (
    <button class="item" onClick={onClick} type="button">
      {icon && (
        <span class={`ic ${tone || ''}`}>
          <Icon name={icon} size={20} />
        </span>
      )}
      <span class="grow">
        <div class="t">{title}</div>
        {desc && <div class="d">{desc}</div>}
      </span>
      {value !== undefined && <span class="v">{value}</span>}
      {right}
      {onClick && !right && <Icon name="chevronRight" size={18} class="faint" />}
    </button>
  );
}

export function Switch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return <span class={`switch ${on ? 'on' : ''}`} role="switch" aria-checked={on} onClick={(e) => (e.stopPropagation(), onChange(!on))} />;
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: { v: T; label: ComponentChildren }[]; onChange: (v: T) => void }) {
  return (
    <div class="seg" role="tablist">
      {options.map((o) => (
        <button key={o.v} class={o.v === value ? 'on' : ''} onClick={() => onChange(o.v)} role="tab" aria-selected={o.v === value}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ProgressRing({ p, size = 22, label }: { p: number; size?: number; label?: string }) {
  const r = (size - 4) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} class="ring" viewBox={`0 0 ${size} ${size}`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line-2)" stroke-width="3" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--accent)"
        stroke-width="3"
        stroke-linecap="round"
        stroke-dasharray={`${c * Math.max(0.04, Math.min(1, p))} ${c}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      {label && (
        <text x="50%" y="50%" dominant-baseline="central" text-anchor="middle" class="ring-label" style={{ fontSize: `${Math.round(size * 0.26)}px` }}>
          {label}
        </text>
      )}
    </svg>
  );
}

/** Chọn file từ máy (Storage Access Framework qua <input type=file>, không cần quyền bộ nhớ). */
export function pickFile(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.multiple = multiple;
    inp.onchange = () => resolve(Array.from(inp.files || []));
    inp.click();
  });
}
