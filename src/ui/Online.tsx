/**
 * Đọc online: trang đầu là lưới các nguồn (trang web người dùng thêm bằng link, giống tủ sách) + ô "Thêm nguồn".
 * Chọn một nguồn -> app lấy dữ liệu từ trang đó (src/core/web/sites.ts: tab xếp hạng, thể loại, tìm kiếm) và hiển thị
 * bằng giao diện của app, chữ tiếng Trung dịch bằng bộ QT. Chạm một truyện -> chi tiết -> "Thêm vào thư viện".
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { t } from '../i18n';
import { Icon } from './icons';
import { Cover, PageHeader, Sheet, back, confirmBox, go, route, toast, TextInput } from './kit';
import { HomeHeader, storyTitle } from './Library';
import { isNative, sleep } from '../core/platform';
import { siteFor, type SiteAdapter, type SiteDetail, type SiteItem, type SiteTab } from '../core/web/site';
import { addSource, loadSources, removeSource, SourceError, webSources, type WebSource } from '../core/web/sources';
import { viCached, viMany, zhQuery } from '../core/web/vi';
import { cancelPages, grouped } from '../core/web/webpage';
import { tx, zhFromForeign } from '../core/metaTr';

/** Chữ của trang nguồn: bản QT tiếng Việt, hoặc bản dịch sang ngôn ngữ đọc (Gemini) khi đọc ngôn ngữ khác. */
const dv = (zh: string) => tx(zh, viCached(zh));
import { findWebStory, importUrl } from '../core/library';

interface Feed {
  key: string; // `${nguồn}|tab:${i}` hoặc `${nguồn}|q:${từ khoá}`
  items: SiteItem[];
  next: string;
  loading: boolean;
  error: string;
}
type Run = (page: number) => Promise<{ items: SiteItem[]; next: string }>;

// giữ trạng thái khi rời trang (mở truyện rồi quay lại không phải tải lại)
const views = signal<Record<string, { tab: number; query: string; genres: boolean }>>({});
const tabsCache = new Map<string, { home: SiteTab[]; genre: SiteTab[] }>();
const feeds = signal<Record<string, Feed>>({});
const setFeed = (f: Feed) => (feeds.value = { ...feeds.value, [f.key]: f });

// từ khoá tiếng Việt -> chữ Hán (QT) trước khi tìm; giữ lại để hiện cho người dùng
const zhOf = signal<Record<string, string>>({});
async function searchZh(site: SiteAdapter, query: string, page: number) {
  // thử lần lượt các cách dịch ngược (tốt nhất trước) tới khi có kết quả
  // tiếng Anh / ngôn ngữ đọc khác: Gemini (và tên đã dịch) đổi sang chữ Hán; tiếng Việt: từ điển QT
  const foreign = await zhFromForeign(query);
  const list = foreign.length ? foreign : await zhQuery(query);
  let last = { items: [] as SiteItem[], next: '' };
  for (const zh of list) {
    zhOf.value = { ...zhOf.value, [query]: zh };
    last = await grouped('search', () => site.search(zh, page));
    if (last.items.length) break;
  }
  return last;
}

async function loadFeed(key: string, run: Run, more = false) {
  const cur = feeds.value[key];
  if (cur?.loading) return;
  const page = more ? Number(cur?.next) || 1 : 1;
  setFeed({ key, items: more ? cur?.items || [] : [], next: more ? cur?.next || '' : '', loading: true, error: '' });
  try {
    const r = await run(page);
    await viMany(r.items.flatMap((x) => [x.name, x.author || '', x.latest || ''])); // dịch trước khi hiện
    const prev = more ? feeds.value[key]?.items || [] : [];
    const seen = new Set(prev.map((x) => x.link));
    setFeed({ key, items: [...prev, ...r.items.filter((x) => x.link && !seen.has(x.link))], next: r.next, loading: false, error: '' });
  } catch (e) {
    // tìm từ khoá khác thì lượt tìm cũ bị bỏ: xoá hẳn, lần sau tìm lại từ đầu (không hiện lỗi)
    if ((e as Error).message === 'CANCELLED' && !more) {
      const { [key]: _, ...rest } = feeds.value;
      feeds.value = rest;
      return;
    }
    setFeed({ key, items: more ? feeds.value[key]?.items || [] : [], next: more ? cur?.next || '' : '', loading: false, error: (e as Error).message });
  }
}

