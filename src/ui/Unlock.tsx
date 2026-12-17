/** Hộp mở khoá tính năng Pro: dùng gói Pro, hoặc trả kim cương cho một lần dùng. */
import { signal } from '@preact/signals';
import { Modal, go, toast } from './kit';
import { Icon } from './icons';
import { t } from '../i18n';
import { settings, isPro, isPremium, isUltimate, patchSettings, type Theme } from '../core/settings';
import { UNLOCK_COST, spendStones } from '../core/stones';
import { ADS_TEST } from '../core/env';

interface UnlockOpts {
  plan: 'plus' | 'pro';
  sub: string;
  cost: number;
  stoneLabel?: string; // chữ trên nút trả kim cương (mặc định theo gói)
}
const state = signal<({ feature: string; resolve: (ok: boolean) => void } & UnlockOpts) | null>(null);

/** true nếu được dùng tính năng (đủ gói, hoặc vừa trả kim cương). */
export function unlockFeature(feature: string, o: UnlockOpts): Promise<boolean> {
  if (o.plan === 'pro' ? isPro() : isPremium()) return Promise.resolve(true);
  return new Promise((resolve) => (state.value = { feature, ...o, resolve }));
}

/** Số lượt xuất mỗi tháng theo gói; EPUB và danh sách tên đếm riêng, mỗi loại một bộ đếm. */
export const EXPORT_LIMIT = { free: 3, plus: 5, pro: 30 } as const;
export type ExportKind = 'epub' | 'dict';
const month = () => new Date().toISOString().slice(0, 7);
const COUNTER = { epub: ['exportMonth', 'exportCount'], dict: ['dictMonth', 'dictCount'] } as const;
export function exportsLeft(kind: ExportKind): { used: number; max: number } {
  const s = settings.value;
  const [mk, ck] = COUNTER[kind];
  // bản APK thử: xuất không giới hạn
  const max = ADS_TEST || isUltimate() ? Infinity : EXPORT_LIMIT[isPro() ? 'pro' : isPremium() ? 'plus' : 'free'];
  return { used: s[mk] === month() ? s[ck] : 0, max };
}

/** Lượt xuất còn lại dạng "còn/tối đa" (không giới hạn: ∞). */
export function leftLabel(kind: ExportKind): string {
  const { used, max } = exportsLeft(kind);
  return Number.isFinite(max) ? `${max - used}/${max}` : '∞';
}

/**
 * Xuất EPUB / danh sách tên (mỗi loại lượt riêng): Plus 5 lần, Pro 30 lần mỗi tháng (miễn phí); gói miễn phí 3 lần
 * mỗi tháng, mỗi lần trả UNLOCK_COST kim cương. Hết lượt trong tháng -> báo và không xuất.
 */
export async function unlockExport(feature: string, kind: ExportKind): Promise<boolean> {
  const { used, max } = exportsLeft(kind);
  if (used >= max) {
    toast(t('exportLimit', { n: max }), 3500);
    if (!isPro()) go({ name: 'premium' });
    return false;
  }
  const ok = isPremium() || (await unlockFeature(feature, { plan: 'plus', sub: t('exportSub', { n: UNLOCK_COST, left: max - used, max }), cost: UNLOCK_COST, stoneLabel: t('unlockStones', { n: UNLOCK_COST }) }));
  const [mk, ck] = COUNTER[kind];
  if (ok) patchSettings({ [mk]: month(), [ck]: used + 1 });
  return ok;
}

/** Đổi giao diện sáng/tối: giao diện tối chỉ dành cho gói Plus/Pro. */
export function setTheme(v: Theme) {
  if (v === 'dark' && !isPremium()) {
    toast(t('darkPlusOnly'));
    go({ name: 'premium' });
    return;
  }
  patchSettings({ theme: v });
}

/** Lựa chọn giao diện (dùng chung cho Cài đặt và màn hình đọc). */
export const themeLabel = (v: Theme) =>
  v === 'dark' && !isPremium() ? (
    <>
      <Icon name="lock" size={14} /> {t('themeDark')}
    </>
  ) : v === 'dark' ? (
    <>
      <Icon name="moon" size={16} /> {t('themeDark')}
    </>
  ) : (
    <>
      <Icon name="sun" size={16} /> {t('themeLight')}
    </>
  );

export function UnlockHost() {
  const st = state.value;
  if (!st) return null;
  const bal = settings.value.stones;
  const cost = st.cost;
  const enough = bal >= cost;
  const done = (ok: boolean) => {
    state.value = null;
    st.resolve(ok);
  };
  return (
    <Modal onClose={() => done(false)}>
      <div class="unlock">
        <div class="unlock-ic">
          <Icon name="lock" size={26} />
        </div>
        <h3>{st.feature}</h3>
        <p>{st.sub}</p>
        <div class="unlock-bal">
          <Icon name="gem" size={16} /> {t('stonesBalance', { n: bal })}
        </div>
        <button class="btn btn-gold btn-block" onClick={() => (done(false), go({ name: 'premium' }))}>
          <Icon name="crown" size={18} /> {st.plan === 'pro' ? t('unlockPro') : t('unlockPlus')}
        </button>
        <button class="btn btn-primary btn-block" disabled={!enough} onClick={() => done(spendStones(cost))}>
          <Icon name="gem" size={18} /> {enough ? st.stoneLabel || (st.plan === 'pro' ? t('unlockStones', { n: cost }) : t('unlockStonesStory', { n: cost })) : t('unlockLack', { n: cost - bal })}
        </button>
        {!enough && (
          <button class="btn btn-ghost btn-block" onClick={() => (done(false), go({ name: 'stones' }))}>
            {t('unlockEarn')}
          </button>
        )}
      </div>
    </Modal>
  );
}
