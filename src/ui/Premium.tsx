import { useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon } from './icons';
import { back, toast, stack } from './kit';
import { settings } from '../core/settings';
import { products, billingAvailable, buy, restore, manage } from '../core/billing';
import { watchRewarded, rewardsLeftToday } from '../core/ads';
import { isNative } from '../core/platform';

export function PremiumPage() {
  const s = settings.value;
  const [busy, setBusy] = useState('');
  const p = products.value;
  const canBuy = isNative && billingAvailable.value;

  const onBuy = async (w: 'plus' | 'pro') => {
    if (!canBuy) return toast(t('billingUnavailable'));
    setBusy(w);
    const r = await buy(w);
    setBusy('');
    if (r === 'ok') toast(t('purchaseOk'));
    else if (r === 'error') toast(t('purchaseFail'));
  };
  const onWatch = async () => {
    setBusy('ad');
    const r = await watchRewarded();
    setBusy('');
    toast(r === 'ok' ? t('watchOk') : r === 'limit' ? t('watchLimit') : r === 'cancelled' ? t('watchCancelled') : t('watchUnavailable'));
  };
  const left = rewardsLeftToday();

  return (
    <div class="page">
      <div class="page-inner narrow">
        <div class="topbar">
          {stack.value.length > 1 && (
            <button class="icon-btn" onClick={back} aria-label={t('back')}>
              <Icon name="back" />
            </button>
          )}
          <h1>{t('navPremium')}</h1>
        </div>

        <div class="center" style={{ margin: '10px 0 22px' }}>
          <div class="intro-art" style={{ width: 92, height: 92, borderRadius: 28 }}>
            <Icon name="crown" size={44} />
          </div>
          <div class="hero-title">
            <span class="grad-text">{t('premiumTitle')}</span>
          </div>
          <p class="muted">{t('premiumSub')}</p>
        </div>

        <div class="plans">
          <div class="plan">
            <div class="row">
              <b class="grow" style={{ fontSize: 17 }}>
                {t('planPlus')}
              </b>
              {s.tier === 'plus' && <span class="badge ok">{t('current')}</span>}
            </div>
            <div class="price">
              {p.plus?.priceString || '$1'}
              <small>{t('perMonth')}</small>
            </div>
            <ul>
              <li>
                <Icon name="check" size={18} /> {t('plusF1')}
              </li>
              <li>
                <Icon name="check" size={18} /> {t('plusF2')}
              </li>
            </ul>
            <button class="btn btn-ghost" disabled={s.tier === 'plus' || !!busy} onClick={() => onBuy('plus')}>
              {busy === 'plus' ? <div class="spinner" /> : s.tier === 'plus' ? t('current') : t('subscribe')}
            </button>
          </div>
          <div class="plan pro">
            <span class="ribbon">PRO</span>
            <div class="row">
              <b class="grow" style={{ fontSize: 17 }}>
                {t('planPro')}
              </b>
              {s.tier === 'pro' && <span class="badge ok">{t('current')}</span>}
            </div>
            <div class="price">
              {p.pro?.priceString || '$5'}
              <small>{t('perMonth')}</small>
            </div>
            <ul>
              <li>
                <Icon name="check" size={18} /> {t('proF1')}
              </li>
              <li>
                <Icon name="check" size={18} /> {t('proF2')}
              </li>
              <li>
                <Icon name="check" size={18} /> {t('proF3')}
              </li>
            </ul>
            <button class="btn btn-primary" disabled={s.tier === 'pro' || !!busy} onClick={() => onBuy('pro')}>
              {busy === 'pro' ? <div class="spinner" /> : s.tier === 'pro' ? t('current') : t('subscribe')}
            </button>
          </div>
        </div>
        <p class="tiny faint center" style={{ marginTop: 12 }}>
          {canBuy ? t('subNote') : t('billingUnavailable')}
        </p>
        <div class="row" style={{ justifyContent: 'center', gap: 8 }}>
          <button class="btn btn-sm btn-ghost" onClick={async () => (await restore(), toast(t('done')))}>
            {t('restore')}
          </button>
          {s.tier !== 'free' && (
            <button class="btn btn-sm btn-ghost" onClick={() => void manage()}>
              {t('manageSub')}
            </button>
          )}
        </div>

        <div class="section-title">{t('stonesTitle')}</div>
        <div class="stone-card">
          <Icon name="gem" size={44} />
          <div class="grow">
            <div class="big">{s.stones}</div>
            <div class="small" style={{ fontWeight: 650 }}>
              {t('stonesBalance', { n: s.stones })}
            </div>
          </div>
        </div>
        <p class="small muted">{t('stonesSub')}</p>
        <button class="btn btn-primary btn-block" disabled={!!busy || left <= 0} onClick={onWatch}>
          {busy === 'ad' ? <div class="spinner" /> : <Icon name="ad" size={20} />} {t('watchAd')}
        </button>
        <p class="tiny faint center">{left > 0 ? t('watchLeft', { n: left }) : t('watchLimit')}</p>
      </div>
    </div>
  );
}
