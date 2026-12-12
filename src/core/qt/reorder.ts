/**
 * Sắp lại trật tự câu của bản convert (thử nghiệm, không dùng AI): tiếng Trung đặt bổ ngữ trước danh từ, giới từ + phương vị
 * kẹp hai đầu, so sánh "比"… nên convert từng cụm theo đúng thứ tự gốc đọc rất ngược ("tại đại điện bên trong",
 * "hắn ánh mắt", "so với hắn mạnh"). Các luật dưới đây đổi chỗ TOKEN đã dịch theo mẫu chữ Hán phổ biến:
 *
 *   在大殿里            tại đại điện bên trong   → ở trong đại điện
 *   他的眼睛            hắn ánh mắt              → ánh mắt của hắn
 *   很美丽的女子        rất mỹ lệ nữ tử          → nữ tử rất mỹ lệ
 *   他比我强            hắn so với ta mạnh       → hắn mạnh hơn ta
 *   向他走去            hướng hắn đi tới         → đi tới về phía hắn
 *   当他回来的时候      làm hắn trở về thời điểm → khi hắn trở về
 *   像疯了一样          giống điên rồi một dạng  → giống như điên rồi
 *
 * Chỉ đổi khi khớp chắc chắn (token đứng riêng, cụm ngắn, trong cùng một vế câu); token giữ vị trí nguyên văn (ss/se)
 * nên tra từ / viết hoa tên riêng vẫn đúng. Không đụng tới phân tích tên (NER).
 */
import type { Kind } from './engine';

type Cls = 'word' | 'open' | 'close' | 'mid';
export type Tok = [number, number, string, Kind, Cls];

const PRONOUNS = new Set(['我', '你', '他', '她', '它', '您', '我们', '你们', '他们', '她们', '它们', '咱们', '咱', '自己', '大家', '别人', '人家']);
/** phương vị đứng riêng -> giới từ tiếng Việt; spatial: giữ "ở" cho 在 */
const LOC: Record<string, [string, boolean]> = {
  里: ['trong', true], 里面: ['trong', true], 里头: ['trong', true], 内: ['trong', true], 之内: ['trong', true], 内部: ['trong', true],
  中: ['trong', false], 之中: ['trong', false], 当中: ['trong', false],
  上: ['trên', true], 上面: ['trên', true], 之上: ['trên', true], 上方: ['trên', true],
  下: ['dưới', true], 下面: ['dưới', true], 之下: ['dưới', true], 下方: ['dưới', true],
  外: ['ngoài', true], 外面: ['ngoài', true], 之外: ['ngoài', true], 外头: ['ngoài', true],
  // 之前/之后/以前/以后 (thời gian) không đảo: "百年之前" = "trăm năm trước" đã đúng thứ tự tiếng Việt
  前: ['trước', true], 前面: ['trước', true], 面前: ['trước mặt', true],
  后: ['sau', true], 后面: ['sau', true], 背后: ['sau lưng', true],
  旁: ['bên cạnh', true], 旁边: ['bên cạnh', true], 身边: ['bên cạnh', true], 身旁: ['bên cạnh', true], 边: ['bên', true],
  对面: ['đối diện', true], 中间: ['giữa', true], 之间: ['giữa', false], 期间: ['trong', false],
};
/** từ có sẵn nghĩa bắt đầu bằng giới từ (身上 "trên người", 手中 "trong tay"…) cũng là phương vị */
const PREP_TEXT = /^(?!(?:trước|sau) khi\b)(trong|trên|dưới|ngoài|trước|sau|bên|giữa)\b/i; // 走后 "sau khi đi" là mệnh đề thời gian, không phải nơi chốn
const LOC_TAIL = /[里中上下内外前后旁边]$/;
const TEMPORAL = /(之前|之后|以前|以后|前后|年前|年后|天前|天后)$/;
const AT = new Set(['在', '于', '正在']);
const FROM = new Set(['从', '自', '由']);
const INTO = /^(?:(?:走|冲|跑|飞|钻|跳|掉|落|沉|闯|踏|迈|回|来|潜|扑|射|刺|插|塞|放|丢|扔|收)?(?:进|入|到)(?:了)?|进入|来到|回到|走入|进到)$/;
const TOWARD = new Set(['向', '朝', '往', '冲着', '朝着', '向着']);
const MOVE = /^(?:走|跑|冲|飞|奔|扑|追|赶|游|爬|掠|射|杀|行|看|望|瞧|瞥|扫|迎|靠|挪|移|砸|劈|斩|轰|抓|拍|踢|打|刺|飘|滚|退)(?:了)?(?:去|来|过去|过来)$/;
const DEGREE = new Set(['很', '非常', '十分', '极其', '极为', '如此', '这么', '那么', '特别', '相当', '无比', '最', '太', '极', '颇为', '更加', '格外']);
const SUCH = new Set(['这样', '那样', '这般', '那般', '这种', '那种', '这类', '那类']); // 如此 là phó từ (如此狂的人): không đảo
const MORE = new Set(['多了', '得多', '一些', '一点', '不少', '许多', '很多', '了', '多', '点']);
const STILL = new Set(['还', '更', '要', '还要', '更加', '都']);
const LIKE = new Set(['像', '好像', '犹如', '宛如', '如同', '就像', '像是', '好似']); // 仿佛/似乎 (dường như) giữ đuôi 般
const LIKE_TAIL = new Set(['一样', '一般', '似的', '般', '似地', '一般的', '一样的']);
const WHEN: Record<string, string> = { 当: 'khi', 在: 'khi', 每当: 'mỗi khi', 正当: 'đúng lúc', 就在: 'ngay khi', 正在: 'khi', 就当: 'ngay khi' };
const TIME = new Set(['的时候', '之时', '的时', '时候']);

