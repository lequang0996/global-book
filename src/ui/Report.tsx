/**
 * Báo cáo nội dung do AI tạo (chính sách nội dung AI của Google Play): trong trình đọc, ở tab Biên tập / Bản dịch.
 * Gửi qua kênh Góp ý (Apps Script, action `feedback` với kind 'report') đến email nhận góp ý của nhà phát triển.
 * Chỉ gửi những gì người dùng thấy trong hộp: lý do, ghi chú, đoạn bôi đen (nếu có), tên truyện/chương, bản nào.
 */
import { useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { t } from '../i18n';
import { Icon } from './icons';
import { Sheet, toast, TextArea } from './kit';
import { countWords, sendFeedback } from '../core/feedback';
import { RemoteError } from '../core/remote';

export const REPORT_REASONS = ['rpSexual', 'rpHate', 'rpViolence', 'rpHarmful', 'rpWrong', 'rpOther'] as const;
const MAX_EXCERPT = 2000;
const MAX_NOTE_WORDS = 500;

export interface ReportTarget {
  story: string;
  chapter: string;
  /** "Biên tập (tiếng Việt)" / "Bản dịch English" */
  version: string;
  /** đoạn người dùng bôi đen (có thể rỗng) */
  excerpt: string;
}

/** Hộp báo cáo đang mở (đặt từ trình đọc; flow_check mở qua __gbTest.report). */
export const reportTarget = signal<ReportTarget | null>(null);
export function ReportHost() {
  const v = reportTarget.value;
  return v ? <ReportSheet key={v.chapter + v.excerpt} target={v} onClose={() => (reportTarget.value = null)} /> : null;
}

export function ReportSheet({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const [reason, setReason] = useState<(typeof REPORT_REASONS)[number] | ''>('');
  const [note, setNote] = useState('');
  const [contact, setContact] = useState('');
  const [busy, setBusy] = useState(false);
  const excerpt = target.excerpt.trim().slice(0, MAX_EXCERPT);
  const over = countWords(note) > MAX_NOTE_WORDS;

  const send = async () => {
    if (!reason || over || busy) return;
    setBusy(true);
    const text = [
      `[BÁO CÁO NỘI DUNG AI] ${t(reason)}`,
      `Truyện: ${target.story}`,
      `Chương: ${target.chapter}`,
      `Bản: ${target.version}`,
      note.trim() ? `Ghi chú: ${note.trim()}` : '',
      excerpt ? `Đoạn bị báo cáo:\n${excerpt}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    try {
      await sendFeedback(text, contact, [], 'report');
      toast(t('rpSent'), 3500);
      onClose();
    } catch (e) {
      const code = e instanceof RemoteError ? e.message : '';
      toast(code === 'RATE_LIMIT' ? t('fbRateLimit') : t('fbFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={t('rpTitle')} onClose={onClose} tall>
      <p class="small faint" style={{ margin: '0 0 10px' }}>
        {t('rpIntro')}
      </p>
      <div class="rp-where small">
        <b>{target.story}</b> · {target.chapter} · {target.version}
      </div>
      {excerpt && <blockquote class="rp-excerpt small">{excerpt.length > 400 ? excerpt.slice(0, 400) + '…' : excerpt}</blockquote>}
      <div class="rp-reasons" role="radiogroup" aria-label={t('rpReason')}>
        {REPORT_REASONS.map((r) => (
          <button key={r} role="radio" aria-checked={reason === r} class={`rp-opt ${reason === r ? 'on' : ''}`} onClick={() => setReason(r)}>
            <span class="rp-dot" />
            {t(r)}
          </button>
        ))}
      </div>
      <TextArea
        class="textarea"
        rows={3}
        value={note}
        placeholder={t('rpNote')}
        onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)}
        style={{ marginTop: '12px', width: '100%' }}
      />
      <input
        class="input"
        type="email"
        value={contact}
        placeholder={t('fbContact')}
        onInput={(e) => setContact((e.target as HTMLInputElement).value)}
        style={{ marginTop: '10px', width: '100%' }}
      />
      <button class="btn btn-primary" style={{ marginTop: '14px', width: '100%' }} disabled={!reason || over || busy} onClick={send}>
        <Icon name="flag" size={18} /> {busy ? t('fbSending') : t('rpSend')}
      </button>
    </Sheet>
  );
}
