// 音乐库「专辑」：资料库里的歌按专辑归类——我喜欢的音乐、我自建的歌单、收藏的歌单。
// 收藏歌单只存卡片元数据，曲目要现拉，这里用 mock 宿主验证它只拉一次、失败不影响其他来源。
import assert from "node:assert/strict";
import test from "node:test";
import { json, runtime } from "./runtime.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const STORAGE_KEY = "localPlaylists";
const SAVED_KEY = "savedPlaylists";
const LIKED_ID = "local-liked";

const track = (id, overrides = {}) => ({
  id: String(id),
  name: `歌曲${id}`,
  artists: [{ id: "7", name: "歌手" }],
  album: { id: "8", name: "专辑", imageUrl: "https://p1.music.126.net/cover.jpg" },
  duration: 200000,
  ...overrides,
});

const likedState = (tracks, extra = []) => ({
  next: 2,
  items: [
    { id: LIKED_ID, name: "", createdAt: 0, updatedAt: 0, fixed: true, tracks },
    ...extra,
  ],
});

const savedState = (items) => ({ items });

const song = (id, albumId, albumName = `专辑${albumId}`) => ({
  id: String(id),
  name: `歌曲${id}`,
  dt: 200000,
  ar: [{ id: "7", name: "歌手" }],
  al: { id: String(albumId), name: albumName, picUrl: "http://p1.music.126.net/cover.jpg" },
});

const playlistResponse = (id, songs) => json({
  code: 200,
  playlist: {
    id: String(id),
    name: `歌单${id}`,
    trackCount: songs.length,
    trackIds: songs.map((item) => ({ id: item.id })),
    tracks: songs,
  },
});

test("空资料库：没有专辑，只读不写盘", async () => {
  const r = await runtime();
  assert.deepEqual(plain(await r.plugin.savedAlbums({})), []);
  assert.equal(r.store.has(STORAGE_KEY), false);
  assert.equal(r.requests.length, 0);
});

test("喜欢的歌与自建歌单一起归类，同一张专辑只出一张", async () => {
  const r = await runtime({
    storage: {
      [STORAGE_KEY]: likedState(
        [
          track(1),
          track(2),
          track(3, { album: { id: "9", name: "另一张" } }),
          // 没有专辑信息（例如播客/单曲）的曲目不参与归类。
          track(4, { album: {} }),
        ],
        [{
          id: "local-1",
          name: "自建一",
          createdAt: 1,
          updatedAt: 1,
          fixed: false,
          tracks: [
            track(5),
            track(6, { album: { id: "10", name: "自建专辑" } }),
          ],
        }],
      ),
    },
  });

  const albums = plain(await r.plugin.savedAlbums({}));
  assert.deepEqual(
    albums.map((album) => album.id),
    ["8", "9", "10"],
  );
  assert.deepEqual(
    albums.map((album) => album.trackCount),
    [3, 1, 1],
    "同一张专辑（喜欢的歌 + 自建歌单）合并计数",
  );
  assert.deepEqual(albums[0].artists, [{ id: "7", name: "歌手" }]);
  assert.equal(albums[0].imageUrl, "https://p1.music.126.net/cover.jpg");
});

test("收藏的歌单：曲目现拉一次，专辑并进来；同一张专辑不重复", async () => {
  const r = await runtime({
    storage: {
      [STORAGE_KEY]: likedState([track(1)]),
      [SAVED_KEY]: savedState([{ id: "123", name: "收藏歌单", trackCount: 3, savedAt: 10 }]),
    },
  });
  r.route("/eapi/v6/playlist/detail", () => playlistResponse("123", [
    song(11, 8), // 与喜欢的歌同一张专辑
    song(12, 20),
    song(13, 21),
  ]));

  const albums = plain(await r.plugin.savedAlbums({}));
  assert.deepEqual(albums.map((album) => [album.id, album.trackCount]), [
    ["8", 2],
    ["20", 1],
    ["21", 1],
  ]);
  // 第二次取（宿主分页）直接走缓存，不再请求。
  const calls = r.requests.length;
  assert.deepEqual(plain(await r.plugin.savedAlbums({ offset: 0 })).map((album) => album.id), ["8", "20", "21"]);
  assert.equal(r.requests.length, calls, "收藏歌单只拉一次");
});