export function reorderLine(line: string, toks: Tok[]): Tok[] {
  const out: Tok[] = [];
  let clause: Tok[] = [];
  const flush = () => {
    if (clause.length > 1) clause = reorderClause(line, clause);
    out.push(...clause);
    clause = [];
  };
  for (const t of toks) {
    if (t[4] === 'word') clause.push(t);
    else {
      flush();
      out.push(t);
    }
  }
  flush();
  return out;
}

const src = (line: string, t: Tok) => line.slice(t[0], t[1]);
const re = (t: Tok, text: string): Tok => [t[0], t[1], text, t[3], t[4]];
/** đại từ / tên truyện / tên ≥ 2 chữ (Names có cả chữ đơn như 山, 神 nên chữ đơn không tính) */
const isPerson = (line: string, t: Tok) =>
  PRONOUNS.has(src(line, t)) || ((t[3] === 'story' || t[3] === 'name' || t[3] === 'pronoun') && t[1] - t[0] >= 2); // tên truyện 1 chữ (血) cũng dễ là danh từ thường
/** liên từ / động từ kết quả đứng trước A: A là một vế khác (堆积成山的, 和海量的) chứ không phải chủ sở hữu */
const JOIN = new Set(['有', '没有', '没', '拥有', '具有', '在', '从', '于', '成', '和', '与', '跟', '及', '或', '同', '变成', '化成', '化为', '成为']);
/** B là định ngữ của cụm dài hơn (我们邵家唯一的…): không đảo */
const MODIFIER = new Set(['唯一', '所有', '一切', '全部', '第一', '最', '那', '这', '一', '老', '小', '大', '其', '各', '每', '某']);
/** 是/为 + A 的 B: A thường là tính chất (是医生的乘客 = hành khách là bác sĩ), không phải chủ sở hữu */
const COPULA = new Set(['是', '为', '乃', '就是', '都是', '也是', '便是']);
const SURNAMES = [...'王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤楚萧叶柳慕云凌秦苏'];
// chữ đơn nhiều nghĩa (能 trong 能力, 对 trong 对手…) chỉ tính khi đứng riêng; phó từ / trợ từ rõ nghĩa thì tính cả khi đầu cụm
const AFTER_NP = /^(?:[也都就还又才却便不没了着过很太更最啊吧呢吗嘛呀]|(?:是|在|有|被|把|和|与|能|要|可|会|对|向|从|到|给|让|正|将|已)$|似乎|仿佛|好像|竟然|居然|终于|突然|依然|仍然|始终|一直|立刻|马上|顿时|已经|正在|显得|变得|越来越|非常|十分|极其|实在|简直|确实|果然|其实)/;
const PARTICLE = /^[啊呀吧呢了吗嘛哦哈啦么也都就还又才却便是在有不没很]/; // B là trợ từ / phó từ: không phải danh từ được sở hữu
/** B gộp cả động từ / phương vị phía sau (身份是 "thân phận là", 命令下 "mệnh lệnh dưới"): không đảo */
const B_TAIL = /[是在有为下上中里]$/;
/** chức danh (Pronouns: 首领, 骑士, 队长…) thường là định ngữ của cụm dài (帮派首领的威严, 家族骑士身份): chỉ đảo khi đứng sau
 *  chữ chức năng (作为队长的职责, 这位队长的…) hoặc đầu vế */
