/**
 * Tên bỏ qua (Từ điển riêng của truyện): tên KHÔNG được tự lưu khi phân tích Names vì có thể dính chữ của từ bên cạnh
 * hoặc trùng từ thường. Người dùng xem lý do + ngữ cảnh, sửa nghĩa, chọn tên đúng rồi thêm vào từ điển riêng.
 */
import { useEffect, useState } from 'preact/hooks';
import { Sheet, toast, TextInput } from './kit';
import { Icon } from './icons';
import { t, lang } from '../i18n';
import { getSkipped, addSkipped, type SkippedName } from '../core/ner/analyze';
import { typeLabel } from './NerSheet';
import { useSecureScreen } from '../core/guard';

type Row = SkippedName & { on: boolean };

export function SkippedSheet({ storyId, onClose, onAdded }: { storyId: string; onClose: () => void; onAdded?: () => void }) {
  useSecureScreen();
  const [list, setList] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void getSkipped(storyId).then((l) => setList(l.map((x) => ({ ...x, on: false }))));
  }, [storyId]);
  const upd = (i: number, p: Partial<Row>) => setList((l) => l && l.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const picked = (list || []).filter((x) => x.on && x.vi.trim());
  const add = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    try {
      const left = await addSkipped(storyId, picked);
      toast(t('nerSkipAdded', { n: picked.length }));
      setList((l) => l && l.filter((x) => left.some((y) => y.han === x.han)));
      onAdded?.();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet onClose={onClose} title={t('nerSkipTitle', { n: (list?.length ?? 0).toLocaleString(lang.value) })} wide tall>
      <div class="tiny" style={{ marginBottom: '10px' }}>
        {t('nerSkipNote')}
      </div>
      {list === null ? (
        <div class="spinner" style={{ margin: '24px auto' }} />
      ) : list.length === 0 ? (
        <div class="empty">{t('nerSkipEmpty')}</div>
      ) : (
        <>
          <div class="ner-table ner-skip">
            {list.slice(0, 500).map((c, i) => (
              <div class={`ner-row ${c.on ? 'on' : ''}`} key={c.han} data-skip={c.han}>
                <button class={`check ${c.on ? 'on' : ''}`} onClick={() => upd(i, { on: !c.on })} aria-label={c.han} aria-pressed={c.on}>
                  <Icon name="check" size={14} stroke={3} />
                </button>
                <span class="ner-han">{c.han}</span>
                <TextInput class="ner-in" value={c.vi} aria-label={t('hanviet')} onInput={(e) => upd(i, { vi: (e.target as HTMLInputElement).value })} />
                <TextInput class="ner-in py" value={c.pinyin} aria-label={t('nerColPinyin')} onInput={(e) => upd(i, { pinyin: (e.target as HTMLInputElement).value })} />
                <span class="ner-count">{c.count.toLocaleString(lang.value)}</span>
                <span class={`ner-badge t-${c.type}`}>{typeLabel(c.type)}</span>
                <div class="ner-sub">
                  {c.split && <span class="warn">{t('nerSplit', { y: c.split })}</span>}
                  {c.common && <span class="warn">{t('nerCommon', { m: c.common })}</span>}
                  {c.sample && <span class="ctx">{c.sample}</span>}
                </div>
              </div>
            ))}
          </div>
          <div class="ner-skip-bar">
            <button class="btn btn-primary btn-block" disabled={!picked.length || busy} onClick={add} data-skip-add>
              {picked.length ? t('nerSkipAdd', { n: picked.length }) : t('nerSkipPick')}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}
