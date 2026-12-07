// 歌词去噪与内建兜底：占位语不能当歌词显示；网易云没有时用酷我同一首歌补。
// 全部离线，酷我搜索/歌词与 eapi 都是 mock。
import assert from "node:assert/strict";
import test from "node:test";
import { json, runtime, status } from "./runtime.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));

function eapi(r, path, reply) {
  r.route(`/eapi${path}`, (request) => (
    typeof reply === "function" ? reply(request) : json(reply)
  ));
  return r;
}

const rawSong = (overrides = {}) => ({
  id: 186016,
  name: "晴天",
  dt: 269000,
  ar: [{ id: 6452, name: "周杰伦" }],
  al: { id: 18905, name: "叶惠美", artists: [{ id: 6452, name: "周杰伦" }] },
  ...overrides,
});

const KUWO_ROW = {
  SONGNAME: "晴天",
  ARTIST: "周杰伦",
  ALBUM: "叶惠美",
  ALBUMID: "18905",
  DURATION: "269",
  MUSICRID: "MUSIC_777",
  ONLINE: "1",
};

const KUWO_LRC = [
  { lineLyric: "晴天 - 周杰伦", time: "0.0" },
  { lineLyric: "故事的小黄花", time: "12.34" },
];
const KUWO_EXPECTED = "[00:00.00]晴天 - 周杰伦\n[00:12.34]故事的小黄花";
const PLACEHOLDER_LRC = "[00:00.00]纯音乐，请欣赏";
const GOOD_LRC = "[00:01.00]晴天\n[00:02.00]故事的小黄花";

function stubSearch(r, reply) {
  r.route("search.kuwo.cn", typeof reply === "function" ? reply : () => json(reply ?? { TOTAL: "1", abslist: [KUWO_ROW] }));
  return r;
}

function stubLyric(r, lrclist = KUWO_LRC) {
  r.route("m.kuwo.cn/newh5/singles/songinfoandlrc", () => json({ data: { lrclist } }));
  return r;
}

async function lyricsModule() {
  return runtime({ entry: "catalog/lyrics.js" });
}

const searched = (r) => r.requests.filter((request) => request.url.includes("search.kuwo.cn")).length;

test("占位语与无效歌词的判定", async () => {
  const { plugin: m } = await lyricsModule();

  assert.equal(m.isPlaceholder(""), true);
  assert.equal(m.isPlaceholder(PLACEHOLDER_LRC), true);
  assert.equal(m.isPlaceholder("[00:00.00]暂无歌词"), true);
  assert.equal(m.isPlaceholder("[00:00.00]Pure music, enjoy"), false);
  assert.equal(m.isPlaceholder(GOOD_LRC), false);

  assert.equal(m.isUsable(GOOD_LRC), true);
  // 只有一行正文不算可用歌词。
  assert.equal(m.isUsable("[00:01.00]晴天"), false);
  // 没有时间轴的纯文本不算可用歌词。
  assert.equal(m.isUsable("晴天\n故事的小黄花"), false);
  assert.equal(m.isUsable(PLACEHOLDER_LRC), false);
  assert.equal(m.isUsable(""), false);
});

test("网易云歌词可用时原样返回，不做任何兜底请求", async () => {
  const r = await runtime();
  eapi(r, "/song/lyric", { code: 200, lrc: { lyric: GOOD_LRC }, tlyric: { lyric: "[00:01.00]Sunny day" } });
  stubSearch(r);
  stubLyric(r);

  const before = r.requests.length;
  const result = await r.plugin.lyrics({ id: 186016 });
  assert.deepEqual(plain(result), { lrc: GOOD_LRC, translation: "[00:01.00]Sunny day" });

  const made = r.requests.slice(before);
  assert.equal(made.length, 1, "只应有 eapi 歌词请求");
  assert.ok(made[0].url.includes("/eapi/song/lyric"));
});

test("网易云只给占位语时，用酷我同一首歌的歌词兜底", async () => {
  const r = await runtime();
  eapi(r, "/song/lyric", { code: 200, lrc: { lyric: PLACEHOLDER_LRC } });
  eapi(r, "/v3/song/detail", { code: 200, songs: [rawSong()] });
  stubSearch(r);
  stubLyric(r);

  const result = await r.plugin.lyrics({ id: 186016 });
  assert.deepEqual(plain(result), { lrc: KUWO_EXPECTED, translation: "" });
});

test("占位语且酷我也对不上时返回空歌词，不把提示语给用户", async () => {
  const r = await runtime();
  eapi(r, "/song/lyric", { code: 200, lrc: { lyric: PLACEHOLDER_LRC } });
  eapi(r, "/v3/song/detail", { code: 200, songs: [rawSong()] });
  // 酷我搜到的不是同一首歌，严格匹配必须拒绝。
  stubSearch(r, { TOTAL: "1", abslist: [{ ...KUWO_ROW, SONGNAME: "晴天（Live版）", DURATION: "300" }] });

  const result = await r.plugin.lyrics({ id: 186016 });
  assert.deepEqual(plain(result), { lrc: "", translation: "" });
});

test("已有元数据缓存时兜底不再请求详情", async () => {
  const r = await runtime();
  eapi(r, "/cloudsearch/pc", { code: 200, result: { songs: [rawSong()], songCount: 1 } });
  eapi(r, "/song/lyric", { code: 200, lrc: { lyric: PLACEHOLDER_LRC } });
  stubSearch(r);
  stubLyric(r);

  // 一次搜索把曲目元数据写进 models 的缓存。
  await r.plugin.search({ query: "晴天", kind: "tracks", offset: 0 });
  const before = r.requests.length;
  const result = await r.plugin.lyrics({ id: 186016 });

  assert.deepEqual(plain(result), { lrc: KUWO_EXPECTED, translation: "" });
  const made = r.requests.slice(before).map((request) => request.url);
  assert.ok(!made.some((url) => url.includes("/eapi/v3/song/detail")), "命中缓存时不应再查详情");
});

test("兜底结果按曲目缓存，反复打开歌词页只搜索一次", async () => {
  const r = await runtime();
  eapi(r, "/song/lyric", { code: 200, lrc: { lyric: PLACEHOLDER_LRC } });
  eapi(r, "/v3/song/detail", { code: 200, songs: [rawSong()] });
  stubSearch(r);
  stubLyric(r);

  await r.plugin.lyrics({ id: 186016 });
  const afterFirst = searched(r);
  await r.plugin.lyrics({ id: 186016 });
  assert.equal(searched(r), afterFirst, "第二次打开不应再搜索酷我");
});

test("酷我搜索失败时兜底静默降级，不影响歌词接口", async () => {
  const r = await runtime();
  eapi(r, "/song/lyric", { code: 200, lrc: { lyric: PLACEHOLDER_LRC } });
  eapi(r, "/v3/song/detail", { code: 200, songs: [rawSong()] });
  stubSearch(r, () => status(500));

  const result = await r.plugin.lyrics({ id: 186016 });
  assert.deepEqual(plain(result), { lrc: "", translation: "" });
});

test("详情查询失败时也不影响歌词接口", async () => {
  const r = await runtime();
  eapi(r, "/song/lyric", { code: 200, lrc: { lyric: PLACEHOLDER_LRC } });
  eapi(r, "/v3/song/detail", () => status(500));
  stubSearch(r);
  stubLyric(r);

  const result = await r.plugin.lyrics({ id: 186016 });
  assert.deepEqual(plain(result), { lrc: "", translation: "" });
});
