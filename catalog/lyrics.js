// 歌词去噪与内建兜底。
//
// 网易云对纯音乐 / 无版权曲目会返回「纯音乐，请欣赏」这类提示语，或者只给时间轴
// 不给正文；把提示语当歌词显示对用户没有意义。这里做两件事：
//   1. 识别占位语与无效歌词；
//   2. 网易云歌词不可用时，用同一首歌在酷我的歌词兜底——严格匹配，宁可没有也不贴错歌。
//
// 外部歌词库（LRCLIB / 酷狗）不在这一版范围内，留待后续单独评估。
import { findKuwoTrack, ridOf } from "../gateway/sources/kuwo-search.js";
import { kuwoLyrics, kuwoTrackId } from "./kuwo.js";

// 占位提示语的常见形态；只有正文极少时才判定为占位，避免误伤真歌词。
const PLACEHOLDER = /^(暂无歌词|无歌词|纯音乐[，,]?\s*请欣赏|该歌曲暂无歌词|此歌曲为纯音乐[，,]?\s*请欣赏)$/;
const STAMP = /\[\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?\]/;
// 兜底整条链路（搜索 + 取歌词）的预算，别让歌词页比播放页还慢。
const FALLBACK_BUDGET_MS = 6000;
// 同一首歌反复打开歌词页时不重复搜索；命中与未命中都缓存。
const FALLBACK_TTL_MS = 10 * 60 * 1000;
const FALLBACK_LIMIT = 128;
const fallbackCache = new Map();

// 逐字歌词（yrc）解析：行头是 [行起点ms,行时长ms]，字级标签是 (字起点,字时长,未知)。
// 产出宿主 Lyrics.lines 结构；同一起点的多段合并，没有字级标签的行退化为行级时间。
const YRC_LINE = /^\[(\d+),(\d+)\](.*)$/;
const YRC_WORD = /\((\d+),(\d+),\d+\)/g;
const YRC_LEADING_TAGS = /^(?:\[[^\]]*\]|\(\d+,\d+,\d+\))+/;
const LRC_LINE = /^\[(\d+):(\d+)(?:[.:](\d+))?\](.*)$/;
const TRANSLATION_TOLERANCE_MS = 800;

function parseLrcCues(text) {
  const cues = new Map();
  for (const raw of String(text || "").split("\n")) {
    const match = LRC_LINE.exec(raw.trim());
    if (!match) continue;
    const [, minutes, seconds, fraction = "0", body] = match;
    if (!body.trim()) continue;
    const at = Number(minutes) * 60000 + Number(seconds) * 1000
      + Number(fraction.padEnd(3, "0").slice(0, 3));
    if (!cues.has(at)) cues.set(at, { at, text: body });
  }
  return [...cues.values()].sort((left, right) => left.at - right.at);
}

function cueTranslation(cues, start, end) {
  let best = null;
  let distance = TRANSLATION_TOLERANCE_MS;
  for (const cue of cues) {
    const gap = Math.abs(cue.at - start);
    if (gap <= distance) {
      distance = gap;
      best = cue;
    }
  }
  if (best) return best.text;
  const inside = cues.find((cue) => cue.at > start && cue.at < end);
  return inside ? inside.text : "";
}

export function parseYrc(yrc, translationLrc = "") {
  const cues = parseLrcCues(translationLrc);
  const lines = [];
  const byStart = new Map();
  for (const raw of String(yrc || "").split("\n")) {
    const match = YRC_LINE.exec(raw.trim());
    if (!match) continue;
    const start = Number(match[1]);
    const end = start + Number(match[2]);
    const content = match[3];
    const words = [];
    const tags = [...content.matchAll(YRC_WORD)];
    for (let index = 0; index < tags.length; index += 1) {
      const tag = tags[index];
      const body = content.slice(tag.index + tag[0].length, tags[index + 1]?.index ?? content.length);
      if (!body) continue;
      const wordStart = Number(tag[1]);
      words.push({ start: wordStart, end: wordStart + Number(tag[2]), text: body });
    }
    // 有合法字级标签时正文由 words 拼回；没有时清理行内残留标签，保留真实括号文本。
    const body = words.length
      ? words.map((word) => word.text).join("")
      : content.replace(YRC_LEADING_TAGS, "");
    if (!body.trim()) continue;
    const line = { start, end, text: body };
    const translation = cueTranslation(cues, start, end);
    if (translation) line.translation = translation;
    if (words.length) line.words = words;
    const existing = byStart.get(start);
    if (existing) {
      existing.text += body;
      if (words.length) existing.words = [...(existing.words || []), ...words];
      existing.end = Math.max(existing.end, end);
      continue;
    }
    byStart.set(start, line);
    lines.push(line);
  }
  lines.sort((left, right) => left.start - right.start);
  return lines.length ? lines : undefined;
}

/** 去掉时间轴后的正文行，空行不计。 */
export function lyricBody(lrc) {
  return String(lrc ?? "")
    .split("\n")
    .map((line) => line.replace(/\[[^\]]*\]/g, "").trim())
    .filter(Boolean);
}

/** 空歌词，或「纯音乐，请欣赏」这类占位提示语：对用户没有意义。 */
export function isPlaceholder(lrc) {
  const body = lyricBody(lrc);
  if (!body.length) return true;
  return body.length <= 2 && PLACEHOLDER.test(body.join(""));
}

/** 值得直接交给宿主的歌词：有有效时间轴、正文至少两行、且不是占位语。 */
export function isUsable(lrc) {
  const source = String(lrc ?? "");
  if (!STAMP.test(source)) return false;
  if (isPlaceholder(source)) return false;
  return lyricBody(source).length >= 2;
}

const cacheKey = (track) => `${track?.id || ""}|${track?.name || ""}|${track?.duration || 0}`;

function cachedFallback(key) {
  const hit = fallbackCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > FALLBACK_TTL_MS) {
    fallbackCache.delete(key);
    return undefined;
  }
  return hit.lyric;
}

function rememberFallback(key, lyric) {
  fallbackCache.delete(key);
  fallbackCache.set(key, { at: Date.now(), lyric });
  while (fallbackCache.size > FALLBACK_LIMIT) fallbackCache.delete(fallbackCache.keys().next().value);
  return lyric;
}

/**
 * 用网易云曲目的元数据去酷我找同一首，取它的歌词。
 * 匹配不到、请求失败一律返回 null——兜底失败绝不能影响主歌词链路。
 */
export async function kuwoFallback(track) {
  if (!track?.name) return null;
  const key = cacheKey(track);
  const cached = cachedFallback(key);
  if (cached !== undefined) return cached;
  const deadline = Date.now() + FALLBACK_BUDGET_MS;
  let row = null;
  try {
    row = await findKuwoTrack(track, { deadline });
  } catch (error) {
    // 失败不写缓存：网络抖动不该让这首歌十分钟内都拿不到歌词。
    console.warn("[switch] lyric fallback search failed:", error?.message || error);
    return null;
  }
  const rid = row ? ridOf(row) : "";
  if (!rid) return rememberFallback(key, null);
  const lyric = await kuwoLyrics(kuwoTrackId(rid));
  return rememberFallback(key, lyric?.lrc ? lyric : null);
}
