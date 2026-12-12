/** Màn chọn chế độ đọc: hiện đầu tiên mỗi lần mở app và khi bấm icon nhà. Tiểu thuyết = app hiện tại; hai chế độ kia đang phát triển. */
import { TierBadge } from './TierBadge';
import { t } from '../i18n';
import { Icon, Logo, type IconName } from './icons';
import { goTab, toast } from './kit';
import { greeting } from './Library';

const MODES: { id: string; icon: IconName; title: string; sub: string; soon?: boolean }[] = [
  { id: 'novel', icon: 'book', title: 'hubNovel', sub: 'hubNovelSub' },
  { id: 'manga', icon: 'manga', title: 'hubManga', sub: 'hubMangaSub', soon: true },
  { id: 'docs', icon: 'file', title: 'hubDocs', sub: 'hubDocsSub', soon: true },
];

export function HubPage() {
  const open = (m: (typeof MODES)[number]) => (m.soon ? toast(t('hubSoonToast')) : goTab({ name: 'library' }));
  return (
    <div class="page bg-lib">
      <div class="page-inner hub">
        <header class="hub-head">
          <Logo size={56} />
          <small>{greeting()}</small>
          <h1>{t('hubTitle')}</h1>
          <TierBadge />
        </header>
        <div class="hub-list">
          {MODES.map((m) => (
            <button key={m.id} class={`hub-card ${m.soon ? 'soon' : ''}`} onClick={() => open(m)} data-mode={m.id}>
              <span class="hub-ic">
                <Icon name={m.icon} size={30} stroke={1.9} />
              </span>
              <span class="grow">
                <b>{t(m.title as any)}</b>
                <small>{t(m.sub as any)}</small>
              </span>
              {m.soon ? <span class="hub-soon">{t('hubSoon')}</span> : <Icon name="chevronRight" size={20} />}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
