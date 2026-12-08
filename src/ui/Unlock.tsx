/** Hộp mở khoá tính năng Pro: dùng gói Pro, hoặc trả linh thạch cho một lần dùng. */
import { signal } from '@preact/signals';
import { Modal, go } from './kit';
import { Icon } from './icons';
import { t } from '../i18n';
import { settings, isPro } from '../core/settings';
import { UNLOCK_COST, spendStones } from '../core/stones';

const state = signal<{ feature: string; resolve: (ok: boolean) => void } | null>(null);

/** true nếu được dùng tính năng (gói Pro, hoặc vừa trả linh thạch). */
export function unlockPro(feature: string): Promise<boolean> {
  if (isPro()) return Promise.resolve(true);
  return new Promise((resolve) => (state.value = { feature, resolve }));
}

export function UnlockHost() {
  const st = state.value;
  if (!st) return null;
  const bal = settings.value.stones;
  const enough = bal >= UNLOCK_COST;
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
        <p>{t('unlockSub', { n: UNLOCK_COST })}</p>
        <div class="unlock-bal">
          <Icon name="gem" size={16} /> {t('stonesBalance', { n: bal })}
        </div>
        <button class="btn btn-gold btn-block" onClick={() => (done(false), go({ name: 'premium' }))}>
          <Icon name="crown" size={18} /> {t('unlockPro')}
        </button>
        <button class="btn btn-primary btn-block" disabled={!enough} onClick={() => done(spendStones(UNLOCK_COST))}>
          <Icon name="gem" size={18} /> {enough ? t('unlockStones', { n: UNLOCK_COST }) : t('unlockLack', { n: UNLOCK_COST - bal })}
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
