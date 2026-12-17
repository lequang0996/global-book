import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon, Flag, Logo } from './icons';
import { go, route, Item, Seg, Switch, toast, PageHeader, Select, Sheet, confirmBox, pickFile } from './kit';
import { settings, patchSettings, isPremium, readingLang, canChooseReadLang } from '../core/settings';
import { READ_LANGS, langInfo } from '../core/langs';
import { setTheme, themeLabel } from './Unlock';
import { createBackup, restoreBackup, translationsByStory, deleteTranslations, type SavedTr } from '../core/backup';
import { stories, refreshStories } from '../core/library';
import { listChapters, textHeads, type Chapter } from '../core/db';
import { storyTitle } from './Library';
import { appConfig, loadCachedConfig } from '../core/config';
import { voices, preview } from '../core/tts';
import { openBattery } from './bgHint';
import { showPrivacyOptions, privacyOptionsRequired } from '../core/ads';
import { APP_VERSION, PLAY_LISTING_URL, DEVELOPER_URL, GEMINI_KEY_URL } from '../core/env';
import { resStatus, dictReady, lacReady, mtReady, cfgSynced, syncResources, resPercent, fmtMB } from '../core/resources';
import { isNative } from '../core/platform';
import { AiVoices } from './AiVoices';

/** Hiện API key dạng che: 3 ký tự đầu … 3 ký tự cuối. */
const maskKey = (k: string) => (k.length > 8 ? `${k.slice(0, 3)}…${k.slice(-3)}` : '•••');

