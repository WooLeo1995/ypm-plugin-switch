# 架构

本插件把「曲库」和「音源」拆开：

- **曲库**（搜索、首页、歌手、专辑、歌单、歌词）以网易云客户端的匿名 eapi 接口为主。
  不需要登录，也不保存任何凭据。歌曲搜索在网易云没有匹配结果时，由酷我搜索兜底
  （结果 id 形如 `kw:<rid>`）；歌手页还会用 QQ 音乐的匿名专辑列表补上网易云缺失的
  专辑（专辑 id 形如 `qq-album:<mid>`，曲目 id 形如 `qq:<songmid>`）。播放都仍走音源网关。
- **音源**（`stream()` 返回的音频直链）由一个网关解析。网关按顺序尝试多个互不相关的
  第三方音源，逐个校验直链确实可播，任一环节失败就自动切到下一个。所有音源都免登录。

音源实现移植自

- [`TIMER-err/qplayer-netease-plugin`](https://github.com/TIMER-err/qplayer-netease-plugin)
  的 `src/unblock.js`（`gdstudio`、`bodian`、`kuwo` 三条链路）
- [`TIMER-err/qplayer-qqmusic-plugin`](https://github.com/TIMER-err/qplayer-qqmusic-plugin)
  的 `src/unblock.js`（更严格的版本限定语匹配、波点 / 酷我 / GDStudio 搜索链路）

两者的第三方音源集合相同，本插件把「按 ID 取址」和「按关键词搜索匹配」两类链路都收进
网关，并按可用性排序。

## 目录

```
plugin.json                插件清单与网络权限
index.js                   宿主导出入口（只做转发与菜单）
i18n.js                    host.t 包装
catalog/                   网易云匿名曲库 + 酷我 / QQ 专辑补全 + 本地歌单
  client.js                eapi 客户端（AES-128-ECB + MD5 摘要）
  models.js                Track / Album / Artist / Playlist 映射与元数据缓存
  library.js               search / home / browse / album / artist / playlist / lyrics
  kuwo.js                  酷我搜索兜底、kw:<rid> 映射与元数据快照
  qq.js                    QQ 匿名歌手专辑 / 专辑详情 / 歌词与 qq:<mid> 快照
  lyrics.js                歌词去噪 / 占位判定 / 酷我兜底 / YRC 逐字歌词解析
  playlists.js             免登录本地歌单：创建、改名、加歌、移歌、删除（host.storage）
gateway/                   音源网关
  index.js                 resolveStream：排序、预算、缓存、熔断、探测、回退
  registry.js              音源注册表与排序（读取设置）
  quality.js               宿主音质 → 各音源档位
  probe.js                 直链可用性探测（HEAD，必要时 Range GET）
  health.js                熔断与健康快照（host.storage 持久化）
  cache.js                 元数据 / 直链 / 失败短缓存
  match.js                 关键词搜索结果匹配（版本限定语 + 歌手 + 时长）
  selftest.js              逐个音源做端到端自检
  sources/
    http.js                统一的 fetch 辅助（超时、硬/软失败区分）
    gdstudio.js            按网易云 ID 取址
    gdstudio-search.js     按关键词搜索后取址
    kuwo-search.js         酷我搜索与匹配
    kuwo-bodian.js         酷我波点 audioUrl 接口
    kuwo-mobi.js           酷我移动 convert_url2 接口（响应要校验 rid / 码率）
    preview.js             片段识别：优先用接口时长，否则按大小与码率估时长，明显短于曲目就判失败
    kuwo-des.js            酷我移动接口的 DES 变种加密（移植自参考实现）
stream.js                  stream() 入口：补全曲目元数据后交给网关
test/                      离线测试（mock host + mock fetch）
scripts/live-check.mjs     实网冒烟脚本（手动运行）
```

## 宿主导出的函数

| 函数 | 说明 |
| --- | --- |
| `search({ query, kind, offset })` | `tracks` / `albums` / `artists` / `playlists` |
| `suggest({ query })` | 搜索联想 |
| `hotSearches()` | 热门搜索 |
| `home()` | 推荐歌单、推荐新歌（发现入口由 `browse` 的 filters 提供） |
| `browse({ page })` | `""`、`charts`、`top:<id>`、`new-albums`、`playlists:<分类>:<偏移>`、`sources`；filters 第一行是发现页导航，3.2+ 通过 Choice 进入自定义页面 |
| `album({ id })` / `artist({ id })` | 详情 |
| `playlist({ id })` | 详情；`local-<n>` 读本地歌单，数字编号读网易云歌单，并按本地收藏状态返回 `saved` |
| `playlists()` | 本地歌单列表（音乐库「歌单」页使用） |
| `createPlaylist({ name })` / `renamePlaylist({ id, name })` / `deletePlaylist({ id })` | 创建 / 改名 / 删除本地歌单 |
| `addToPlaylist({ id, trackIds })` / `removeFromPlaylist({ id, trackIds })` / `movePlaylistTrack({ id, from, to })` | 加歌 / 移歌 / 排序 |
| `liked({ offset })` | 「我喜欢的音乐」分页（每页 50，新→旧） |
| `isLiked({ ids })` | `{ id: boolean }`，决定爱心是否点亮 |
| `like({ id, on })` | 加入 / 移出「我喜欢的音乐」 |
| `savedAlbums({ offset })` | 音乐库「专辑」页：喜欢的歌、自建歌单、收藏歌单里的歌按 `album.id` 归类（每页 50） |
| `savePlaylist({ id, on })` | 收藏 / 取消收藏某个网易云歌单（只存卡片元数据） |
| `lyrics({ id })` | 原文 + 翻译 LRC；有逐字歌词（YRC）时附 `lines`（含 `words` 字级时间）；受 `hideLyricTranslation` 影响 |
| `stream({ id, quality })` | 网关解析出的 `AudioStream`；校验过的直链带 `expiresAt`（验证时间 + 2 分钟） |
| `trackMenu({ track })` / `menuAction({ id, track })` | 复制直链 / 检测音源 |
| `testConnection({ settings })` | 3.1.0+，使用传入的未保存设置逐个音源自检 |

**不导出** `account` / `signIn` / `signOut` / `recent` 等账号能力，安装后不会出现登录入口；
这里导出的 `liked` / `playlists` / `like` / `savedAlbums` 都是本地实现，不依赖任何账号——
`savedAlbums` 由喜欢的歌推导，不是账号里收藏的专辑（也不导出 `saveAlbum`）。

## 音乐库的「专辑」

没有账号，也就没有「收藏专辑」：`savedAlbums({ offset })` 把资料库里的歌按 `album.id` 归类后返回，
每张唱片给出 `id / name / imageUrl / artists / trackCount`。资料库有三个来源，按这个顺序合并、同一张专辑只留一张：

1. 「我喜欢的音乐」的曲目快照；
2. 自建歌单的曲目快照（按创建时间从新到旧）；
3. 收藏的网易云歌单：设置 `mineOnly` 为真时整支跳过（不拉取、也不列出）；否则只存了卡片元数据，
   曲目要现拉（`playlist({ id })`），所以按歌单缓存在 `catalog/albums.js`
   的进程内映射里，键是歌单 id、值是曲目数 + 专辑卡片；曲目数变了才重拉。第一次用到时最多等 8 秒
   （并发 3），没拉完的在后台继续，宿主下一次刷新资料库就能看到。
   合并结果按 15 秒快照返回：宿主会按 `offset` 连续取很多页，同一份顺序才不会重复或漏专辑。

曲目快照里的专辑没有艺人，用歌曲的艺人补；封面取歌曲快照里的专辑封面。专辑详情与曲目仍由 `album({ id })` 提供
（宿主打开专辑页时再拉，顺便补上发行日期），播放走网关。不导出 `saveAlbum`：专辑不可收藏，专辑页也就不会出现收藏按钮。

## 本地歌单

曲库来自网易云，但歌单写入没有账号可依赖，所以歌单完全存在插件自己的数据目录里：

- **存储**：`host.storage` 的 `localPlaylists` 键，结构为
  `{ next, items: [{ id: "local-<n>" | "local-liked", name, createdAt, updatedAt, fixed, tracks: [快照] }] }`。
  歌曲快照只保留 `id / name / artists / album / duration / url`（QQ 曲目另存 `recordingTitle` 完整录音标题供换源匹配），不存音频、不上传。
- **编号**：只接受 `local-<n>` 与内置的 `local-liked`；`playlist(id)` 按前缀路由，数字编号仍走网易云歌单详情。
- **我喜欢的音乐**：`local-liked` 是固定歌单（`fixed: true`），始终排在 `playlists()` 第一位，
  名称由文案 `我喜欢的音乐` 提供，不能改名 / 删除；`like` 加入时插到最前，`removeFromPlaylist`
  等价取消喜欢。爱心状态由 `isLiked` 批量返回，`liked()` 给音乐库和「喜欢的音乐」页分页。
- **上限**：最多 100 个自建歌单（固定的喜欢歌单不占额度）、单个歌单最多 2000 首、
  序列化总量约 6 MB，超出时给出明确错误。
- **去重**：同一首歌重复加入会被跳过；`removeFromPlaylist` 按歌曲 id 移除。
- **容错**：storage 内容损坏时按空歌单处理，不影响插件其他功能。
- **宿主交互**：歌曲右键「添加到歌单 → 新建歌单」需要同时导出 `addToPlaylist` 与
  `createPlaylist`；音乐库「歌单」页直接展示 `playlists()`；`playlist(id)` 返回带
  `tracks` 的歌单。播放本地歌单里的歌仍然走音源网关，不依赖歌单里的快照是否能联网刷新。
- **收藏歌单**：`savePlaylist` 把网易云歌单的卡片元数据（id / 名称 / 封面 / 作者 / 曲目数 /
  收藏时间）存在 `host.storage` 的 `savedPlaylists` 键，最多 500 个，不占自建歌单额度；
  `playlists()` 在自建歌单之后返回它们（`saved: true`、`mine: false`），打开时仍实时读取
  网易云歌单详情。3.1+ 宿主已有原生收藏按钮，3.2 会把歌单 id 传给 `trackMenu`，插件在
  `menuAction` 完成收藏后调用 `host.cache.invalidate(["playlist/<id>", "library/playlists"])`
  通知宿主刷新；本地歌单与喜欢歌单不显示该条目。不登录、不同步账号。
- **3.0.0 的入口细节**：3.0 宿主不把歌单 id 传给 `trackMenu`，也没有原生收藏按钮，所以
  只有在 `host.cache` 不存在的 3.0 宿主上，插件才把 `{ id, name, trackIds }` 记在内存里，
  按最近打开的歌单从上下文补出菜单；3.1+ 不再使用这个旧上下文。
- **边界**：收藏的是别人的歌单，不能改名/删除；网易云下架后打开会正常报错。

## 搜索兜底（酷我）

网易云的模糊搜索几乎不会返回空结果，但经常只返回同名翻唱、伴奏或 DJ 版。所以兜底不是
「结果数为 0」才触发，而是看第一页结果是否真的对得上查询：

- 只对 `kind: "tracks"` 生效；首页、歌单、专辑、歌手页不变。
- 用 `hasRelevantTrack()` 判断：歌名匹配查询、多个词的查询还要对上歌手、歌名里的版本
  限定语（Live / 伴奏 / cover…）也要出现在查询里；查询只是一个歌手名时，只认该歌手
  演唱的结果。这样「林宥嘉 说谎」不会因为搜到同名翻唱就算命中。
- 只搜歌名（没有空格/分隔符）时，网易云可能第一页全是翻唱、原唱排在第二页。用
  `coverOnlyHint()` 扫描前 20 条标题/专辑里的 `Cover / 翻自 / 翻唱 / 原唱` 标记，
  提取被翻唱的原唱歌手；如果第一页没有这位歌手的同名曲，就改用酷我。只有酷我结果里
  确实有「同名 + 原唱歌手」时才替换，否则保留网易云列表。
- 判定兜底后，**整页结果都来自酷我**，不与网易云结果混排；后续分页直接按 `offset`
  向酷我要下一页（内存里记 30 分钟，插件重启后靠网易云 `songCount` 仍能重新判定）。
- 酷我也匹配不上时保留网易云结果；网易云本来就是空页时返回空。
- 映射：`id = kw:<MUSICRID 数字>`、`name = SONGNAME`、`artists = ARTIST 按 & 拆分`、
  `album.name = ALBUM`、封面 `img1.kuwo.cn/star/albumcover/300/...`、`duration` 秒转毫秒、
  `url = https://www.kuwo.cn/play_detail/<rid>`。歌手和专辑 id 留空，宿主不会把它们
  链到网易云的详情页。
- 播放：`stream({ id: "kw:..." })` 不查网易云歌曲详情；`resolveStream` 从 id 取出 rid，
  优先走酷我族，并把 `rid` 直接交给波点 / 移动链路，跳过关键词搜索。右键菜单的复制 /
  检测链接同样支持 `kw:`。
- 喜欢 / 本地歌单：搜索返回时把曲目快照记进 `host.storage` 的 `kuwoTracks`（最多 200 条），
  同时写进 `models.js` 的内存缓存；宿主之后只传 id 也能补齐歌名、歌手、专辑。
- 歌词：`lyrics()` 对 `kw:` 调酷我歌词接口 `m.kuwo.cn/newh5/singles/songinfoandlrc`，把 `lrclist[].time`（秒）转成 LRC 时间戳；这个接口没有翻译歌词，失败时返回空 LRC。

## 歌手页专辑补全（QQ）

宿主歌手页只渲染插件 `artist()` 返回的 `albums`，点专辑再调 `album(id)`，所以补全专辑
不需要改宿主：

- `artist(id)` 先取网易云歌手与专辑；拿歌手名去 QQ `smartbox_new.fcg` 找 singerMid，
  再调 `music.musichallAlbum.AlbumListServer.GetAlbumList` 取匿名专辑列表。
- 按专辑名去重（去掉空格、标点、括号说明，允许「精选」这类 1–4 字的差别），只把
  网易云没有的专辑追加进去。专辑 id 用 `qq-album:<albumMid>`，封面用
  `y.gtimg.cn/music/photo_new/T002R300x300M000<albumMid>.jpg`，发行日期取 QQ 的
  `publishDate`，类型按 `albumType` 映射成 album / single / ep / compilation。
- `album(id)` 遇到 `qq-album:` 时调 `GetAlbumDetail` + `GetAlbumSongList`，曲目 id 用
  `qq:<songmid>`；曲目元数据写进 `host.storage` 的 `qqTracks`（最多 300 条）和
  `models.js` 内存缓存，喜欢 / 本地歌单 / 播放列表刷新后只靠 id 也能补齐。
- `stream(id)` 遇到 `qq:` 时先取缓存的元数据（没有就调 `get_song_detail_yqq`），再把
  歌名 / 歌手 / 时长交给现有网关；按 ID 的链路会跳过，酷我 / GDStudio 的关键词链路
  负责找到可播直链。QQ 官方 vkey 仍然需要登录，这里不使用。
- QQ 演唱会 / Live 专辑里的曲目经常只有歌名；映射时会按专辑名补上 `(Live)`，否则
  酷我同名但带 `(Live)` 的同一场录音会被版本限定语规则拒绝。补不到或不存在的场次
  仍会返回「没有可用音源」。
- `lyrics(id)` 遇到 `qq:` 时调匿名歌词接口 `fcg_query_lyric_new.fcg`。
- QQ 的 smartbox / musicu / 歌词都匿名可用；任何一步失败都回退成网易云专辑，不影响
  原有歌手页。

## 跨源歌手 / 专辑链接

酷我 / QQ 曲目没有网易云的歌手 id 和专辑 id，但宿主只认 `Track.artists[].id` 与
`track.album.id`。所以：

- 一首曲目的每个歌手带 `artist:<歌手名>`，专辑带 `kw-album:<albumid>`（酷我）或
  `qq-album:<albumMid>`（QQ）。宿主把它们编码进路由，点歌手 / 专辑、以及正在播放页和
  歌词页里的链接都会走插件的 `artist()` / `album()`。
- `artist(id)` 遇到 `artist:` 前缀：先按名字搜网易云歌手（`/api/cloudsearch/pc` type 100，
  取同名或歌手重叠的结果），找到就返回网易云歌手页（含 QQ 专辑补全）；找不到再调 QQ
  的歌手详情 / 热门歌曲 / 专辑列表，返回一个 QQ 歌手页；都失败才提示「歌手暂不可用」。
- `album(id)` 遇到 `kw-album:` 时请求酷我 `stype=albuminfo&albumid=...`；这个接口返回的是
  Python 风格单引号对象，`kuwo.js` 里有一个小的宽松解析器。专辑元数据取 `name / pub /
  songnum / hts_img`，曲目取 `musiclist[]`，全部映射成 `kw:<rid>` 并写入缓存。
- 曲目快照（`kwTracks` / `qqTracks`）会保留这些 id，所以喜欢 / 本地歌单里的曲目重启后
  仍然可以点歌手和专辑。

## 歌词

- 来源路由：`qq:<mid>` → `qqLyrics()`，`kw:<rid>` → `kuwoLyrics()`，其余数字编号走网易云匿名
  `POST /api/song/lyric`。请求参数必须带 `tv/lv/rv/kv/yv/ytv/yrv = -1` 和 `_nmclfl: 1`；
  实测（2026-12）不传 `yv/ytv/yrv` 时接口不返回 `yrc`（例如 `1294910319` 只有行级 LRC）。
- 网易云 `lrc` 可用时返回 `{ lrc, translation, lines? }`；`catalog/lyrics.js` 的 `parseYrc()`
  把 `data.yrc.lyric` 转成宿主 `Lyrics.lines`：行头 `[行起点ms,行时长ms]`，字级标签
  `(字起点,字时长,未知)`，产出行 `{ start, end, text, translation?, words? }`。只按合法时间标签
  切分，正文里的普通括号与不完整标签原样保留；没有字级标签的行退化为行级时间（不伪造 `words`）；
  同一起点的多段合并成一行；译文 LRC 按时间戳对齐（容差 800ms，区间内的译文兜底）。
- 宿主 `lyricLines()` 在 `lines` 非空时优先使用它；宿主 3.0.1 会解析 `words` 但 UI 目前只渲染
  行级文本，本节数据为未来逐字渲染准备好。没有 `yrc` 时只返回 `lrc/translation`，不改变现有行为。
- 占位语判定与酷我兜底保持原样：网易云不可用 / 只有占位语时用歌曲元数据去酷我找同一首歌的
  LRC；兜底失败只降级为空歌词，不抛错。
- `hideLyricTranslation`（布尔，默认关闭）：`lyrics()` 统一包装所有来源的返回，清空顶层
  `translation` 并移除 `lines[].translation`，其他字段（含 `lines[].words`）保留。宿主会缓存
  歌词，当前歌曲需切换到其他歌曲再切回才会重新获取。设置文案有 2 个 key，17 个 locale 同步。

## 音源接口

每个音源模块默认导出一个对象：

```js
export default {
  id: "gdstudio",            // 稳定标识，用于健康状态与日志
  family: "gdstudio",        // gdstudio | kuwo，用于「优先音源」设置
  label: "GDStudio",         // 展示名
  kind: "id",                // id：只需曲目 ID；keyword：需要歌名/歌手
  async resolve(ctx) {},      // 返回 { url, type?, bitRate?, size? } 或 null
  async ping(),               // 可选：连通性检查，返回 true
};
```

`ctx` 结构：

```js
{
  track: { id, name, artists: [{ id, name }], duration, album },
  keyword,                    // "歌名-歌手"，可能为空
  quality,                    // standard | high | lossless
  deadline,                   // 绝对时间戳，音源内部请求应据此收紧超时
}
```

约定：

- **没有匹配到歌曲**返回 `null`，不抛错，不计入熔断。
- **网络错误、超时、5xx、返回体无法解析**抛错，网关计入熔断。
- 4xx（例如 GDStudio 对不支持的 source 返回 400）视为软失败，返回 `null`。
- 音源只返回候选地址，**不负责探测**；探测由网关统一做。
- **拿到地址不等于拿到整首歌**：酷我对无版权曲目会换成广告（约 11 秒）或试听（120 秒），
  `preview.js` 负责识别（<30 秒、120 秒试听窗口、或不足曲目一半），片段一律按 `null`
  处理，让网关继续找下一个音源。波点接口自带 `data.duration`（实际音频秒数）时优先按它判断——
  FLAC 标称 2000kbps 但实际平均码率低得多，按标称码率估时长会把完整 FLAC 误判成试听。
  阈值不能按「接近曲目时长」定：同一首歌在不同平台的
  版本长度本来就会差（实测酷我 200 秒 / 网易云 253 秒是同一首）。

## 网关算法

```
resolveStream({ track, quality })
  1. 归一化音质（插件设置优先，其次宿主 quality，最后 high）
  2. 命中直链缓存：
       - 跳过校验 → 直接返回
       - 校验时间 < 2 分钟 → 直接返回
       - 否则探测缓存地址，可用则刷新校验时间并返回
  3. 命中失败短缓存（45 秒）→ 直接抛 unavailable
  4. 依据设置排出音源顺序，跳过熔断中的音源
  5. 对每个音源（总预算 22 秒）：
       a. 调 resolve()；null → 下一个
       b. 抛错 → 记录熔断，下一个
       c. 有地址 → probe()；失败 → 记录熔断，下一个
       d. 成功 → 记录健康、写缓存、返回 AudioStream
  6. 全部失败 → 写失败短缓存，抛 code=unavailable
```

校验通过的 HTTP 直链附带 `expiresAt = 校验时间 + 2 分钟`；宿主续播或跳转前发现过期会重新调用
`stream()`，插件随即重新探测缓存直链并续期。

熔断退避：连续第 1 / 2 / 3 次硬失败分别冷却 30 秒 / 2 分钟 / 10 分钟，成功即清零。
软失败（无匹配）只更新「最近未命中」，不冷却。

## 可用性探测

1. `HEAD` 请求，2xx 且 `Content-Type` 为音视频、`application/octet-stream`，
   或没有类型但有 `Content-Length` → 可用。
2. `Content-Type: text/html` → 视为失效（过期签名常返回错误页）。
3. `HEAD` 被拒绝（403 / 405 / 501）或抛错 → 用 `Range: bytes=0-0` 的 `GET` 再试一次，
   只看状态与响应头。
4. 4xx / 5xx → 不可用；超时 / 网络错误 → 不可用。

设置 `skipVerify` 为真时跳过第 5 步，直接采信音源返回值（默认不跳过）。

## 设置项

| key | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `quality` | select | `""` | 跟随播放器 / 标准 128k / 高音质 320k / 无损 FLAC |
| `prefer` | select | `auto` | 自动 / GDStudio 优先 / 酷我优先 |
| `skipVerify` | boolean | `""` | 跳过播放前校验（不推荐） |
| `disableGdstudio` | boolean | `""` | 停用 GDStudio 音源 |
| `disableKuwo` | boolean | `""` | 停用酷我音源 |
| `hideLyricTranslation` | boolean | `""` | 隐藏歌词翻译：只返回原文歌词（网易云在线、QQ、酷我歌词都生效） |
| `mineOnly` | boolean | `""` | 音乐库「专辑」只包含喜欢的音乐与自建歌单（不拉取、也不列出收藏的歌单） |

布尔项的「未设置」和「关闭」都是 `""`，所以一律用「停用 / 跳过」这种默认为假的语义。

## 已实测的音源事实

以下为 2026-11 实测（酷我无损、QQ Live 录音标题与网易云 YRC 逐字歌词于 2026-12 复测），实现时以这些参数为准。

### 网易云匿名 eapi

- 端点：`POST https://interfacepc.music.163.com/eapi/*`
- 请求：`params = AES-128-ECB(key=e82ckenh8dichen8, path + "-36cd479b6b5-" + body + "-36cd479b6b5-" + md5("nobody"+path+"use"+body+"md5forencrypt"))`
- 不需要 Cookie；`header` 里带 `os/appver/deviceId/...` 即可。
- 匿名可用：`/api/cloudsearch/pc`、`/api/search/suggest/web`、`/api/hotsearchlist/get`、
  `/api/v3/song/detail`、`/api/v6/playlist/detail`、`/api/v1/album/{id}`、
  `/api/v1/artist/{id}`、`/api/artist/albums/{id}`、`/api/personalized/playlist`、
  `/api/personalized/newsong`、`/api/toplist`、`/api/discovery/newAlbum`、
  `/api/playlist/list`、`/api/song/lyric`。
- 歌词：`/api/song/lyric` 传 `tv/lv/rv/kv/yv/ytv/yrv=-1` 与 `_nmclfl: 1` 时，部分歌曲会在
  `yrc.lyric` 里返回逐字歌词（2026-12 实测；不传 `yv/ytv/yrv` 则没有该字段）。
- 匿名 `/api/song/enhance/player/url/v1` 一律返回空 `url`，所以**不把官方直链接入网关**。

### GDStudio

- `GET https://music-api.gdstudio.xyz/api.php`
- 按 ID 取址：`?types=url&source=netease&id=<网易云ID>&br=<128|192|320|740|999>`
  → `{ url, br, size }`；`br=740/999` 返回 flac。没有版权时 `url` 为空字符串。
- 按关键词搜索：`?types=search&source=netease&name=<关键词>&count=20&pages=1`
  → 数组，元素 `{ id, name, artist: string[], album }`，**没有时长字段**。
- 只有 `source=netease` 可用：`joox` 能搜到但取址为空，`kuwo/tencent/qq/kugou` 返回 400。
- 音频 CDN 实测域名均为 `*.music.126.net`（`m7` / `m701` / `m801`）。
- 偶发 503 HTML 会由 `getJson` 重试一次；返回空 `url` 视为该曲在该音源无资源，直接换下一个音源，不重复请求。

### 酷我搜索

- 关键词匹配链路（波点 / 移动取址前查 rid）用综合搜索：
  `GET https://search.kuwo.cn/r.s?&correct=1&stype=comprehensive&encoding=utf8&rformat=json&mobi=1&show_copyright_off=1&searchapi=6&all=<关键词>`
  → `content[1].musicpage.abslist[]`，字段 `SONGNAME`、`ARTIST`、`DURATION`（秒）、
  `MUSICRID`（`MUSIC_<数字>`）。
- 搜索兜底用 KT 客户端参数（结果更干净、带专辑 / 封面 / 分页）：
  `GET https://search.kuwo.cn/r.s?client=kt&all=<关键词>&pn=<0 起页号>&rn=<每页条数>&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1`
  → 顶层 `{ PN, RN, SHOW, TOTAL, abslist[] }`，字段 `SONGNAME`、`ARTIST`、`ALBUM`、
  `DURATION`、`MUSICRID`、`web_albumpic_short`。
- 版权收紧后主流歌曲多为翻唱 / DJ / 伴奏，必须靠严格匹配拒绝错版本；搜索兜底再用
  `hasRelevantTrack()` 判断第一页是否真的命中。
- 播放链路里的关键词匹配先查旧综合搜索，没命中再用同一 KT 搜索（`searchKuwoKt`）
  补一次；旧接口一次只返回几条，经常漏掉原曲，KT 结果更全。命中后同样交给
  `pickMatch()` 做版本 / 歌手 / 时长校验。
- 酷我歌名常拼「-《剧名》主题曲」这类后缀；`normalizeName()` 会把它去掉再匹配，
  展示时也会去掉后缀。

### 酷我波点

- `POST https://bd-api.kuwo.cn/api/service/advert/watch?uid=-1&token=&timestamp=1724306124436&sign=15a676d66285117ad714e8c8371691da`
  body `{"type":5,"subType":5,"musicId":0,"adToken":""}`；返回失败无妨，忽略。
- `GET https://bd-api.kuwo.cn/api/play/music/v2/audioUrl?&br=<128kmp3|320kmp3|2000kflac>&musicId=<rid>&timestamp=<ms>&sign=<md5>`
  - `sign = md5("kuwotest" + 排序后的「查询串仅保留字母数字」 + "/api/play/music/v2/audioUrl")`
  - 查询串必须包含 `timestamp` 后再算签名。
  - 返回 `data.audioUrl`（http）与 `data.audioHttpsUrl`（https）、`data.format`、`data.bitrate`、`data.size`、
    `data.duration`（实际音频秒数，120 表示试听）。
- 请求头：`user-agent: Dart/2.19 (dart:io)`、`plat: ar`、`channel: aliopen`、`devid`、`ver: 3.9.0`、
  `qimei36`。不要手动设置 `Host`。
- 实测（2026-12）`br=2000kflac` 可返回 FLAC（`format=flac`、`bitrate=2000`，URL 后缀 `.flac`，
  Range 首字节为 `fLaC`，`data.duration` 与曲目时长一致）；没有无损权益时会返回 MP3
  （实测有 320k，也有 128k），必须按 `format` / URL 后缀与 `bitrate` 记录真实类型和档位。
- 无损请求若只拿到非 FLAC 且低于 320k 的 MP3，会再请求一轮 `br=320kmp3`，避免把低码率 MP3 当无损。
  `br=320kflac` 不是有效档位，会静默降级成 128k mp3，不要使用。

### 酷我移动

- `GET https://mobi.kuwo.cn/mobi.s?f=kuwo&q=<encodeURIComponent(base64(DES(query, "ylzsxkwm")))>`
  - `query = corp=kuwo&source=kwplayer_ar_5.1.0.0_B_jiakong_vh.apk&p2p=1&type=convert_url2&sig=0&format=mp3&rid=<rid>`
  - 返回文本 `format=mp3\r\nbitrate=320\r\nurl=<http 地址>...`
- 实测（2026-12）移动端 `format=flac|mp3&br=2000kflac` 在唯一能出地址的样例上反而返回广告
  （`rid` 被替换、`bitrate=1`），无损参数不可用；链路保持只请求 `format=mp3`。
- 音频 CDN 实测域名 `*.kuwo.cn`（`bd-bj` / `bd-er` / `kw-bj` / `kw-er`），
  http 地址改成 https 后同样可播。

### QQ 音乐匿名接口

- 歌手搜索：`GET https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key=<歌手名>&format=json`
  → `data.singer.itemlist[]`，取 `mid`。
- `POST https://u.y.qq.com/cgi-bin/musicu.fcg`，JSON body：
  `{ comm: { ct:24, cv:4747474, format:"json", platform:"yqq.json", uin:"0", ... }, ...请求 }`
  - 专辑列表：`music.musichallAlbum.AlbumListServer.GetAlbumList`
    `{ singerMid, begin:0, num:100, order:1 }` → `req.data.albumList[]`，
    字段 `albumMid / albumName / albumType / publishDate / singerName`。
  - 专辑详情：`music.musichallAlbum.AlbumInfoServer.GetAlbumDetail`（`albumMid`）
    + `music.musichallAlbum.AlbumSongList.GetAlbumSongList`（`albumMid, begin:0, num:100`）
    → `songs.data.songList[].songInfo`，字段 `mid / name / title / interval(秒) / singer[]`；
    `name` 是短显示名，`title` 带完整录音后缀（如 `别错过 (Live)`）。
  - 歌曲详情：`music.pf_song_detail_svr.get_song_detail_yqq`（`song_mid`）→ `data.track_info`，
    同样同时给出 `name` 与 `title`。
  - 显示名保持 `name`；两者不同且未被专辑现场标记改写时，曲目对象另存 `recordingTitle` 供换源匹配。
    版本限定语里 `live版` 与 `live` 视为同一版本，`live|伴奏`、`Live DJ版` 等仍按不同版本拒绝。
- 歌词：`GET https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=<mid>&format=json&nobase64=1&g_tk=5381`
  → `{ lyric, trans }`；`nobase64=1` 时是明文 LRC。
- 封面：`https://y.gtimg.cn/music/photo_new/T002R300x300M000<albumMid>.jpg`；网易云与 QQ 封面
  会附带宿主 3.2 的 `images.{small,medium,large}`（`?param=256y256/512y512/1024y1024`）。
- 播放地址 `music.vkey.GetVkey` 匿名返回 `101404`（无 purl），所以 QQ 曲目只借元数据，
  播放交给酷我 / GDStudio 的关键词匹配。

## 网络权限

`plugin.json` 声明：

```
interfacepc.music.163.com     网易云 eapi
music-api.gdstudio.xyz        GDStudio
*.music.126.net               GDStudio 返回的网易云 CDN（探测用）
search.kuwo.cn                酷我搜索
bd-api.kuwo.cn                酷我波点
mobi.kuwo.cn                  酷我移动
*.kuwo.cn                     酷我音频 CDN（探测用）
u.y.qq.com                    QQ 音乐 musicu 匿名接口
c.y.qq.com                    QQ 音乐 smartbox / 歌词匿名接口
y.gtimg.cn                    QQ 专辑封面
```

音频最终由宿主播放器拉取，不经过插件；插件只对候选直链做一次 HEAD/短 Range 探测。

## 测试约定

- 全部离线：`test/runtime.mjs` 提供 QuickJS 风格的 mock `host` 与可编程 `fetch`。
- 每个测试用**独立运行时**，避免模块级缓存 / 熔断状态串味。
- `test/runtime.mjs` 需要实现 `host.crypto.md5`、`host.crypto.aesEcbEncrypt`、
  `host.storage`、`host.setting`、`host.t`、`host.openURL`、`host.platform` 等。
- 测试不得访问真实网络。
- 运行：`node --experimental-vm-modules --test test/*.test.mjs`

## 验收

开发时用三层验证，全部在仓库内可复现：

1. **离线测试**：`node --experimental-vm-modules --test test/*.test.mjs`
   159 条，覆盖清单、曲库映射、本地歌单与「我喜欢的音乐」、收藏歌单（含 3.0 右键上下文、saved 状态与缓存失效）、匹配规则、
   网关排序 / 熔断 / 缓存 / 探测、响应式封面、直链过期时间、菜单、自检与 17 语言本地化，不访问真实网络。
2. **实网冒烟**：`node scripts/live-check.mjs`
   31 项，真实请求曲库与音源，校验搜索、三档音质、缓存命中、无源歌曲、自检页、设置
   顺序、运行期主机是否都在网络权限内；断网时明确失败并退出。
3. **真实应用验收**：在 YesPlayMusic 3.0.0 中把插件目录放进 `plugins/switch`，用应用
   内置 MCP 服务器（`127.0.0.1:18888/mcp`）执行 `list_sources` / `switch_source` /
   `search_music` / `play_tracks` / `get_lyrics`。已确认：
   - 插件在 QuickJS 中加载，`list_sources` 识别出 `switch` 及其 12 个能力；
   - 搜索、首页、歌词返回正确数据；
   - 播放真实出声，日志显示 `[switch] <id> <- gdstudio 高音质 mp3`，播放进度持续前进。