test("收藏歌单增删后，专辑快照立刻更新，不等 15 秒过期", async () => {
  const r = await runtime({
    storage: {
      [STORAGE_KEY]: likedState([track(1)]),
    },
  });
  r.route("/eapi/v6/playlist/detail", () => playlistResponse("123", [song(11, 20)]));

  assert.deepEqual(plain(await r.plugin.savedAlbums({})).map((album) => album.id), ["8"]);
  await r.plugin.savePlaylist({ id: "123", on: true });
  assert.deepEqual(plain(await r.plugin.savedAlbums({})).map((album) => album.id), ["8", "20"]);
  await r.plugin.savePlaylist({ id: "123", on: false });
  assert.deepEqual(plain(await r.plugin.savedAlbums({})).map((album) => album.id), ["8"]);
});

test("收藏歌单拉取失败：不影响喜欢的歌与自建歌单", async () => {
  const r = await runtime({
    storage: {
      [STORAGE_KEY]: likedState([track(1)]),
      [SAVED_KEY]: savedState([{ id: "123", name: "收藏歌单", trackCount: 1, savedAt: 10 }]),
    },
  });
  r.route("/eapi/v6/playlist/detail", () => json({ code: 400, message: "no" }));

  const albums = plain(await r.plugin.savedAlbums({}));
  assert.deepEqual(albums.map((album) => album.id), ["8"]);
});

test("设置「专辑页只包含我的歌单」：不拉收藏歌单，也不列它们的专辑", async () => {
  const r = await runtime({
    settings: { mineOnly: "true" },
    storage: {
      [STORAGE_KEY]: likedState([track(1)]),
      [SAVED_KEY]: savedState([{ id: "123", name: "收藏歌单", trackCount: 1, savedAt: 10 }]),
    },
  });
  r.route("/eapi/v6/playlist/detail", () => playlistResponse("123", [song(11, 20)]));

  const albums = plain(await r.plugin.savedAlbums({}));
  assert.deepEqual(albums.map((album) => album.id), ["8"]);
  assert.equal(r.requests.length, 0, "只包含我的歌单时不应该去拉收藏歌单");
});

test("切换设置立刻生效，切回来后不用重新拉收藏歌单", async () => {
  const r = await runtime({
    storage: {
      [STORAGE_KEY]: likedState([track(1)]),
      [SAVED_KEY]: savedState([{ id: "123", name: "收藏歌单", trackCount: 1, savedAt: 10 }]),
    },
  });
  r.route("/eapi/v6/playlist/detail", () => playlistResponse("123", [song(11, 20)]));

  assert.deepEqual(plain(await r.plugin.savedAlbums({})).map((album) => album.id), ["8", "20"]);
  const calls = r.requests.length;

  r.state.settings.mineOnly = "true";
  assert.deepEqual(plain(await r.plugin.savedAlbums({})).map((album) => album.id), ["8"]);

  r.state.settings.mineOnly = "";
  assert.deepEqual(plain(await r.plugin.savedAlbums({})).map((album) => album.id), ["8", "20"]);
  assert.equal(r.requests.length, calls, "收藏歌单的曲目已经缓存，不再请求");
});

test("分页：每页 50 张，offset 归一，越界返回空", async () => {
  const tracks = Array.from({ length: 51 }, (_, index) =>
    track(index + 1, { album: { id: String(100 + index), name: `专辑${index}` } }));
  const r = await runtime({ storage: { [STORAGE_KEY]: likedState(tracks) } });

  const first = plain(await r.plugin.savedAlbums({ offset: 0 }));
  assert.equal(first.length, 50);
  assert.equal(first[0].id, "100");

  const second = plain(await r.plugin.savedAlbums({ offset: 50 }));
  assert.deepEqual(second.map((album) => album.id), ["150"]);
  assert.deepEqual(plain(await r.plugin.savedAlbums({ offset: 100 })), []);
  assert.equal(plain(await r.plugin.savedAlbums({ offset: -1 })).length, 50);
  assert.equal(plain(await r.plugin.savedAlbums({ offset: "abc" })).length, 50);
});
