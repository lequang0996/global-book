import { useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon, type IconName } from './icons';
import { toast, PageHeader } from './kit';
import { settings, type Tier } from '../core/settings';
import { products, billingAvailable, buy, setTestTier } from '../core/billing';
import { ADS_TEST } from '../core/env';
import { watchRewarded, rewardsLeftToday, MAX_REWARDS_PER_DAY, REWARD_STONES } from '../core/ads';
import { checkIn, checkedInToday, streak, CHECKIN_CYCLE } from '../core/stones';
import { rewardsAllowed } from '../core/guard';
import { isNative } from '../core/platform';
import { aiVoicesShown } from './AiVoices';

function Perk({ icon, text }: { icon: IconName; text: string }) {
  return (
    <li>
      <span class="perk-ic">
        <Icon name={icon} size={15} stroke={2.2} />
      </span>
      {text}
    </li>
  );
}

export function PremiumPage() {
  const s = settings.value;
  const [busy, setBusy] = useState('');
  const p = products.value;
  const canBuy = isNative && billingAvailable.value;

  const onBuy = async (w: 'plus' | 'pro' | 'ultimate') => {
    if (!canBuy) return toast(t('billingUnavailable'));
    setBusy(w);
    const r = await buy(w);
    setBusy('');
    if (r === 'ok') toast(t('purchaseOk'));
    else if (r === 'error') toast(t('purchaseFail'));
  };

  return (
    <div class="page bg-prem">
      <div class="page-inner narrow">
        <PageHeader title={t('navPremium')} />

        <div class="prem-hero">
          <div class="prem-crown">
            <Icon name="crown" size={32} />
          </div>
          <h2>{t('premiumTitle')}</h2>
          <p>{t('premiumSub')}</p>
        </div>

        <div class="plans">
          <div class={`plan plus ${s.tier === 'plus' ? 'cur' : ''}`}>
            <div class="plan-top">
              <span class="plan-name">{t('planPlus')}</span>
              {s.tier === 'plus' && <span class="badge ok">{t('current')}</span>}
            </div>
            <div class="price">
              {p.plus?.priceString || '$1'}
              <small>{t('perMonth')}</small>
            </div>
            <ul class="perks">
              <Perk icon="shield" text={t('plusF1')} />
              <Perk icon="moon" text={t('plusF5')} />
              <Perk icon="download" text={t('plusF7')} />
              <Perk icon="book" text={t('plusF4')} />
              <Perk icon="cloud" text={t('plusF6')} />
              <Perk icon="star" text={t('plusF2')} />
            </ul>
            <button class="btn btn-soft btn-block" disabled={s.tier === 'plus' || !!busy} onClick={() => onBuy('plus')}>
              {busy === 'plus' ? <div class="spinner" /> : s.tier === 'plus' ? t('current') : t('subscribe')}
            </button>
          </div>

          <div class={`plan pro ${s.tier === 'pro' ? 'cur' : ''}`}>
            <span class="ribbon">{t('planBest')}</span>
            <div class="plan-top">
              <span class="plan-name">
                <Icon name="crown" size={18} /> {t('planPro')}
              </span>
              {s.tier === 'pro' && <span class="badge gold">{t('current')}</span>}
            </div>
            <div class="price">
              {p.pro?.priceString || '$5'}
              <small>{t('perMonth')}</small>
            </div>
            <ul class="perks">
              <Perk icon="check" text={t('proF1')} />
              <Perk icon="download" text={t('proF4')} />
              <Perk icon="refresh" text={t('proF5')} />
              {aiVoicesShown() && <Perk icon="headphones" text={t('proF6')} />}
              <Perk icon="book" text={t('proF2')} />
            </ul>
            <button class="btn btn-gold btn-block" disabled={s.tier === 'pro' || s.tier === 'ultimate' || !!busy} onClick={() => onBuy('pro')}>
              {busy === 'pro' ? <div class="spinner" /> : s.tier === 'pro' ? t('current') : t('subscribe')}
            </button>
          </div>

          <div class={`plan ultimate ${s.tier === 'ultimate' ? 'cur' : ''}`} data-plan="ultimate">
            <Bolts />
            <span class="ribbon">{t('planSaver')}</span>
            <div class="plan-top">
              <span class="plan-name">
                <Icon name="bolt" size={18} /> {t('planUltimate')}
              </span>
              {s.tier === 'ultimate' && <span class="badge gold">{t('current')}</span>}
            </div>
            <div class="price">
              {p.ultimate?.priceString || '$100'}
              <small>{t('oneTime')}</small>
            </div>
            <ul class="perks">
              <Perk icon="shield" text={t('ultF1')} />
              <Perk icon="check" text={t('ultF2')} />
              <Perk icon="download" text={t('ultF3')} />
              <Perk icon="share" text={t('ultF4')} />
              <Perk icon="star" text={t('ultF5')} />
            </ul>
            <button class="btn btn-ult btn-block" disabled={s.tier === 'ultimate' || !!busy} onClick={() => onBuy('ultimate')}>
              {busy === 'ultimate' ? <div class="spinner" /> : s.tier === 'ultimate' ? t('current') : t('buyOnce')}
            </button>
          </div>
        </div>
        {ADS_TEST && <TestTierSwitch />}
      </div>
    </div>
  );
}