export function SettingsPage() {
  const s = settings.value;
  const [keysText, setKeysText] = useState('');
  const addKeys = () => {
    const add = keysText.split(/[\s,;]+/).map((k) => k.trim()).filter(Boolean);
    if (!add.length) return;
    patchSettings({ geminiKeys: [...new Set([...s.geminiKeys, ...add])] });
    setKeysText('');
    toast(t('geminiKeyAdded', { n: add.length }));
  };
  const [vlist, setVlist] = useState<{ name: string; lang: string; i: number }[]>([]);
  const ttsLang = readingLang();
  // mở từ tab Biên tập khi chưa có API key: cuộn tới ô nhập key
  const r = route();
  useEffect(() => {
    if (r.name !== 'settings' || r.focus !== 'gemini') return;
    // chờ trang chuyển cảnh xong rồi mới cuộn
    const h = setTimeout(() => {
      const el = document.getElementById('set-gemini');
      el?.scrollIntoView({ block: 'center' });
      (el?.parentElement?.querySelector('input,textarea') as HTMLElement | null)?.focus({ preventScroll: true });
    }, 400);
    return () => clearTimeout(h);
  }, [r]);
  useEffect(() => {
    void voices().then((vs) => setVlist(vs.map((v, i) => ({ name: v.name, lang: v.lang, i })).filter((v) => v.lang.toLowerCase().startsWith(ttsLang))));
  }, [ttsLang]);

  const [trOpen, setTrOpen] = useState(false);
  const [bkBusy, setBkBusy] = useState('');
  // sao lưu / khôi phục bằng file: chỉ gói Plus/Pro (bản tự sao lưu để cài lại app vẫn chạy cho mọi gói)
  const bkLocked = () => {
    if (isPremium()) return false;
    toast(t('backupPremium'));
    go({ name: 'premium' });
    return true;
  };
  const onBackup = async () => {
    if (bkLocked()) return;
    setBkBusy('backup');
    try {
      const r = await createBackup(t('backupCreate'));
      toast(t('backupDone', { n: r.stories, c: r.chapters }));
    } catch (e) {
      if (!/cancel/i.test(String((e as Error).message))) toast((e as Error).message);
    } finally {
      setBkBusy('');
    }
  };
  const onRestore = async () => {
    if (bkLocked()) return;
    const [f] = await pickFile('.gbk,application/octet-stream,application/gzip,application/json');
    if (!f) return;
    if (!(await confirmBox(t('restoreConfirm')))) return;
    setBkBusy('restore');
    try {
      const r = await restoreBackup(await f.arrayBuffer());
      await refreshStories();
      await loadCachedConfig(); // xoá rác riêng vừa khôi phục
      toast(t('restoreDone', { n: r.stories, c: r.chapters }));
    } catch (e) {
      toast((e as Error).message === 'BAD_BACKUP' ? t('restoreBad') : (e as Error).message);
    } finally {
      setBkBusy('');
    }
  };
  const tierName = s.tier === 'ultimate' ? t('planUltimate') : s.tier === 'pro' ? t('planPro') : s.tier === 'plus' ? t('planPlus') : t('planFree');

  return (
    <div class="page">
      <div class="page-inner narrow">
        <PageHeader title={t('settingsTitle')} kicker="Global Book" />

        <button class={`acct ${s.tier}`} onClick={() => go({ name: 'premium' })}>
          <span class="acct-ic">
            <Icon name="crown" size={24} />
          </span>
          <span class="grow">
            <small>{t('acctPlan')}</small>
            <b>{tierName}</b>
          </span>
          <span class="acct-stones" onClick={(e) => (e.stopPropagation(), go({ name: 'stones' }))}>
            <Icon name="gem" size={16} /> {s.stones}
          </span>
          <Icon name="chevronRight" size={18} />
        </button>

        <div class="set-label">{t('secAppearance')}</div>
        <div class="card set-card">
          <div class="field">
            <label>{t('language')}</label>
            <Seg
              value={s.uiLang || 'vi'}
              onChange={(v) => patchSettings({ uiLang: v })}
              options={[
                { v: 'vi', label: <><Flag code="vi" size={18} /> {t('langVi')}</> },
                { v: 'en', label: <><Flag code="en" size={18} /> {t('langEn')}</> },
              ]}
            />
          </div>
          <div class="field">
            <label>{t('theme')}</label>
            <Seg
              value={s.theme === 'dark' && isPremium() ? 'dark' : 'light'}
              onChange={setTheme}
              options={[
                { v: 'light', label: themeLabel('light') },
                { v: 'dark', label: themeLabel('dark') },
              ]}
            />
          </div>
        </div>

        <div class="set-label">{t('secReading')}</div>
        <div class="card set-card">
          {canChooseReadLang() && (
          <div class="field">
            <label>{t('readLang')}</label>
            <Select
              title={t('readLang')}
              value={readingLang()}
              onChange={(v) => patchSettings({ readLang: v })}
              options={READ_LANGS.map((l) => ({ v: l.code, label: l.native, sub: l.code === 'vi' ? t('readLangViSub') : t('readLangTrSub') }))}
            />
            <span class="tiny faint">{t('readLangHint')}</span>
          </div>
          )}
          <div class="field">
            <label>
              {t('fontSize')} · {s.fontSize}px
            </label>
            <input type="range" min={14} max={30} value={s.fontSize} onInput={(e) => patchSettings({ fontSize: +(e.target as HTMLInputElement).value })} />
          </div>
          <div class="row">
            <span class="grow">{t('paper')}</span>
            <Switch on={s.paper} onChange={(v) => patchSettings({ paper: v })} />
          </div>
          <div class="row">
            <span class="grow">
              {t('qtReorder')}
              <small class="faint" style={{ display: 'block' }}>{t('qtReorderSub')}</small>
            </span>
            <Switch on={s.qtReorder !== false} onChange={(v) => patchSettings({ qtReorder: v })} />
          </div>
        </div>

        {/* giao diện tiếng Việt: biên tập bằng HachimiMT trên máy, không cần Gemini (chỉ hiện ô key khi đã có key / được chuyển tới đây) */}
        {(canChooseReadLang() || s.geminiKeys.length > 0 || (r.name === 'settings' && r.focus === 'gemini')) && (
        <>
        <div class="set-label">{t('secEditing')}</div>
        <div class="card set-card">
          <div class="field">
            <label id="set-gemini">{t('geminiKey')}</label>
            {s.geminiKeys.length > 0 && (
              <div class="key-list">
                {s.geminiKeys.map((k, i) => (
                  <div class="key-row" key={k}>
                    <Icon name="lock" size={15} />
                    <code>{maskKey(k)}</code>
                    <button
                      class="key-del"
                      aria-label={t('delete')}
                      onClick={async () => (await confirmBox(t('geminiKeyDelete', { k: maskKey(k) }), { danger: true })) && patchSettings({ geminiKeys: s.geminiKeys.filter((_, j) => j !== i) })}
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <textarea
              class="textarea key-input"
              rows={3}
              value={keysText}
              placeholder={t('geminiKeyPaste')}
              autoComplete="off"
              spellcheck={false}
              onInput={(e) => setKeysText((e.target as HTMLTextAreaElement).value)}
            />
            <button class="btn btn-primary btn-block" onClick={addKeys} disabled={!keysText.trim()}>
              <Icon name="plus" size={18} /> {t('geminiKeyAdd')}
            </button>
            <span class="tiny faint">
              {t('geminiKeyHint')}{' '}
              <a href={GEMINI_KEY_URL} target="_blank" rel="noopener" onClick={(e) => { e.preventDefault(); window.open(GEMINI_KEY_URL, '_system'); }}>
                {t('geminiKeyGet')}
              </a>
            </span>
          </div>
        </div>
        </>
        )}

        <div class="set-label">{t('secVoice')}</div>
        <div class="card set-card">
          <div class="field">
            <label>{t('ttsVoice')}</label>
            <Select
              title={t('ttsVoice')}
              value={s.ttsVoice}
              onChange={(v) => patchSettings({ ttsVoice: v })}
              options={[{ v: -1, label: t('ttsVoiceDefault') }, ...vlist.map((v) => ({ v: v.i, label: v.name, sub: v.lang }))]}
            />
          </div>
          <div class="field">
            <label>
              {t('ttsRate')} · {s.ttsRate.toFixed(1)}×
            </label>
            <input type="range" min={0.5} max={8} step={0.1} value={s.ttsRate} onInput={(e) => patchSettings({ ttsRate: +(e.target as HTMLInputElement).value })} />
          </div>
          <div class="field">
            <label>
              {t('ttsPitch')} · {s.ttsPitch.toFixed(1)}
            </label>
            <input type="range" min={0.5} max={2} step={0.1} value={s.ttsPitch} onInput={(e) => patchSettings({ ttsPitch: +(e.target as HTMLInputElement).value })} />
          </div>
          <div class="row">
            <span class="grow">{t('ttsAutoNext')}</span>
            <Switch on={s.ttsAutoNext} onChange={(v) => patchSettings({ ttsAutoNext: v })} />
          </div>
          {isNative && <AiVoices />}
          <button class="btn btn-soft" onClick={() => preview(ttsLang === 'vi' ? 'Xin chào, đây là giọng đọc của Global Book.' : 'Hello, this is the Global Book reading voice.', ttsLang)}>
            <Icon name="speaker" size={18} /> {t('ttsTest')}
          </button>
          {isNative && (
            <button class="btn btn-soft" onClick={openBattery}>
              <Icon name="gauge" size={18} /> {t('bgBattery')}
            </button>
          )}
          {isNative && <div class="muted small">{t('bgBatterySub')}</div>}
        </div>

        <div class="set-label">{t('secData')}</div>
        <div class="list">
          <Item icon="download" title={t('resTitle')} desc={dictReady.value ? t('resReady') : t('resMissing')} onClick={() => go({ name: 'resources' })} />
          <Item
            icon="cloud"
            tone="teal"
            title={t('backupCreate')}
            desc={t('backupCreateSub')}
            onClick={onBackup}
            right={bkBusy === 'backup' ? <div class="spinner" /> : !isPremium() ? <span class="badge gold">Plus</span> : undefined}
          />
          <Item
            icon="upload"
            tone="teal"
            title={t('backupRestore')}
            desc={t('backupRestoreSub')}
            onClick={onRestore}
            right={bkBusy === 'restore' ? <div class="spinner" /> : !isPremium() ? <span class="badge gold">Plus</span> : undefined}
          />
          {canChooseReadLang() && <Item icon="trash" tone="rose" title={t('clearCache')} desc={t('clearCacheSub')} onClick={() => setTrOpen(true)} />}
        </div>

        <div class="set-label">{t('secAbout')}</div>
        <div class="list">
          <Item icon="crown" tone="gold" title={t('navPremium')} onClick={() => go({ name: 'premium' })} />
          <Item icon="help" title={t('navGuide')} onClick={() => go({ name: 'guide' })} />
          {isNative && privacyOptionsRequired.value && <Item icon="shield" tone="teal" title={t('adPrivacy')} onClick={() => void showPrivacyOptions()} />}
          <Item icon="shield" title={t('privacyPolicy')} onClick={() => go({ name: 'policy' })} />
          <Item icon="star" tone="gold" title={t('rateApp')} desc={t('rateAppSub')} onClick={() => window.open(PLAY_LISTING_URL, '_system')} />
          <Item icon="grid" title={t('moreApps')} desc="FWs Studio" onClick={() => window.open(DEVELOPER_URL, '_system')} />
        </div>
        <p class="center tiny faint" style={{ marginTop: '22px' }}>
          Global Book: Read All In One · {t('version', { v: APP_VERSION })} · © FWs Studio
        </p>
      </div>
      {trOpen && <TranslationsSheet onClose={() => setTrOpen(false)} />}
    </div>
  );
}

/** Bản dịch tiếng Anh đã lưu: xoá cả truyện hoặc từng chương. */
function TranslationsSheet({ onClose }: { onClose: () => void }) {
  const [map, setMap] = useState<Map<string, SavedTr[]> | null>(null);
  const [open, setOpen] = useState('');
  const [chs, setChs] = useState<Chapter[]>([]);
  // dòng đầu của bản dịch (tiêu đề đã dịch, dạng "Chapter X: …" theo ngôn ngữ đó), theo ngôn ngữ
  const [heads, setHeads] = useState<Map<string, Map<number, string>>>(new Map());
  const load = async () => setMap(await translationsByStory());
  useEffect(() => {
    void load();
  }, []);
  const expand = async (id: string) => {
    if (open === id) return setOpen('');
    setOpen(id);
    setChs(await listChapters(id));
    const langs = [...new Set((map?.get(id) || []).map((x) => x.lang))];
    setHeads(new Map(await Promise.all(langs.map(async (l) => [l, await textHeads(id, `tr:${l}`)] as const))));
  };
  const delStory = async (id: string, name: string, n: number) => {
    if (!(await confirmBox(t('trDeleteStory', { name, n }), { danger: true, okText: t('delete') }))) return;
    await deleteTranslations(id);
    await load();
    toast(t('cleared'));
  };
  const delCh = async (id: string, it: SavedTr) => {
    await deleteTranslations(id, [it]);
    await load();
  };
  const list = map ? stories.value.filter((st) => map.has(st.id)) : [];
  return (
    <Sheet onClose={onClose} title={t('clearCache')}>
      {!map ? (
        <div class="center" style={{ padding: '24px' }}>
          <div class="spinner" />
        </div>
      ) : list.length === 0 ? (
        <div class="empty">{t('trNone')}</div>
      ) : (
        <div class="tr-list">
          {list.map((st) => {
            const items = map.get(st.id)!;
            const name = storyTitle(st);
            // số bản dịch theo ngôn ngữ: "English 7 · 日本語 6"
            const byLang = [...new Set(items.map((x) => x.lang))].map((l) => `${langInfo(l).native} ${items.filter((x) => x.lang === l).length}`).join(' · ');
            return (
              <div class={`tr-story ${open === st.id ? 'open' : ''}`} key={st.id}>
                <div class="tr-head">
                  <button class="grow tr-name" onClick={() => void expand(st.id)}>
                    <b>{name}</b>
                    <small>{byLang}</small>
                  </button>
                  <button class="btn btn-sm btn-danger" onClick={() => void delStory(st.id, name, items.length)}>
                    <Icon name="trash" size={15} /> {t('trDeleteAll')}
                  </button>
                  <button class="icon-btn plain" onClick={() => void expand(st.id)} aria-label={t('trShowChapters')}>
                    <Icon name={open === st.id ? 'chevronDown' : 'chevronRight'} size={18} />
                  </button>
                </div>
                {open === st.id && (
                  <div class="tr-chs">
                    {items.map((it) => {
                      const c = chs.find((x) => x.idx === it.idx);
                      return (
                        <div class="tr-ch" key={`${it.idx}|${it.lang}`}>
                          <span class="grow ellipsis">{heads.get(it.lang)?.get(it.idx) || (c ? (st.lang === 'zh' ? c.viTitle || c.title : c.title) : `#${it.idx + 1}`)}</span>
                          <span class="tr-lang">{langInfo(it.lang).native}</span>
                          <button class="icon-btn plain" onClick={() => void delCh(st.id, it)} aria-label={t('delete')}>
                            <Icon name="trash" size={16} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}

/** Trạng thái từng tài nguyên dịch + tiến độ tải (dùng ở trang Tài nguyên và màn chờ khi mở app). */
export function ResourceCards() {
  const st = resStatus.value;
  const busy = st.state === 'checking' || st.state === 'downloading';
  const cfgOk = cfgSynced.value || !['default', 'cached', ''].includes(appConfig.value.version);
  const rows: { icon: 'book' | 'userSearch' | 'settings' | 'sparkles'; title: string; desc: string; ok: boolean }[] = [
    { icon: 'book', title: t('resDict'), desc: t('resDictSub'), ok: dictReady.value },
    { icon: 'userSearch', title: t('resLac'), desc: t('resLacSub'), ok: lacReady.value },
    { icon: 'sparkles', title: t('resMt'), desc: t('resMtSub'), ok: mtReady.value },
    { icon: 'settings', title: t('resConfig'), desc: t('resConfigSub'), ok: cfgOk },
  ];
  const pct = resPercent(st);
  const dlDone = st.totalBytes > 0 && st.bytes >= st.totalBytes;
  return (
    <div class="res-cards">
      {rows.map((r) => (
        <div class={`res-card ${r.ok ? 'ok' : busy ? 'busy' : 'no'}`} key={r.icon}>
          <span class="res-ic">
            <Icon name={r.icon} size={20} />
          </span>
          <span class="grow">
            <b>{r.title}</b>
            <small>{r.desc}</small>
          </span>
          <span class="res-state">
            {r.ok ? <Icon name="check" size={14} stroke={3} /> : busy ? <div class="spinner" /> : <Icon name="close" size={14} stroke={3} />}
            {r.ok ? t('resOk') : busy ? t('resSyncing') : t('resNo')}
          </span>
        </div>
      ))}
      {busy && (
        <div class="res-prog">
          <div class="row small">
            <span class="grow ellipsis">
              {st.state !== 'downloading' ? t('resChecking') : dlDone ? t('resInstalling', { done: Math.min(st.done + 1, st.total), total: st.total }) : t('resDownloadingAll')}
            </span>
            <b>{st.state === 'downloading' ? pct : 0}%</b>
          </div>
          <div class="progress">
            <i style={{ width: `${st.state === 'downloading' ? pct : 4}%` }} />
          </div>
          {st.state === 'downloading' && (
            <div class="row tiny faint res-mb">
              <span class="grow">{st.totalBytes > 0 ? t('resMb', { got: fmtMB(st.bytes), total: fmtMB(st.totalBytes) }) : t('resMbOnly', { got: fmtMB(st.bytes) })}</span>
            </div>
          )}
        </div>
      )}
      {st.state === 'error' && (
        <div class="res-err">
          <Icon name="cloud" size={18} />
          <span class="grow small">{st.error === 'NO_PROXY' ? t('resNoProxy') : t('resAutoRetry')}</span>
          <button class="btn btn-sm btn-primary" onClick={() => void syncResources()}>
            <Icon name="refresh" size={15} /> {t('retry')}
          </button>
        </div>
      )}
    </div>
  );
}

/** Cấu hình máy để chạy HachimiMT (biên tập trên máy). */
function MtSpecs() {
  return (
    <div class="card mt-spec">
      <b class="row" style={{ gap: '8px' }}>
        <Icon name="sparkles" size={18} /> {t('mtSpecTitle')}
      </b>
      <div class="mt-spec-grid">
        <div>
          <small class="faint">{t('mtSpecMin')}</small>
          <ul>
            {t('mtSpecMinList').split('\n').map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
        <div>
          <small class="faint">{t('mtSpecRec')}</small>
          <ul>
            {t('mtSpecRecList').split('\n').map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      </div>
      <p class="tiny faint" style={{ margin: '0' }}>
        {t('mtSpecNote')}
      </p>
    </div>
  );
}

export function ResourcesPage() {
  return (
    <div class="page">
      <div class="page-inner narrow">
        <PageHeader title={t('resTitle')} showBack />
        <ResourceCards />
        <p class="tiny faint center" style={{ marginTop: '16px' }}>
          {t('resAutoSub')}
        </p>
        <MtSpecs />
      </div>
    </div>
  );
}

/** Màn chờ bắt buộc: chưa có từ điển + model NER thì phải kết nối mạng để tải, tự thử lại liên tục. */
export function ResourceGate() {
  return (
    <div class="res-gate">
      <div class="res-gate-in">
        <Logo size={64} />
        <h2>{t('gateTitle')}</h2>
        <p>{t('gateSub')}</p>
        <ResourceCards />
      </div>
    </div>
  );
}
