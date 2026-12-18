// 酷我「能播但不是这首歌」：mobi 会把无版权曲目换成约 11 秒广告，波点会给 120 秒试听。
// 两者都必须在网关里判失败，而不是把片段交给播放器。
import assert from "node:assert/strict";
import test from "node:test";
import { json, runtime, text } from "./runtime.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));

const TRACK = {
  id: "526470317",
  name: "黑夜问白天",
  artists: [{ id: "1", name: "林俊杰" }],
  duration: 292000,
  album: { id: "", name: "" },
};

const AD_REPLY = [
  "format=mp3",
  "bitrate=1",
  "url=http://kw-bj.kuwo.cn/lx/ad.mp3",
  "sig=1",
  "rid=260839262",
  "",
].join("\r\n");

test("mobi 解析：资源 rid 被换成广告时判失败", async () => {
  const r = await runtime({ entry: "gateway/sources/kuwo-mobi.js" });
  assert.deepEqual(plain(r.plugin.readMobiReply(AD_REPLY, TRACK.id)), {
    ok: false,
    reason: "substituted:260839262",
  });
});

test("mobi 解析：正常响应的 rid 与码率保持原值", async () => {
  const r = await runtime({ entry: "gateway/sources/kuwo-mobi.js" });
  const body = "bitrate=128\r\nurl=http://kw-bj.kuwo.cn/song.mp3\r\nrid=526468335\r\n";
  assert.deepEqual(plain(r.plugin.readMobiReply(body, "526468335")), {
    ok: true,
    url: "https://kw-bj.kuwo.cn/song.mp3",
    bitRate: 128,
  });
});

test("片段判定：11 秒广告和 120 秒试听算片段，跨平台长度差异不算", async () => {
  const r = await runtime({ entry: "gateway/sources/preview.js" });
  // mobi 广告：185KB @ 128kbps ≈ 11.6s
  assert.equal(r.plugin.looksLikePreview(185336, 128, 292000), true);
  // 波点试听：4.58MB @ 320kbps = 120s，曲目 292s
  assert.equal(r.plugin.looksLikePreview(Math.round(4.58 * 1024 ** 2), 320, 292000), true);
  // 同一首歌两个平台的版本长度不同：波点 200s / 网易云 253s，是完整资源
  assert.equal(r.plugin.looksLikePreview(Math.round(7.63 * 1024 ** 2), 320, 253000), false);
  // 30 秒的短曲目，大小与时长对得上，不判片段
  assert.equal(r.plugin.looksLikePreview(480000, 128, 30000), false);
  // 无损 FLAC 标称 2000kbps 但实际平均码率低得多：有接口 duration 时按真实时长判，
  // 不能按标称码率把完整 FLAC 误杀成 120 秒试听。
  assert.equal(r.plugin.looksLikePreview(33389527, 2000, 322000, 322), false);
  assert.equal(r.plugin.looksLikePreview(22585832, 2000, 292000, 120), true);
});

test("网关：波点只给试听、mobi 只给广告时整条链判失败", async () => {
  const r = await runtime({ entry: "gateway/index.js", settings: { disableGdstudio: "true" } });
  r.route("search.kuwo.cn", () => json({
    PN: "0",
    RN: "50",
    SHOW: "1",
    TOTAL: "1",
    abslist: [{ SONGNAME: TRACK.name, ARTIST: "林俊杰", DURATION: "292", MUSICRID: "MUSIC_526470317" }],
  }));
  r.route("bd-api.kuwo.cn/api/service/advert/watch", () => json({ code: 200 }));
  r.route("bd-api.kuwo.cn/api/play/music/v2/audioUrl", () => json({
    code: 200,
    data: {
      audioUrl: "https://bd-bj.kuwo.cn/preview.mp3",
      audioHttpsUrl: "https://bd-bj.kuwo.cn/preview.mp3",
      bitrate: 320,
      size: "4.58Mb",
    },
  }));
  r.route("mobi.kuwo.cn", () => text(AD_REPLY));

  await assert.rejects(
    () => r.plugin.resolveStream({ track: TRACK, quality: "high" }),
    (error) => error?.code === "unavailable",
  );
});
