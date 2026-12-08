/** Thành phần giao diện dùng chung: điều hướng, toast, sheet/modal, hộp xác nhận, bìa sách. */
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { Icon, type IconName } from './icons';
import { t } from '../i18n';

// ---------------------------------------------------------------- điều hướng
export type Route =
  | { name: 'library' }
  | { name: 'story'; id: string }
  | { name: 'reader'; id: string; idx: number }
  | { name: 'settings' }
  | { name: 'premium' }
  | { name: 'guide' }
  | { name: 'resources' };

export const stack = signal<Route[]>([{ name: 'library' }]);
export const route = () => stack.value[stack.value.length - 1];

export function go(r: Route, replace = false) {
  const s = stack.value;
  stack.value = replace ? [...s.slice(0, -1), r] : [...s, r];
}
export function goTab(r: Route) {
  stack.value = r.name === 'library' ? [r] : [{ name: 'library' }, r];
}
export function back(): boolean {
  if (closeTopOverlay()) return true;
  if (stack.value.length > 1) {
    stack.value = stack.value.slice(0, -1);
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

export function Sheet({ onClose, children, title, wide }: { onClose: () => void; children: ComponentChildren; title?: string; wide?: boolean }) {
  useOverlayClose(onClose);
  return (
    <div class="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class={`sheet${wide ? ' wide' : ''}`} role="dialog" aria-modal="true">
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
      <p style={{ fontSize: 16, lineHeight: 1.55, margin: '4px 0 22px' }}>{c.text}</p>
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
  return (
    <div class="cover" style={width ? { width } : undefined}>
      {src ? (
        <img src={src} alt="" loading="lazy" referrerpolicy="no-referrer" onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = 'none')} />
      ) : null}
      {!src && (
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

export function ProgressRing({ p, size = 22 }: { p: number; size?: number }) {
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
