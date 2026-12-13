/** Góp ý (menu thanh trên): tối đa 3000 từ + 3 ảnh, gửi qua Apps Script đến email chủ ứng dụng. */
import { useState } from "preact/hooks";
import { t } from "../i18n";
import { Icon } from "./icons";
import { Sheet, pickFile, toast, TextArea } from "./kit";
import {
  countWords,
  sendFeedback,
  shrinkImage,
  FEEDBACK_MAX_WORDS,
  FEEDBACK_MAX_IMAGES,
  type FeedbackImage,
} from "../core/feedback";
import { RemoteError } from "../core/remote";

export function FeedbackSheet({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [contact, setContact] = useState("");
  const [images, setImages] = useState<FeedbackImage[]>([]);
  const [busy, setBusy] = useState(false);
  const words = countWords(text);
  const over = words > FEEDBACK_MAX_WORDS;

  const addImages = async () => {
    const files = await pickFile("image/*", true);
    const room = FEEDBACK_MAX_IMAGES - images.length;
    if (files.length > room)
      toast(t("fbMaxImages", { n: FEEDBACK_MAX_IMAGES }));
    const add: FeedbackImage[] = [];
    for (const f of files.slice(0, room)) {
      try {
        add.push(await shrinkImage(f));
      } catch {
        toast(t("fbBadImage"));
      }
    }
    if (add.length)
      setImages((cur) => [...cur, ...add].slice(0, FEEDBACK_MAX_IMAGES));
  };

  const send = async () => {
    if (!words || over || busy) return;
    setBusy(true);
    try {
      await sendFeedback(text, contact, images);
      toast(t("fbSent"));
      onClose();
    } catch (e) {
      const code = e instanceof RemoteError ? e.message : "";
      toast(code === "RATE_LIMIT" ? t("fbRateLimit") : t("fbFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={t("feedback")} onClose={onClose} tall>
      <p class="small faint" style={{ margin: "0 0 10px" }}>
        {t("fbIntro")}
      </p>
      <TextArea
        class="textarea fb-text"
        rows={9}
        value={text}
        placeholder={t("fbPlaceholder")}
        onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
      />
      <div class={`tiny fb-count ${over ? "over" : "faint"}`}>
        {t("fbWords", { n: words, max: FEEDBACK_MAX_WORDS })}
      </div>
      <div class="fb-imgs">
        {images.map((im, i) => (
          <div class="fb-img" key={i}>
            <img src={im.url} alt="" />
            <button
              aria-label={t("fbRemoveImage")}
              onClick={() => setImages(images.filter((_, j) => j !== i))}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        ))}
        {images.length < FEEDBACK_MAX_IMAGES && (
          <button class="fb-add" onClick={addImages}>
            <Icon name="image" size={22} />
            <span class="tiny">
              {t("fbAddImage", { n: images.length, max: FEEDBACK_MAX_IMAGES })}
            </span>
          </button>
        )}
      </div>
      <input
        class="input"
        type="email"
        value={contact}
        placeholder={t("fbContact")}
        onInput={(e) => setContact((e.target as HTMLInputElement).value)}
        style={{ marginTop: "12px", width: "100%" }}
      />
      <button
        class="btn btn-primary"
        style={{ marginTop: "14px", width: "100%" }}
        disabled={!words || over || busy}
        onClick={send}
      >
        <Icon name="mail" size={18} /> {busy ? t("fbSending") : t("fbSend")}
      </button>
    </Sheet>
  );
}
