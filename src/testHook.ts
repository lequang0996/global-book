/** Móc kiểm tra tự động (chỉ bản APK quảng cáo test): tools/flow_check.mjs gọi qua window.__gbTest để chuẩn bị dữ liệu và điều hướng. */
import { go, goTab, goHub, back, stack } from './ui/kit';
import { settings, patchSettings } from './core/settings';
import { stories, refreshStories, importText, importUrl } from './core/library';
import { addSource, removeSource, webSources } from './core/web/sources';
import { listChapters, getText, type StoryName } from './core/db';
import { hachimiLines } from './core/mt/hachimi';
import { enqueue, lastError } from './core/queue';
import { addLocalFix, removeLocalFix, localFix, applyLocalFix } from './core/config';
import { downloadChapters, cancelDownload, dlJobs, isDownloaded } from './core/download';
import { resStatus, mtReady } from './core/resources';
import { setTtsListenForTest } from './core/ads';
import { ttsState } from './core/tts';
import { reportTarget, type ReportTarget } from './ui/Report';
import { Preferences } from '@capacitor/preferences';
import { integrity } from './core/guard';
import { autoNames, getSkipped } from './core/ner/analyze';
import { setTestTier } from './core/billing';
import { Engine, siteFor } from './core/web/site';
import { tocHeading, numberToc } from './core/library';
import { ChapterSplitter } from './core/text';
import { appConfig } from './core/config';
import { installVoices, voiceError } from './core/voices';

export function installTestHook() {
  (window as any).__gbTest = {
    go, goTab, goHub, back,
    route: () => stack.value[stack.value.length - 1],
    report: (v: ReportTarget | null) => (reportTarget.value = v),
    prefs: async (key: string) => (await Preferences.get({ key })).value,
    integrity: () => integrity.value,
    settings: () => settings.value,
    patchSettings,
    stories: () => stories.value,
    refreshStories,
    importText: (name: string, text: string) => importText(name, new TextEncoder().encode(text).buffer as ArrayBuffer),
    importUrl,
    addSource,
    removeSource,
    sources: () => webSources.value,
    chapters: listChapters,
    download: async (id: string, n: number) => {
      const st = stories.value.find((s) => s.id === id);
      if (!st) throw new Error('no story');
      const chs = (await listChapters(id)).filter((c) => !isDownloaded(c)).slice(0, n);
      downloadChapters(st, chs);
      return chs.length;
    },
    cancelDownload,
    dlJobs: () => dlJobs.value,
    res: () => resStatus.value,
    setTtsListen: setTtsListenForTest,
    tts: () => ttsState.value,
    mtReady: () => mtReady.value,
    editMt: (id: string, idx: number) => enqueue([{ storyId: id, idx, kind: 'edit', force: true }], true),
    /** dịch thử bằng AI chuyên dụng với từ điển tên cho trước (kiểm tra thành ngữ không bị thay tên) */
    mtLines: async (lines: string[], names: Record<string, string>) => {
      const m = new Map(Object.entries(names).map(([han, vi]) => [han, { storyId: '', han, vi, pinyin: '', type: 'PER', count: 1 } as StoryName]));
      return hachimiLines(lines, m);
    },
    edited: (id: string, idx: number) => getText(id, idx, 'edit'),
    editError: () => lastError.value,
    // phân tích Names cả truyện (chương đã có) rồi xem danh sách tên bỏ qua (Từ điển riêng)
    autoNames: async (id: string) => {
      const st = stories.value.find((x) => x.id === id);
      return st ? autoNames(st, (await listChapters(id)).map((c) => c.idx)) : -1;
    },
    skipped: (id: string) => getSkipped(id),
    // CI: mục lục thật của truyện đầu tiên trong danh sách của nguồn -> bao nhiêu chương nhận ra số chương (tocHeading)
    tocCheck: async (url: string) => {
      const site = siteFor(url);
      if (!site) throw new Error('no adapter');
      const tabs = await site.tabs();
      const { items } = await site.list(tabs[0]?.input ?? '', 1);
      if (!items.length) throw new Error('empty list');
      const toc = await site.toc(items[0].link);
      const sp = new ChapterSplitter(appConfig.value.chapterPatterns);
      // như khi thêm truyện: số trong tên chương, rồi đánh số theo vị trí cho chương không ghi số (trừ thông báo / chương phụ)
      const chs = toc.map((x, i) => {
        const h = tocHeading(sp, x.title);
        return { storyId: '', idx: i, number: h ? h[0] : '', title: h ? h[1] : x.title, viTitle: '', url: x.url, hasSource: false, edited: false, error: '' };
      });
      const fromTitle = chs.filter((c) => c.number).length;
      numberToc(chs);
      const miss = chs.filter((c) => !c.number);
      return { book: items[0].name, total: toc.length, fromTitle, numbered: toc.length - miss.length, miss: miss.slice(0, 5).map((c) => c.title) };
    },
    setTestTier,
    voiceStatus: () => Engine.voiceStatus(),
    /** tải model giọng AI (CI: từ kho cache của CI) và chờ xong; trả nguồn đã dùng */
    voiceInstall: async () => ({ ok: await installVoices(), error: voiceError.value }),
    voicePreview: (voice: string) => Engine.voicePreview({ voice, text: 'Xin chào, đây là giọng đọc AI.', rate: 1, steps: 2 }),
    fixTest: async () => {
      await addLocalFix({ from: 'flow-fix-a', to: 'flow-fix-b' });
      const out = applyLocalFix(['x flow-fix-a y'])[0];
      await removeLocalFix(localFix.value.findIndex((f) => f.from === 'flow-fix-a'));
      return out;
    },
  };
}