export function OnlinePage() {
  const r = route();
  const id = r.name === 'online' ? r.source : undefined;
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void loadSources().finally(() => setLoaded(true));
  }, []);
  if (!loaded) return <div class="page"><Loading /></div>;
  const src = id ? webSources.value.find((s) => s.id === id) : undefined;
  const site = src ? siteFor(src.url) : undefined;
  if (src && site) return <SourcePage src={src} site={site} />;
  return <SourcesPage />;
}

// ---------------------------------------------------------------- danh sách nguồn

function SourcesPage() {
  const [adding, setAdding] = useState(false);
  const list = webSources.value;
  const [, setTick] = useState(0);
  useEffect(() => {
    void viMany(list.map((s) => s.name)).then(() => setTick((n) => n + 1));
  }, [list.length]);
  return (
    <div class="page">
      <div class="page-inner">
        <HomeHeader />
        {!isNative && <div class="small faint" style={{ margin: '-6px 0 12px' }}>{t('webOnlyNotice')}</div>}
        <div class="section-title">
          <span>{t('onlineSources')}</span>
          <span class="faint small">{list.length || ''}</span>
        </div>
        <div class="src-note">
          <Icon name="help" size={16} /> <span>{t('onlineSourceNote')}</span>
        </div>
        <div class="shelf">
          <button class="book add-tile" onClick={() => setAdding(true)}>
            <span class="add-cover">
              <span class="add-plus">
                <Icon name="plus" size={26} stroke={2.2} />
              </span>
              <b>{t('onlineAddSource')}</b>
              <small>{t('onlineAddSourceSub')}</small>
            </span>
          </button>
          {list.map((s) => (
            <button class="book" key={s.id} onClick={() => go({ name: 'online', source: s.id })}>
              <SourceIcon src={s} />
              <div class="name">{dv(s.name)}</div>
              <div class="sub ellipsis">{s.id}</div>
            </button>
          ))}
        </div>
        {list.length === 0 && <p class="small faint center" style={{ marginTop: '16px' }}>{t('onlineNoSources')}</p>}
        <div style={{ height: '24px' }} />
      </div>
      {adding && <AddSourceSheet onClose={() => setAdding(false)} />}
    </div>
  );
}

function SourceIcon({ src }: { src: WebSource }) {
  const [bad, setBad] = useState(!src.icon);
  return (
    <span class="src-cover">
      {bad ? <Icon name="globe" size={44} /> : <img src={src.icon} alt="" onError={() => setBad(true)} />}
      <small>{src.id}</small>
    </span>
  );
}