/** Tia sét uốn lượn chạy quanh thẻ Ultimate (SVG, nét đứt chạy theo đường viền). */
function Bolts() {
  return (
    <svg class="ult-bolts" viewBox="0 0 300 420" preserveAspectRatio="none" aria-hidden="true">
      <path class="b1" d="M8 40 L30 24 L22 62 L48 44 L40 90 L18 110 L30 150 L10 190 L26 230 L8 270 L24 320 L10 370 L36 412" />
      <path class="b2" d="M292 20 L270 52 L286 80 L262 120 L282 160 L264 196 L290 238 L268 280 L286 330 L262 372 L280 412" />
      <path class="b3" d="M20 10 L70 26 L110 8 L160 28 L200 6 L250 24 L292 8" />
      <path class="b4" d="M8 410 L60 392 L104 414 L150 394 L196 416 L240 396 L292 412" />
      <path class="spark" d="M150 140 L132 196 L156 196 L140 252" />
    </svg>
  );
}

/** Chỉ bản APK thử: đổi gói tuỳ ý để thử từng quyền lợi (không qua Google Play). */
function TestTierSwitch() {
  const cur = settings.value.tier;
  const tiers: [Tier, string][] = [
    ['free', t('planFree')],
    ['plus', t('planPlus')],
    ['pro', t('planPro')],
    ['ultimate', t('planUltimate')],
  ];
  return (
    <div class="card test-tier" style={{ marginTop: '16px' }}>
      <b class="small">{t('testTierTitle')}</b>
      <div class="chips" style={{ marginTop: '8px' }}>
        {tiers.map(([k, label]) => (
          <button key={k} class={`chip-btn ${cur === k ? 'on' : ''}`} data-test-tier={k} onClick={() => void setTestTier(k).then(() => toast(t('testTierSet', { p: label })))}>
            {label}
          </button>
        ))}
      </div>
      <div class="tiny faint" style={{ marginTop: '6px' }}>{t('testTierNote')}</div>
    </div>
  );
}

/** Kim cương: số dư, điểm danh hằng ngày (chu kỳ 30 ngày có thưởng), xem quảng cáo +5. */
export function StonesPage() {
  const s = settings.value;
  const [busy, setBusy] = useState(false);
  const left = rewardsLeftToday();
  const done = checkedInToday();
  const st = streak();
  const onCheckIn = () => {
    const r = checkIn();
    if (r === 'blocked') return toast(t('rewardsBlocked'), 5000);
    if (!r) return;
    toast(r.bonus ? t('checkinBonus', { n: r.gained + r.bonus, b: r.bonus }) : t('checkinOk', { n: r.gained }), r.bonus ? 4500 : 2600);
  };
  const onWatch = async () => {
    setBusy(true);
    const r = await watchRewarded();
    setBusy(false);
    toast(r === 'blocked' ? t('rewardsBlocked') : r === 'ok' ? t('watchOk', { n: REWARD_STONES }) : r === 'limit' ? t('watchLimit') : r === 'cancelled' ? t('watchCancelled') : t('watchUnavailable'));
  };
  return (
    <div class="page bg-stones">
      <div class="page-inner narrow">
        <PageHeader title={t('stonesTitle')} />

        <div class="stone-hero">
          <div class="stone-gem">
            <Icon name="gem" size={38} />
          </div>
          <div class="grow">
            <div class="stone-n">{s.stones.toLocaleString()}</div>
            <div class="stone-l">{t('stonesBalance', { n: s.stones })}</div>
          </div>
        </div>

        {!rewardsAllowed() && <div class="card small muted">{t('rewardsBlocked')}</div>}

        <div class="card stone-task">
          <div class="task-head">
            <span class="task-ic gold">
              <Icon name="check" size={20} stroke={2.4} />
            </span>
            <div class="grow">
              <b>{t('checkinTitle')}</b>
              <div class="small muted">{t('checkinSub', { c: CHECKIN_CYCLE })}</div>
            </div>
            <span class="badge gold">+1</span>
          </div>
          <div class="checkin-grid" aria-label={t('checkinStreak', { n: st, c: CHECKIN_CYCLE })}>
            {Array.from({ length: CHECKIN_CYCLE }, (_, i) => (
              <i key={i} class={`${i < st ? 'on' : ''} ${i === CHECKIN_CYCLE - 1 ? 'gift' : ''}`}>
                {i === CHECKIN_CYCLE - 1 ? <Icon name="gem" size={11} /> : null}
              </i>
            ))}
          </div>
          <div class="row small" style={{ justifyContent: 'space-between' }}>
            <span class="muted">{t('checkinStreak', { n: st, c: CHECKIN_CYCLE })}</span>
            <span class="faint">{t('checkinGift')}</span>
          </div>
          <button class="btn btn-primary btn-block" disabled={done} onClick={onCheckIn}>
            {done ? t('checkinDone') : t('checkinNow')}
          </button>
        </div>

        <div class="card stone-task">
          <div class="task-head">
            <span class="task-ic">
              <Icon name="ad" size={20} />
            </span>
            <div class="grow">
              <b>{t('watchTitle')}</b>
              <div class="small muted">{t('watchLeft', { n: left, m: MAX_REWARDS_PER_DAY })}</div>
            </div>
            <span class="badge gold">+{REWARD_STONES}</span>
          </div>
          <button class="btn btn-soft btn-block" disabled={busy || left <= 0} onClick={onWatch}>
            {busy ? <div class="spinner" /> : <Icon name="play" size={16} />} {t('watchAd', { n: REWARD_STONES })}
          </button>
        </div>
      </div>
    </div>
  );
}