const TITLE_BEFORE = /^(?:|作为|身为|当作|被|把|对|给|让|向|替|为|这位|那位|这名|那名|这个|那个|位|名)$|[了着过到]$/;

function reorderClause(line: string, c0: Tok[]): Tok[] {
  let c = c0;
  const s = (i: number) => (i >= 0 && i < c.length ? src(line, c[i]) : '');

  // 1. 当/在 … 的时候 -> khi …
  for (let k = 1; k < c.length && k <= 10; k++) {
    const t = s(k);
    // VietPhrase gộp sẵn (当他 "khi hắn" + 回来的时候 "trở về thời điểm"): đã có "khi" ở đầu thì bỏ đuôi "thời điểm"
    if (t.length > 2 && /时候$/.test(t) && /\s+thời điểm$/i.test(c[k][2])) {
      if (/^(?:当|每当|就在|正当)/.test(s(0)) && /^(?:khi|mỗi khi|ngay khi|đúng lúc)\b/i.test(c[0][2])) c = c.map((x, i) => (i === k ? re(x, x[2].replace(/\s+thời điểm$/i, '')) : x));
      break;
    }
    const timeTok = TIME.has(t) && (t !== '时候' || s(k - 1) === '的');
    if (!timeTok) continue;
    const drop = new Set([k]);
    if (t === '时候') drop.add(k - 1);
    const j = WHEN[s(0)] ? 0 : WHEN[s(1)] && k > 2 ? 1 : -1;
    if (j >= 0) {
      c = c.map((x, i) => (i === j ? re(x, WHEN[s(j)]) : x)).filter((_, i) => !drop.has(i));
    } else if (k >= 2 && isPerson(line, c[0])) {
      // không có 当/在: chỉ khi vế bắt đầu bằng chủ ngữ là người (他回来的时候); vế mở đầu bằng 可惜/因为/不过…
      // hoặc 的时候 là danh từ "lúc" (现在不是…的时候) thì đặt "khi" lên đầu sẽ sai
      const head = re(c[k], 'khi');
      c = [head, ...c.filter((_, i) => !drop.has(i))];
    }
    break;
  }

  // 2. 向/朝/往 X 走去 -> đi tới về phía X
  for (let i = 0; i + 2 < c.length; i++) {
    if (!TOWARD.has(s(i)) || !MOVE.test(s(i + 2))) continue;
    const v = c[i + 2];
    const vt = v[2].replace(/\s+(đến|tới|lại|đi|qua)$/i, '') || v[2]; // đi đến về phía -> đi về phía
    const toward = /^phía\b/i.test(c[i + 1][2]) ? 'về' : 'về phía'; // 向东方 "phía đông": không thành "về phía phía đông"
    c = [...c.slice(0, i), re(v, vt), re(c[i], toward), c[i + 1], ...c.slice(i + 3)];
    break;
  }

  // 3. A 比 X (还/更) Y -> A (còn/càng) Y hơn X (Y là từ cuối vế, hoặc theo sau là 多了/得多/一些…)
  for (let i = 1; i + 2 < c.length; i++) {
    if (s(i) !== '比' || s(i - 1) === '阿' || s(i - 1).endsWith('占') || s(i - 1) === s(i + 1)) continue; // 一个比一个 (cái sau hơn cái trước): giữ nguyên // 阿比 là tên người (A Bỉ) bị tách, không phải so sánh
    const adv = STILL.has(s(i + 2)) ? 1 : 0;
    const y = i + 2 + adv;
    // X / Y có số (比几十年前, 占比1%) hoặc Y là "bao nhiêu" (差多少): không phải mẫu so sánh đơn giản
    if (/[0-9０-９%％]/.test(s(i + 1) + s(y) + c[i + 1][2] + (c[y]?.[2] ?? '')) || s(y).includes('多少')) continue;
    if (y >= c.length || /^[不无没难]/.test(s(y)) || s(y).includes('了') || s(y).length > 3) continue;
    if (y + 1 < c.length && !MORE.has(s(y + 1))) continue;
    const advTok = adv ? [c[i + 2]] : [];
    const hon = /\bhơn\b/.test(c[y][2]) ? '' : 'hơn'; // 更快 = "nhanh hơn": không thêm "hơn" lần nữa
    c = [...c.slice(0, i), ...advTok, c[y], re(c[i], hon), c[i + 1], ...c.slice(y + 1)];
    break;
  }

  // 4. 在/从/进入 X 里 -> ở trong X / từ trong X / đi vào X
  for (let i = 0; i < c.length; i++) {
    const trig = s(i);
    const kind = AT.has(trig) ? 'at' : FROM.has(trig) ? 'from' : INTO.test(trig) ? 'into' : '';
    if (!kind) continue;
    let l = -1;
    for (let k = i + 2; k < c.length && k <= i + 5; k++) {
      const t = s(k);
      if (AT.has(t) || FROM.has(t) || TOWARD.has(t)) break;
      if (LOC[t] || (t.length >= 2 && LOC_TAIL.test(t) && !TEMPORAL.test(t) && PREP_TEXT.test(c[k][2]))) {
        l = k;
        break;
      }
    }
    if (l < 0 || c[l][3] === 'name' || c[l][3] === 'story') continue;
    // 在赵天行也脱离队伍后: X dài là cả một mệnh đề, 后/前 là "sau khi / trước khi" chứ không phải nơi chốn
    if ((s(l) === '后' || s(l) === '前') && l - i > 2) continue;
    // 在不到一天之内, 进入200米内: X là phủ định / số lượng, không phải nơi chốn
    if (/^[不没未]/.test(s(i + 1)) || c.slice(i + 1, l).some((x) => /[0-9０-９一二三四五六七八九十百千万]/.test(src(line, x)) && x[3] !== 'name' && x[3] !== 'story')) continue;
    const lt = s(l);
    const pure = LOC[lt];
    const prep = pure ? pure[0] : c[l][2];
    // 从阿岚的口中 -> từ trong miệng A Lam: bỏ 的 cuối cụm X
    const mid = c.slice(i + 1, l).filter((x, k, arr) => !(k === arr.length - 1 && src(line, x) === '的' && arr.length > 1));
    if (kind === 'into') {
      // vào X: chỉ bỏ 里/中/内 (đi vào trong phòng -> đi vào phòng), không đổi chỗ gì
      if (pure && pure[0] === 'trong') c = [...c.slice(0, l), ...c.slice(l + 1)];
      else continue;
    } else {
      const head = kind === 'at' ? (pure && !pure[1] ? '' : 'ở') : 'từ';
      c = [...c.slice(0, i), re(c[i], head), re(c[l], prep), ...mid, ...c.slice(l + 1)];
    }
    i = l;
  }

  // 5. A 的 B: A là người (đại từ/tên) -> B của A; (很…) A 的 B -> B (rất) A; 这样的 B -> B như vậy
  for (let i = 1; i + 1 < c.length; i++) {
    if (s(i) !== '的') continue;
    const b = c[i + 1];
    const bs = src(line, b);
    if (bs === '的' || TIME.has(bs) || LIKE_TAIL.has(bs) || PARTICLE.test(bs)) continue;
    const a = c[i - 1];
    // họ một chữ tách khỏi tên (邵 + 华阳): gộp vào chủ sở hữu
    const sur = i >= 2 && a[3] === 'name' && SURNAMES.includes(s(i - 2)) ? 1 : 0;
    const before = s(i - 2 - sur);
    const pron = PRONOUNS.has(src(line, a)) || a[3] === 'story';
    // B phải là cả cụm danh từ: sau B là hết vế, hoặc phó từ / trợ từ / động từ hay gặp sau chủ ngữ (也, 都, 却, 似乎…);
    // sau B còn một danh từ (生存的困境, 专业能力) thì B chỉ là định ngữ, đảo sẽ sai
    const endsNp = i + 2 >= c.length || AFTER_NP.test(s(i + 2));
    const as = src(line, a);
    const title = a[3] === 'pronoun' && !PRONOUNS.has(as);
    const okA =
      isPerson(line, a) &&
      !(title && !TITLE_BEFORE.test(before)) &&
      !(as === '自己' && PRONOUNS.has(before)) && // 他自己的 X: đại từ + 自己 là một chủ sở hữu, không tách
      // 阿克叔叔的 / 游侠塞尔的 / 玛+格尔达的: tên + chức danh, hoặc tên bị tách (chữ phiên âm đơn đứng trước) là một cụm
      !(i - 2 - sur >= 0 && !sur && (['name', 'story', 'pronoun'].includes(c[i - 2][3]) || (c[i - 2][3] === 'phienam' && a[3] === 'name')));
    if (endsNp && okA && !isPerson(line, b) && !MODIFIER.has(bs) && !(bs.length >= 2 && B_TAIL.test(bs)) && !JOIN.has(before) && (pron || !COPULA.has(before))) {
      const owner = c.slice(i - 1 - sur, i).map((x) => (src(line, x) === '自己' ? re(x, 'mình') : x)); // của tự mình -> của mình
      c = [...c.slice(0, i - 1 - sur), b, re(c[i], 'của'), ...owner, ...c.slice(i + 2)];
      i++;
    } else if (endsNp && i >= 2 && DEGREE.has(s(i - 2)) && !/得$/.test(s(i - 3))) { // 打得很激烈的: bổ ngữ của động từ, không đảo // 非常聪明的避开 (的 làm trạng ngữ + động từ) không đảo
      // 最 (nhất) đứng sau tính từ: 最负盛名的富豪 -> phú hào nổi tiếng nhất
      // 最 / 如此 / 这么 / 那么 đứng sau: phú hào nổi tiếng nhất, người cuồng như thế
      c = ['最', '如此', '这么', '那么'].includes(s(i - 2)) ? [...c.slice(0, i - 2), b, a, c[i - 2], re(c[i], ''), ...c.slice(i + 2)] : [...c.slice(0, i - 2), b, c[i - 2], a, re(c[i], ''), ...c.slice(i + 2)];
      i++;
    } else if (endsNp && SUCH.has(s(i - 1))) {
      c = [...c.slice(0, i - 1), b, a, re(c[i], ''), ...c.slice(i + 2)];
      i++;
    }
  }

  // 6. 像 X 一样 -> giống như X
  for (let k = 2; k < c.length; k++) {
    if (!LIKE_TAIL.has(s(k))) continue;
    let j = -1;
    for (let m = k - 2; m >= 0 && m >= k - 5; m--) if (LIKE.has(s(m))) j = m;
    if (j < 0) continue;
    const lk = s(j) === '像' || s(j) === '就像' ? re(c[j], s(j) === '就像' ? 'giống hệt như' : 'giống như') : c[j];
    c = c.map((x, i) => (i === j ? lk : i === k ? re(x, '') : x));
    break;
  }
  return c;
}