function AddSourceSheet({ onClose }: { onClose: () => void }) {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const add = async () => {
    if (busy || !link.trim()) return;
    setBusy(true);
    setErr('');
    try {
      const s = await addSource(link);
      toast(t('onlineSourceAdded', { name: s.id }));
      onClose();
      go({ name: 'online', source: s.id });
    } catch (e) {
      const m = (e as Error).message;
      setErr(e instanceof SourceError ? (m === 'UNSUPPORTED' ? t('onlineSourceUnsupported') : t('onlineSourceBadUrl')) : t('onlineError', { e: m }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet onClose={() => !busy && onClose()} title={t('onlineAddSource')}>
      <p class="small faint" style={{ marginTop: '0px' }}>{t('onlineSourceHint')}</p>
      <div class="src-note">
        <Icon name="help" size={16} /> <span>{t('onlineSourceNote')}</span>
        <button class="btn btn-sm btn-soft" onClick={() => setLink('https://sto9.com/')}>
          sto9.com
        </button>
      </div>
      <div class="row" style={{ gap: '8px' }}>
        <TextInput
          class="input grow"
          type="text"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellcheck={false}
          placeholder="sto9.com"
          value={link}
          autoFocus
          onInput={(e) => setLink((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => e.key === 'Enter' && void add()}
        />
        <button class="btn btn-primary" disabled={busy || !link.trim()} onClick={() => void add()}>
          {busy ? <div class="spinner" /> : t('onlineSourceAdd')}
        </button>
      </div>
      {err && <div class="small" style={{ color: 'var(--danger)', marginTop: '10px', wordBreak: 'break-word' }}>{err}</div>}
    </Sheet>
  );
}

// ---------------------------------------------------------------- một nguồn

function SourcePage({ src, site }: { src: WebSource; site: SiteAdapter }) {
  const st = views.value[src.id] || { tab: 0, query: '', genres: false };
  const [tabs, setTabs] = useState(() => tabsCache.get(src.id));
  const [tabsErr, setTabsErr] = useState('');
  const [retry, setRetry] = useState(0);
  const [q, setQ] = useState(st.query);
  const [open, setOpen] = useState<SiteItem | null>(null);
  const patch = (p: Partial<typeof st>) => (views.value = { ...views.value, [src.id]: { ...st, ...p } });

  // tab xếp hạng + thể loại của trang
  useEffect(() => {
    const hit = tabsCache.get(src.id);
    if (hit) return setTabs(hit);
    setTabs(undefined);
    setTabsErr('');
    let alive = true;
    void (async () => {
      try {
        const [home, genre] = await Promise.all([site.tabs(), site.genres().catch(() => [])]);
        await viMany([...home, ...genre].map((x) => x.title).concat(src.name));
        const v = { home, genre };
        tabsCache.set(src.id, v);
        if (alive) setTabs(v);
      } catch (e) {
        if (alive) setTabsErr((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [src.id, retry]);

  const allTabs = tabs ? [...tabs.home, ...tabs.genre] : [];
  const tab = allTabs[st.tab] || allTabs[0];
  const searching = !!st.query;
  const key = searching ? `${src.id}|q:${st.query}` : tab ? `${src.id}|tab:${st.tab}` : '';
  const feed = key ? feeds.value[key] : undefined;
  const run: Run = (page) => (searching ? searchZh(site, st.query, page) : site.list(tab!.input, page));

  useEffect(() => {
    if (key && !feeds.value[key]) void loadFeed(key, run);
  }, [key]);

  const submit = (raw = q) => {
    const v = raw.trim();
    patch({ query: v });
    if (v) void loadFeed(`${src.id}|q:${v}`, (page) => searchZh(site, v, page));
  };

  // tự tải thêm khi cuộn tới cuối
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = endRef.current;
    if (!el || !feed?.next || feed.loading) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && void loadFeed(key, run, true), { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [key, feed?.next, feed?.loading]);

  const remove = async () => {
    if (!(await confirmBox(t('onlineSourceRemoveAsk', { name: src.id }), { danger: true, okText: t('onlineSourceRemove') }))) return;
    await removeSource(src.id);
    toast(t('onlineSourceRemoved', { name: src.id }));
    back();
  };

  return (
    <div class="page">
      <div class="page-inner">
        <PageHeader
          title={dv(src.name)}
          kicker={src.id}
          showBack
          right={
            <button class="icon-btn" onClick={() => void remove()} aria-label={t('onlineSourceRemove')} title={t('onlineSourceRemove')}>
              <Icon name="trash" size={20} />
            </button>
          }
        />
        {!site.noSearch && (
        <label class="lib-search">
          <Icon name="search" size={18} />
          <TextInput
            placeholder={t('onlineSearch', { name: src.id })}
            value={q}
            enterKeyHint="search"
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              // bàn phím tiếng Việt (Gboard, Telex…) còn đang soạn chữ cuối lúc bấm Enter: đợi chữ được chốt rồi đọc thẳng ô nhập
              const el = e.currentTarget;
              setTimeout(() => {
                setQ(el.value);
                submit(el.value);
              }, 50);
            }}
          />
          {(q || searching) && (
            <button
              onClick={() => {
                setQ('');
                patch({ query: '' });
              }}
              aria-label="×"
            >
              <Icon name="close" size={16} />
            </button>
          )}
        </label>
        )}

        {!searching && (
          <>
            {tabsErr && <ErrorBox msg={tabsErr} onRetry={() => setRetry((n) => n + 1)} />}
            {!tabs && !tabsErr && <Loading />}
            {tabs && tabs.home.length > 0 && (
              <div class="seg online-tabs">
                {tabs.home.map((tb, i) => (
                  <button key={tb.input} class={st.tab === i ? 'on' : ''} onClick={() => patch({ tab: i })}>
                    {dv(tb.title)}
                  </button>
                ))}
              </div>
            )}
            {tabs && tabs.genre.length > 0 && (
              <div style={{ margin: '10px 0 4px' }}>
                <button class={`chip ${st.tab >= tabs.home.length ? 'accent' : ''}`} onClick={() => patch({ genres: !st.genres })}>
                  <Icon name="filter" size={15} /> {st.tab >= tabs.home.length && tab ? dv(tab.title) : t('onlineGenres')}
                  <Icon name={st.genres ? 'chevronUp' : 'chevronDown'} size={15} />
                </button>
                {st.genres && (
                  <div class="chips" style={{ marginTop: '10px' }}>
                    {tabs.genre.map((g, i) => {
                      const n = tabs.home.length + i;
                      return (
                        <button key={g.input} class={`chip-btn ${st.tab === n ? 'on' : ''}`} onClick={() => patch({ tab: n, genres: false })}>
                          {dv(g.title)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
        )}
        {searching && (
          <div class="section-title">
            <span>{t('onlineResults', { q: zhOf.value[st.query] && zhOf.value[st.query] !== st.query ? `${st.query} → ${zhOf.value[st.query]}` : st.query })}</span>
          </div>
        )}

        <div style={{ height: '14px' }} />
        {feed && feed.items.length > 0 && (
          <div class="shelf">
            {feed.items.map((it) => (
              <button class="book" key={it.link} onClick={() => setOpen(it)}>
                <Cover title={dv(it.name)} src={it.cover} seal="書" />
                <div class="name">{dv(it.name)}</div>
                {it.author && <div class="sub ellipsis">{dv(it.author)}</div>}
              </button>
            ))}
          </div>
        )}
        {feed && !feed.loading && !feed.error && feed.items.length === 0 && (
          <div class="empty">
            <div class="art">
              <Icon name="search" size={36} />
            </div>
            <h3>{t('onlineEmpty')}</h3>
          </div>
        )}
        {feed?.error && <ErrorBox msg={feed.error} onRetry={() => void loadFeed(key, run, feed.items.length > 0)} />}
        {feed?.loading && <Loading />}
        <div ref={endRef} style={{ height: '1px' }} />
        {feed?.next && !feed.loading && !feed.error && (
          <button class="btn btn-ghost btn-block" style={{ marginTop: '16px' }} onClick={() => void loadFeed(key, run, true)}>
            {t('onlineLoadMore')}
          </button>
        )}
        <div style={{ height: '24px' }} />
      </div>
      {open && <BookSheet site={site} item={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Loading() {
  return (
    <div class="row" style={{ justifyContent: 'center', padding: '24px' }}>
      <div class="spinner" />
    </div>
  );
}

function ErrorBox({ msg, onRetry }: { msg: string; onRetry: () => void }) {
  return (
    <div class="card" style={{ padding: '14px', margin: '12px 0' }}>
      <div class="small" style={{ color: 'var(--danger)', wordBreak: 'break-word' }}>
        {t('onlineError', { e: msg })}
      </div>
      <button class="btn btn-sm btn-ghost" style={{ marginTop: '10px' }} onClick={onRetry}>
        <Icon name="refresh" size={16} /> {t('onlineRetry')}
      </button>
    </div>
  );
}

interface ViDetail extends SiteDetail {
  viName: string;
  viIntro: string;
  info: InfoRow[];
}
type InfoRow = ['author' | 'onlineCategory' | 'onlineStatus', string, string];

function BookSheet({ site, item, onClose }: { site: SiteAdapter; item: SiteItem; onClose: () => void }) {
  const [d, setD] = useState<ViDetail | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);
  const inLib = findWebStory(d?.url || item.link);

  useEffect(() => {
    let alive = true;
    setErr('');
    void (async () => {
      try {
        // trang nguồn chậm / lỗi mạng thoáng qua: tự thử lại một lần trước khi báo lỗi
        const x = await grouped('detail', () => site.detail(item.link)).catch(async (e) => {
          if (!alive || /CANCELLED/.test(String((e as Error)?.message))) throw e;
          await sleep(800);
          if (!alive) throw e;
          return grouped('detail', () => site.detail(item.link));
        });
        const introLines = x.intro.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const [viName, author, category, status, ...intro] = await viMany([x.name, x.author, x.category, x.status, ...introLines]);
        // mỗi dòng: [nhãn, chữ gốc, bản QT] — dịch sang ngôn ngữ đọc lúc hiển thị (tx)
        const info: InfoRow[] = [
          ['author', x.author, author],
          ['onlineCategory', x.category, category],
          ['onlineStatus', x.status, status],
        ].filter((r) => r[2]) as InfoRow[];
        if (alive) setD({ ...x, viName, viIntro: intro.join('\n'), info });
      } catch (e) {
        if (alive) setErr((e as Error).message);
      }
    })();
    return () => {
      alive = false;
      cancelPages('detail'); // đóng bảng / mở truyện khác: bỏ trang của truyện này
    };
  }, [item.link, tries]);

  const add = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const s = inLib || (await importUrl(d?.url || item.link));
      if (!inLib) toast(t('imported', { name: storyTitle(s) }));
      onClose();
      go({ name: 'story', id: s.id });
    } catch (e) {
      toast(t('importFailed', { e: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  const name = tx(item.name, d?.viName || viCached(item.name));
  return (
    <Sheet onClose={() => !busy && onClose()} title={name}>
      <div class="row" style={{ alignItems: 'flex-start', gap: '14px' }}>
        <Cover title={name} src={d?.cover || item.cover} width={96} seal="書" />
        <div class="grow" style={{ minWidth: '0px' }}>
          <div class="small faint">{t('originalName')}: {d?.name || item.name}</div>
          {d && (
            <div class="tiny faint" style={{ whiteSpace: 'pre-line', marginTop: '6px' }}>
              {[
                ...d.info.map(([k, zh, vi]) => `${t(k)}: ${tx(zh, vi)}`),
                d.updated && `${t('onlineUpdated')}: ${d.updated}`,
                d.chapters > 0 && t('onlineChapters', { n: d.chapters }),
              ]
                .filter(Boolean)
                .join('\n')}
            </div>
          )}
          {!d && !err && <div class="spinner" style={{ marginTop: '8px' }} />}
        </div>
      </div>
      {err && (
        <div class="row" style={{ marginTop: '12px', gap: '8px', alignItems: 'center' }}>
          <div class="small grow" style={{ color: 'var(--danger)' }}>
            {t('onlineError', { e: err })}
          </div>
          <button class="btn btn-soft btn-sm" onClick={() => setTries((n) => n + 1)}>
            {t('retry')}
          </button>
        </div>
      )}
      {d?.viIntro && <div class="small online-intro">{tx(d.intro, d.viIntro)}</div>}
      <button class="btn btn-primary btn-block" style={{ marginTop: '16px' }} disabled={busy || (!d && !inLib)} onClick={() => void add()}>
        {busy ? <div class="spinner" /> : <Icon name={inLib ? 'library' : 'plus'} size={18} />} {inLib ? t('onlineInLibrary') : t('onlineAddLib')}
      </button>
    </Sheet>
  );
}
