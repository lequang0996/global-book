import { TierBadge } from "./TierBadge";
import { tx } from "../core/metaTr";
import { FeedbackSheet } from "./Feedback";
import { DownloadsSheet, pipeActiveCount } from "./Downloads";
import { StatsSheet } from "./Stats";
import { useEffect, useState } from "preact/hooks";
import { signal } from "@preact/signals";
import { t } from "../i18n";
import { Icon } from "./icons";
import { Cover, go, goHub, Sheet, toast, pickFile, TextInput } from "./kit";
import { stories, importText, importEpub, importUrl, storyGroup, fillStatuses, type StoryGroup } from "../core/library";
import { normalizeLink } from "../core/web/sources";
import { settings } from "../core/settings";
import { resStatus, dictReady, resPercent, fmtMB } from "../core/resources";
import { webBookKey } from "../core/web/site";
import { isNative } from "../core/platform";
import { PLAY_LISTING_URL, DEVELOPER_URL } from "../core/env";
import { openedAt, listChapters, type Story } from "../core/db";

export const addOpen = signal(false);

export function greeting() {
  const h = new Date().getHours();
  return h < 11
    ? t("greetingMorning")
    : h < 18
      ? t("greetingAfternoon")
      : t("greetingEvening");
}

/** Thanh trên cùng dùng chung của Thư viện và Đọc online: icon nhà, lời chào, tên app, nút menu (Kim cương, Premium). */
export function HomeHeader() {
  const [open, setOpen] = useState(false);
  const s = settings.value;
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const t0 = setTimeout(() => document.addEventListener("click", close), 0);
    return () => (
      clearTimeout(t0),
      document.removeEventListener("click", close)
    );
  }, [open]);
  const [fb, setFb] = useState(false);
  const [dl, setDl] = useState(false);
  const [stat, setStat] = useState(false);
  const pick = (name: "stones" | "premium") => (setOpen(false), go({ name }));
  return (
    <>
      <header class="ph lib-head">
        <button class="lib-home" onClick={goHub} aria-label={t("hubTitle")}>
          <Icon name="home" size={24} stroke={2} />
        </button>
        <div class="ph-t">
          <small>{greeting()}</small>
          <div class="title-row">
            <h1>{t("appName")}</h1>
            <TierBadge />
          </div>
        </div>
        <div class="hd-menu">
          <button
            class={`lib-chip hd-menu-btn ${open ? "on" : ""}`}
            onClick={() => setOpen(!open)}
            aria-label={t("menu")}
            aria-expanded={open}
          >
            <Icon name="menu" size={20} />
          </button>
          {open && (
            <div
              class="hd-drop"
              role="menu"
              onClick={(e) => e.stopPropagation()}
            >
              <button role="menuitem" onClick={() => pick("stones")}>
                <span class="hd-ic gold">
                  <Icon name="gem" size={18} />
                </span>
                <span class="grow">{t("navStones")}</span>
                <b class="hd-val">{s.stones}</b>
              </button>
              <button role="menuitem" onClick={() => pick("premium")}>
                <span class="hd-ic">
                  <Icon name="crown" size={18} />
                </span>
                <span class="grow">{t("navPremium")}</span>
                {s.tier !== "free" && (
                  <b class="hd-val">{s.tier === "ultimate" ? "Ultimate" : s.tier === "pro" ? "Pro" : "Plus"}</b>
                )}
              </button>
              <button role="menuitem" onClick={() => (setOpen(false), setDl(true))}>
                <span class="hd-ic">
                  <Icon name="download" size={18} />
                </span>
                <span class="grow">{t("dlNav")}</span>
                {pipeActiveCount() > 0 && <b class="hd-val">{pipeActiveCount()}</b>}
              </button>
              <button role="menuitem" onClick={() => (setOpen(false), setStat(true))}>
                <span class="hd-ic">
                  <Icon name="timer" size={18} />
                </span>
                <span class="grow">{t("statsNav")}</span>
                {s.tier === "free" && <Icon name="lock" size={15} />}
              </button>
              <i class="hd-sep" />
              <button
                role="menuitem"
                onClick={() => (setOpen(false), go({ name: "guide" }))}
              >
                <span class="hd-ic">
                  <Icon name="help" size={18} />
                </span>
                <span class="grow">{t("navGuide")}</span>
              </button>
              <button
                role="menuitem"
                onClick={() => (setOpen(false), setFb(true))}
              >
                <span class="hd-ic">
                  <Icon name="mail" size={18} />
                </span>
                <span class="grow">{t("feedback")}</span>
              </button>
              <button
                role="menuitem"
                onClick={() => (
                  setOpen(false),
                  window.open(PLAY_LISTING_URL, "_system")
                )}
              >
                <span class="hd-ic gold">
                  <Icon name="star" size={18} />
                </span>
                <span class="grow">{t("rateApp")}</span>
              </button>
              <button
                role="menuitem"
                onClick={() => (
                  setOpen(false),
                  window.open(DEVELOPER_URL, "_system")
                )}
              >
                <span class="hd-ic">
                  <Icon name="grid" size={18} />
                </span>
                <span class="grow">
                  {t("moreApps")}
                  <small class="hd-sub">FWs Studio</small>
                </span>
              </button>
            </div>
          )}
        </div>
      </header>
      {fb && <FeedbackSheet onClose={() => setFb(false)} />}
      {dl && <DownloadsSheet onClose={() => setDl(false)} />}
      {stat && <StatsSheet onClose={() => setStat(false)} />}
    </>
  );
}

