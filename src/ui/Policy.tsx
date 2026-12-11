/** Trang Chính sách quyền riêng tư: nội dung tải từ web về, hiện bằng giao diện app (bản mã hoá trên máy khi không có mạng). */
import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon } from './icons';
import { back, stack } from './kit';
import { settings } from '../core/settings';
import { cachedPolicy, fetchPolicy, policyUrl, type Policy } from '../core/policy';

export function PolicyPage() {
  const [p, setP] = useState<Policy | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');

  const load = async () => {
    setState('loading');
    const old = await cachedPolicy();
    if (old) {
      setP(old);
      setState('ok');
    }
    try {
      setP(await fetchPolicy()); // luôn lấy bản mới nhất; lỗi mạng thì giữ bản đã lưu
      setState('ok');
    } catch {
      if (!old) setState('error');
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const html = p ? (settings.value.uiLang === 'vi' ? p.vi || p.en : p.en || p.vi) : '';
  // link trong chính sách (email, trang khác): mở bằng ứng dụng ngoài
  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href');
    if (href) window.open(href, '_system');
  };

  return (
    <div class="page">
      <div class="page-inner narrow">
        <div class="topbar">
          {stack.value.length > 1 && (
            <button class="icon-btn" onClick={back} aria-label={t('back')}>
              <Icon name="back" />
            </button>
          )}
          <h1>{t('privacyPolicy')}</h1>
        </div>
        {state === 'loading' && !p && (
          <div class="center" style={{ padding: '40px' }}>
            <div class="spinner" />
          </div>
        )}
        {state === 'error' && (
          <div class="card empty">
            <p>{t('policyError')}</p>
            <div class="row" style={{ gap: '8px', justifyContent: 'center', marginTop: '12px' }}>
              <button class="btn btn-primary" onClick={() => void load()}>
                <Icon name="refresh" size={17} /> {t('retry')}
              </button>
              <button class="btn btn-ghost" onClick={() => window.open(policyUrl(), '_system')}>
                {t('policyOpenWeb')}
              </button>
            </div>
          </div>
        )}
        {html && (
          <>
            <article class="card policy" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
            <div class="tiny faint" style={{ textAlign: 'center', margin: '12px 0 24px' }}>
              {t('policyUpdated', { d: new Date(p!.at).toLocaleDateString(settings.value.uiLang === 'vi' ? 'vi-VN' : 'en-US') })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
