/** Hộp mở khoá tính năng Pro: dùng gói Pro, hoặc trả linh thạch cho một lần dùng. */
import { signal } from '@preact/signals';
import { Modal, go, toast } from './kit';
import { Icon } from './icons';
import { t } from '../i18n';
import { settings, isPro, isPremium, patchSettings, type Theme } from '../core/settings';
import { UNLOCK_COST, spendStones } from '../core/stones';

interface UnlockOpts {
  plan: 'plus' | 'pro';
  sub: string;
  cost: number;
  stoneLabel?: string; // chữ trên nút trả linh thạch (mặc định theo gói)
}
const state = signal<({ feature: string; resolve: (ok: boolean) => void } & UnlockOpts) | null>(null);

/** true nếu được dùng tính năng (đủ gói, hoặc vừa trả linh thạch). */
export function unlockFeature(feature: string, o: UnlockOpts): Promise<boolean> {
  if (o.plan === 'pro' ? isPro() : isPremium()) return Promise.resolve(true);
  return new Promise((resolve) => (state.value = { feature, ...o, resolve }));
}

/** Tính năng Pro: gói Pro, hoặc 500 linh thạch cho 1 lần dùng. */
export function unlockPro(feature: string): Promise<boolean> {
  return unlockFeature(feature, { plan: 'pro', sub: t('unlockSub', { n: UNLOCK_COST }), cost: UNLOCK_COST });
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