export const storyTitle = (s: Story) => tx(s.name, s.lang === 'zh' ? s.viName || s.name : s.name);

/** Tài nguyên tải ngầm: chỉ hiện thanh tiến trình gọn khi đang tải lần đầu. */
function ResourceBanner() {
  const st = resStatus.value;
  if (st.state !== "downloading") return null;
  const pct = resPercent(st);
  return (
    <div class="res-strip" role="status">
      <div class="spinner" />
      <span class="grow ellipsis small">
        {dictReady.value ? t("resUpdating") : t("resPreparing")} · {pct}%
        {st.totalBytes > 0 && st.bytes < st.totalBytes ? ` · ${fmtMB(st.bytes)}/${fmtMB(st.totalBytes)} MB` : ""}
      </span>
      <div class="progress">
        <i style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

type EdState = "edited" | "unedited";
type LibFilter = "all" | StoryGroup | EdState;
const libFilter = signal<LibFilter>((localStorage.getItem("gb.libFilter") as LibFilter) || "all");
/** trạng thái biên tập trong thư viện (chỉ truyện tiếng Trung mới biên tập được); "đã biên tập" = từ 20 chương trở lên (chủ app chọn) */
const EDITED_MIN = 20;
const edState = (s: Story): EdState | null => (s.lang !== "zh" ? null : s.editedCount >= EDITED_MIN ? "edited" : "unedited");
const groupLabel = (g: StoryGroup) =>
  g === "full" ? t("libFull") : g === "local" ? t("libLocal") : t("libOngoing");

export function Library() {
  const list = stories.value;
  const [q, setQ] = useState("");
  // thẻ "Đọc tiếp": truyện mở trình đọc gần nhất (không phải truyện vừa thêm / vừa được biên tập nền)
  const last = list.reduce<Story | undefined>((m, s) => (openedAt(s) > (m ? openedAt(m) : 0) ? s : m), undefined);
  // số chương thật của chương đang đọc (vị trí trong mục lục lệch số chương khi có chương thông báo); bản cũ chưa lưu thì đọc mục lục
  const [lastNo, setLastNo] = useState<{ k: string; n: string }>({ k: "", n: "" });
  const lastKey = last ? `${last.id}|${last.lastChapter}` : "";
  useEffect(() => {
    if (!last || last.lastNumber !== undefined) return;
    void listChapters(last.id).then((chs) => setLastNo({ k: lastKey, n: chs.find((c) => c.idx === last.lastChapter)?.number || "" }));
  }, [lastKey, last?.lastNumber]);
  const lastNumber = last ? (last.lastNumber ?? (lastNo.k === lastKey ? lastNo.n : "")) : "";
  const f = libFilter.value;
  // tình trạng (đang ra / đã full) của truyện online chưa đọc: đọc nền, lần lượt
  useEffect(() => {
    void fillStatuses();
  }, [list.length]);
  const counts = { all: list.length, ongoing: 0, full: 0, local: 0, edited: 0, unedited: 0 } as Record<LibFilter, number>;
  for (const s of list) {
    counts[storyGroup(s)]++;
    const e = edState(s);
    if (e) counts[e]++;
  }
  const filtered = list.filter(
    (s) =>
      (f === "all" || storyGroup(s) === f || edState(s) === f) &&
      (!q.trim() ||
        (s.name + " " + s.viName + " " + s.author + " " + (s.viAuthor || ""))
          .toLowerCase()
          .includes(q.trim().toLowerCase())),
  );
  const pickFilter = (v: LibFilter) => {
    libFilter.value = v;
    localStorage.setItem("gb.libFilter", v);
  };
  return (
    <div class="page bg-lib">
      <div class="page-inner">
        <HomeHeader />
        {list.length > 0 && (
          <label class="lib-search">
            <Icon name="search" size={18} />
            <TextInput
              placeholder={t("searchStories")}
              value={q}
              onInput={(e) => setQ((e.target as HTMLInputElement).value)}
            />
            {q && (
              <button onClick={() => setQ("")} aria-label="×">
                <Icon name="close" size={16} />
              </button>
            )}
          </label>
        )}

        <ResourceBanner />

        {last && !q.trim() && (
          <>
            <div class="section-title">{t("continueReading")}</div>
            <div
              class="hero-card"
              onClick={() =>
                go({ name: "reader", id: last.id, idx: last.lastChapter })
              }
            >
              <Cover title={storyTitle(last)} src={last.cover} width={74} />
              <div class="grow" style={{ position: "relative", zIndex: 1 }}>
                <div class="kicker">{t("continueReading")}</div>
                <h3>{storyTitle(last)}</h3>
                <div class="small" style={{ opacity: 0.85 }}>
                  {lastNumber
                    ? t("chapterOf", { a: lastNumber, b: last.chapterCount })
                    : t("continueReading")}
                </div>
                <div class="progress" style={{ marginTop: "10px" }}>
                  <i
                    style={{
                      width: `${Math.round(((last.lastChapter + 1) / Math.max(1, last.chapterCount)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
              <Icon name="play" size={26} />
            </div>
          </>
        )}

        <div class="section-title">
          <span>{t("libraryTitle")}</span>
          <span class="faint small">
            {q.trim() || f !== "all" ? `${filtered.length}/${list.length}` : list.length || ""}
          </span>
        </div>
        {list.length > 0 && (
          <div class="chips lib-filters" role="tablist">
            {(["all", "ongoing", "full", "local", "edited", "unedited"] as const).map((g) => (g === "edited" || g === "unedited") && !counts[g] ? null : (
              <button
                key={g}
                role="tab"
                aria-selected={f === g}
                class={`chip-btn ${f === g ? "on" : ""}`}
                onClick={() => pickFilter(g)}
                data-lib-filter={g}
              >
                {g === "all" ? t("libAll") : g === "edited" ? t("libEdited") : g === "unedited" ? t("libUnedited") : groupLabel(g)} · {counts[g]}
              </button>
            ))}
          </div>
        )}
        {list.length === 0 ? (
          <div class="empty">
            <div class="art">
              <Icon name="book" size={40} />
            </div>
            <h3>{t("emptyLibrary")}</h3>
            <p>{t("emptyLibrarySub")}</p>
            <button
              class="btn btn-primary"
              onClick={() => (addOpen.value = true)}
            >
              <Icon name="plus" /> {t("addStory")}
            </button>
          </div>
        ) : (
          <div class="lib-rows">
            {!q.trim() && (
              <button
                class="lib-row lib-add"
                onClick={() => (addOpen.value = true)}
              >
                <span class="lib-add-ic">
                  <Icon name="plus" size={24} stroke={2.2} />
                </span>
                <span class="grow" style={{ minWidth: "0px" }}>
                  <b>{t("addStory")}</b>
                  <small>{t("addStorySub")}</small>
                </span>
              </button>
            )}
            {filtered.map((st) => {
              const g = storyGroup(st);
              const e = edState(st);
              const author = st.author ? tx(st.author, st.viAuthor || st.author) : "";
              return (
                <button
                  class="lib-row"
                  key={st.id}
                  onClick={() => go({ name: "story", id: st.id })}
                >
                  <Cover
                    title={storyTitle(st)}
                    src={st.cover}
                    width={58}
                    seal={st.lang === "zh" ? "書" : "✦"}
                  />
                  <span class="grow lib-info">
                    <b class="lib-name">{storyTitle(st)}</b>
                    {author && <span class="lib-author ellipsis">{author}</span>}
                    <span class="lib-meta">
                      <i class={`lib-st ${g}`}>{groupLabel(g)}</i>
                      {e && <i class={`lib-st ${e}`}>{e === "edited" ? `${t("libEdited")} ${st.editedCount}` : t("libUnedited")}</i>}
                      <span>{t("chapters", { n: st.chapterCount })}</span>
                    </span>
                  </span>
                </button>
              );
            })}
            {filtered.length === 0 && <div class="empty small">{t("libNoMatch")}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

export function AddSheet() {
  const [mode, setMode] = useState<"menu" | "link">("menu");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState("");
  const close = () => !busy && (addOpen.value = false);

  const onFile = async () => {
    const files = await pickFile(
      ".epub,.txt,text/plain,application/epub+zip",
      true,
    );
    if (!files.length) return;
    let lastStory: Story | null = null;
    for (const f of files) {
      setBusy(t("importing"));
      try {
        const buf = await f.arrayBuffer();
        lastStory = /\.epub$/i.test(f.name)
          ? await importEpub(f.name, buf)
          : await importText(f.name, buf);
        toast(t("imported", { name: storyTitle(lastStory) }));
      } catch (e) {
        toast(t("importFailed", { e: (e as Error).message }));
      }
    }
    setBusy("");
    addOpen.value = false;
    if (lastStory) go({ name: "story", id: lastStory.id });
  };

  const onLink = async () => {
    const u = normalizeLink(url); // nhận cả link không có https:// (vd. sto9.com/book/123)
    if (!u || !webBookKey(u)) {
      toast(t("unsupportedUrl"));
      return;
    }
    setBusy(t("fetchingToc"));
    try {
      const s = await importUrl(u);
      toast(t("imported", { name: storyTitle(s) }));
      addOpen.value = false;
      go({ name: "story", id: s.id });
    } catch (e) {
      toast(t("importFailed", { e: (e as Error).message }));
    } finally {
      setBusy("");
    }
  };

  return (
    <Sheet onClose={close} title={t("addStory")}>
      {busy ? (
        <div class="row" style={{ padding: "28px 4px" }}>
          <div class="spinner" />
          <b>{busy}</b>
        </div>
      ) : mode === "menu" ? (
        <div class="list">
          <button class="item" onClick={onFile}>
            <span class="ic">
              <Icon name="file" size={20} />
            </span>
            <span class="grow">
              <div class="t">{t("importFile")}</div>
              <div class="d">{t("importFileSub")}</div>
            </span>
            <Icon name="chevronRight" size={18} class="faint" />
          </button>
          <button class="item" onClick={() => setMode("link")}>
            <span class="ic gold">
              <Icon name="globe" size={20} />
            </span>
            <span class="grow">
              <div class="t">{t("readOnline")}</div>
              <div class="d">{t("readOnlineSub")}</div>
            </span>
            <Icon name="chevronRight" size={18} class="faint" />
          </button>
        </div>
      ) : (
        <div class="stack">
          <div class="field">
            <label>{t("pasteLink")}</label>
            <TextInput
              class="input"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellcheck={false}
              autoFocus
              placeholder={t("linkPlaceholder")}
              value={url}
              onInput={(e) => setUrl((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => e.key === "Enter" && onLink()}
            />
          </div>
          {!isNative && <div class="small faint">{t("webOnlyNotice")}</div>}
          <div class="row">
            <button class="btn btn-ghost" onClick={() => setMode("menu")}>
              {t("back")}
            </button>
            <button
              class="btn btn-primary grow"
              onClick={onLink}
              disabled={!url.trim()}
            >
              <Icon name="download" size={18} /> {t("fetch")}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
