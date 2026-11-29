# 桌面插件 SDK 接口契约

本文定义同一次交付的完整公开接口。客户端、SDK 类型、插件运行时消息校验、开发模板及验收用例以此为准。以下均为设计中的接口。代码包格式为 `bmplugin/1`，扩展名为 `.bmplugin`，本契约的 `hostApiVersion` 为 `1`。目录格式、包格式和 SDK 版本独立。 [返回设计目录](README.md) · [权限管理](PERMISSIONS.md)

## 1. 调用约定

- 逻辑入口导出 `activate(sdk, context)`，可选导出 `deactivate()`。清单验证通过后即可发现入口并展示，宿主在用户调用命令、打开视图、显示插件插槽、执行到期任务、选择已启用的扩展提供方或收到清单声明的激活事件时启动代码。安装及恢复启用状态先注册声明。每个插件同时只有一个活动实例，更新和停用先撤销旧实例的权限并取消它的请求。清理回调可以关闭自有资源，宿主负责最终回收。
- 每个异步调用均返回结果或结构化错误。SDK 支持通过调用选项传递 `AbortSignal`，在传输中变为宿主认可的取消请求。跨进程仅传输结构化数据。回调和信号由 SDK 管理，宿主不会为插件提供内部对象或内部命令名。
- `sdk.<namespace>.on(event, handler)` 仅用于本文列出的事件，并返回可释放的订阅。普通订阅只在当前实例活动时接收事件。顺序以单个订阅为单位，高频进度等可合并。需要一致快照时先订阅，再读取快照，以事件作为重新读取提示。以当前订阅内的序号去重，记录版本用于比较相等及条件写入。
- 时间点和时长使用毫秒。公开 ID、游标、账号连接和读取到的版本标识均为不透明字符串，音乐平台的稳定外部标识由带 `provider` 的明确字段表示。所有文本是数据，由相应界面安全渲染。兼容性通过版本和 `host.getInfo()` 的能力查询决定。

```ts
type Json = null | boolean | number | string | Json[] | {[key: string]: Json}
type Bytes = Uint8Array
type Platform = 'macos' | 'windows' | 'linux' | 'ios' | 'android' | 'car' | 'harmony'
type Platform = 'macos' | 'windows' | 'linux'
type Cursor = string
type Revision = string
type Handle = string
type Page<T> = {items: T[]; next?: Cursor; revision?: Revision}
type Event<T> = {sequence: number; atMs: number; value: T}
type ActivationContext = {reason: 'command' | 'view' | 'slot' | 'task' | 'provider' | 'event'; event?: string}
type CommandContext = {
  trigger: 'menu' | 'shortcut' | 'view' | 'schedule' | 'extension'
  selection?: Handle
}
type PluginError = {
  code: ErrorCode
  message: string
  retryAtMs?: number
  field?: string
}
```

从宿主收到的句柄有用途、插件实例、有效期和会话范围。插件提供的 ID、`trigger` 字段和参数值不会变成凭据或用户操作证明。选中曲目、歌单、文件、采样及写入权限分别绑定其原始来源。账号切换、停用和撤回都会使对应句柄失效。需要确认的写入由宿主展示确认界面。

| 错误码 | 含义 |
| --- | --- |
| `invalid_argument` | 输入类型、范围或组合无效，可提供 `field` |
| `unsupported` | 当前平台或设备没有该能力 |
| `not_found` | 请求的对象已移除、隐藏或没有可用资源 |
| `permission_denied` | 权限未授权、已撤销或超出获准范围 |
| `user_cancelled` / `cancelled` | 用户取消确认或请求因主动中止、停用、超时前取消而结束 |
| `stale_context` / `conflict` | 账号、目标或句柄过期，或者记录版本已变化。应重新读取，可保留草稿 |
| `read_only` | 内容由平台或系统管理，当前操作仅可读取 |
| `auth_required` / `verification_required` | 需要重新连接服务，或需要用户在该服务完成验证 |
| `offline` / `upstream_error` / `rate_limited` | 链路不可用、上游请求失败或服务限流。可提供安全的重试时间 |
| `busy` / `limit_exceeded` / `timeout` | 操作冲突、超出配额或超过时限 |
| `internal` | 宿主内部故障，可通过应用诊断查明 |

宿主按允许列表输出错误和诊断字段。消息不携带原始服务响应、凭据、请求头、绝对路径及宿主内部堆栈。

## 2. 清单贡献

清单使用唯一的 `contributes` 对象。声明负责描述入口、放置位置、页面和权限，功能由包内代码实现。局部 ID 由插件管理，宿主以 `<插件 ID>.<局部 ID>` 作为全局身份。

| 字段 | 对象字段 | 约束 |
| --- | --- | --- |
| `commands[]` | `id`、`title`、可选 `description`、`icon`、`shortcut`、`placements[]` | 命令入口和快捷键指向同一处理函数。快捷键可改绑，冲突由宿主处理 |
| `views[]` | `id`、`title`、`entry`、`presentation: 'page' \| 'panel' \| 'dialog'` | `entry` 和图标仅引用本包签名覆盖的资源 |
| `slots[]` | `id`、`placement`、`template: 'card' \| 'rankedList'`、`title`、可选 `command` | 通用内容插槽。卡片放在 `explore.cards`，榜单放在 `explore.rankings` |
| `settings[]` | `id`、`title`、`type: 'boolean' \| 'number' \| 'string' \| 'enum'`、`default`、可选约束和描述 | 用户可在插件设置页修改，宿主按声明校验 |
| `themes[]` | `id`、`title`、`entry` | `entry` 为本包主题 JSON。主题型插件可只含资源 |
| `activationEvents[]` | `player.trackChanged`、`library.changed`、`accounts.connectionChanged`、`workspace.visibilityChanged` | 宿主按事件权限筛选并合并待投递事件。冷启动完成后投递给 `activate` 内建立的订阅 |

命令放置位置为 `commandPalette`、`player.toolbar`、`track.context`、`playlist.context` 或 `plugin.tools`。上下文菜单入口由宿主生成选择句柄，插件只能解析该次授权的选中对象。内容插槽采用与主题一致的宿主控件。插件发布结构化内容和操作，自定义交互页由插件视图承载。

```ts
type SlotStatus = 'loading' | 'ready' | 'empty' | 'stale' | 'error'
type SlotAction = {command: string; args?: Json}
type CardModel = {
  title: string; description?: string; label?: string; artwork?: ArtworkRef
  status?: SlotStatus; action?: SlotAction
}
type RankedListModel = {
  status: SlotStatus; message?: string
  rows: {
    id: string; title: string; subtitle?: string; artwork?: ArtworkRef
    badge?: {kind: 'hot' | 'new' | 'rising' | 'info'; label?: string}; action?: SlotAction
  }[]
  layout?: {maxColumns?: 1 | 2; initialVisibleRows?: number}
  retry?: SlotAction
  more?: SlotAction
}
```

只有状态或错误的榜单可发送空 `rows`。宿主按可用宽度限制列数，并维护展开、收起、榜单顺序和键盘焦点。未展开时先呈现 `initialVisibleRows`；用户展开后显示已发布的其余行，可从额外的加载命令继续获取内容。卡片可直接使用声明中的命令，也可随状态更新操作。操作只引用本插件声明的命令。对首次可见的插槽，宿主启动插件并向已注册的 `views.slotVisibilityChanged` 订阅投递当前状态。插槽隐藏时通知实例，以便中止网络请求和计算。停用或撤回清除插槽内容。

主题文件包含 `light`、`dark` 两套配色，允许单套配色由宿主回退到同模式默认值。固定语义键包括 `background`、`surface`、`surfaceRaised`、`textPrimary`、`textMuted`、`border`、`accent`、`accentForeground`、`selection`、`focus`、`danger`、`warning`、`success`。可选资源包括 `fonts`（`ui`、`lyrics`、`mono`）、`icons`（由 SDK 发布的界面图标 ID）、`backgrounds`（`app`、`player`、`lyrics`）。资源均引用包内路径，宿主限制格式和大小，并处理对比度、高对比模式、禁用动画及缺项回退。主题作用在这些公开槽位，自定义视图继承主题变量并拥有自己的布局。

## 3. 生命周期、界面和开发工具

下表签名省略 `Promise<…>`。注册处理函数和事件订阅在 SDK 侧返回清理函数。无显式权限的调用仍受实例、命名空间、限额和参数约束。

| 接口 | 输入与结果 | 范围 |
| --- | --- | --- |
| `host.getInfo()` | 返回 `{platform, appVersion, hostApiVersion, locale, capabilities, limits}`。能力状态含 `granted`、`available` 和可选 `reason`。`reason` 取 `platform_excluded`、`implementation_missing`、`permission_required`、`system_permission_required`、`device_missing` 或 `session_required` | 能力查询只覆盖本插件 |
| `host.requestPermission(name)` | 由用户操作触发，请求清单中已声明的权限。返回 `granted \| denied` | 用户通过设置页撤销。已有权限范围改变后按新范围重新确认 |
| `commands.bind(id, handler)` | 绑定本插件清单命令。处理函数接收 `(args: Json, context: CommandContext)` | 同一 ID 只有一个处理函数 |
| `commands.execute(id, args?)` | 调用本插件的命令并返回 `Json` | 主程序导航通过 `workspace.open()`，跨插件调用通过 `extensions.call()` |
| `views.open(id, initialState?)` | 打开声明过的页面，返回 `Handle` | `views.open` |
| `views.close(instance)` | 关闭本插件的页面，取消页面请求及引用的会话句柄 | 页面拥有者 |
| `views.handle(id, handlers)` | 绑定 `{[action]: (payload: Json, window: Handle) => Json}` 到页面，与页面侧 `view.request(action, payload)` 配对 | 按视图实例校验发送者和输入 |
| `views.post(instance, event, payload)` | 向自己的页面发送命名事件，页面用 `view.on(event, handler)` 接收 | 支持页面挂载和关闭事件，宿主收到关闭后回收资源 |
| `views.createArtwork({bytes, mime})` | 将 PNG、JPEG 或 WebP 图像验证并转换为 `ArtworkRef`，供卡片、主题以外的控件或当前实例使用 | `views.open`；输入来源受网络、文件及剪贴板各自的读权限限制 |
| `views.publishSlot(id, model)` | 写入已声明卡片或榜单的结构化快照。传 `null` 撤下 | `views.open`；只允许自己的槽位 |
| `workspace.open(target)` | `{kind:'search', query}`、`{kind:'track', track: TrackRef}`、`{kind:'video', source: SourceId}`、`{kind:'playlist', playlist: PlaylistRef}`、`{kind:'collection', collection: CollectionRef}` 或 `{kind:'external', url}` | 应用内操作解析经过授权的引用；外链另需 `workspace.external`，由宿主显示目的地址 |
| `workspace.showActions({target, actions?})` | 用宿主菜单展示所选视频、分 P、合集或歌单允许的动作，可包含打开详情、播放、加入队列、加入歌单、收藏合集及下载。返回用户操作结果或取消 | 复用下文各动作现有的权限检查、参数校验、确认和后端入口。宿主按可用能力筛选 |
| `workspace.notify({severity, message, command?})` | 在应用内发送通知，命令必须是自己的声明 | `workspace.notify`，限制频次 |
| `workspace.prompt({kind, title, detail, options?})` | 由宿主展示确认、选项、输入或进度提示，返回用户选择或交互句柄 | 用户动作触发。宿主标注发起插件。敏感写入仍由对应能力完成授权 |
| `workspace.updateProgress(handle, {completed?, total?, message?, done?})` | 更新或完成由本插件发起的进度提示 | 用户取消时触发操作的取消信号 |
| `workspace.getAppearance()` | 返回当前主题标识、浅深色、减少动效和公开主题变量 | 系统外观只读；用户在主题设置里选择全局主题 |
| `settings.get(ids?)` / `settings.update(patch)` | 读取本插件设置或经用户操作更新已声明项 | 只使用声明中的键和值 |
| `diagnostics.log(level, event, fields?)` / `diagnostics.readOwn(cursor?)` | 写入和分页读取本插件脱敏日志 | 应用诊断显示插件 ID、版本、阶段和错误码，可启用诊断查看 |

页面代码从 `@bilimusic/plugin-sdk/view` 导入 `view`。通过 `view.getContext()` 获得初始状态和当前外观，通过 `view.request()` 与本插件逻辑交互。使用 `view.resolveArtwork(ref)` 得到受当前页面会话限制的图像 URL。宿主可代理读取已有曲目封面，插件也可以提交经过授权获得的图像字节。引用复制到另一个插件或在页面关闭后失效。已签名的包内页面资源继续用相对路径。逻辑代码从 `@bilimusic/plugin-sdk` 导入公开类型。

公开事件为 `host.on('permissionChanged')`、`workspace.on('appearanceChanged')`、`workspace.on('visibilityChanged')`、`settings.on('changed')`、`views.on('opened' | 'closed' | 'slotVisibilityChanged')`。它们分别携带权限名与状态、当前外观、应用可见性、变化键与新值、视图 ID 与实例句柄、插槽的 `{id, visible}` 变化，限定在本插件可以读取的范围。`views` 的事件订阅要求 `views.open`。开发模板提供独立配置、资源重载、请求与日志检查。开发模式也走相同的权限代理。

## 4. 播放和音乐数据

```ts
type TrackRef = Handle
type PlaylistRef = Handle
type CollectionRef = Handle
type ArtworkRef = Handle
type SourceId = {provider: string; videoId?: string; partId?: string; part?: number}
type CollectionId = {provider: string; kind: 'season' | 'series'; creatorId: string; collectionId: string}
type Track = {
  ref: TrackRef; title: string; artist?: string; album?: string
  artwork?: ArtworkRef; durationMs?: number
  source: SourceId
}
type PlayerState = {
  track: Track | null; status: 'idle' | 'loading' | 'playing' | 'paused' | 'error'
  positionMs: number; durationMs?: number; speed: number; volume: number
  queueRevision: Revision; mode: 'ordered' | 'repeat' | 'single' | 'shuffle'
}
type QueueItem = {entryId: Handle; track: Track; isCurrent: boolean}
type Playlist = {ref: PlaylistRef; name: string; itemCount: number; kind: 'local' | 'favorite' | 'linked'; revision: Revision}
type Collection = {ref: CollectionRef; source: CollectionId; title: string; itemCount?: number; artwork?: ArtworkRef}
type SongIdentity = {title: string; artists: string[]; album?: string; durationMs?: number}
type Chapter = {startMs: number; title: string}
type LyricLine = {startMs: number; endMs?: number; text: string; translation?: string; romanization?: string; words?: {startMs: number; endMs: number; text: string}[]}
type VideoCandidate = {candidate: Handle; source: SourceId; title: string; uploader?: string; artwork?: ArtworkRef; durationMs?: number}
type RecordingCandidate = {candidate: Handle; song: SongIdentity; artwork?: ArtworkRef}
type LyricsCandidate = {candidate: Handle; song: SongIdentity; lines: LyricLine[]; instrumental?: boolean}
type SongMatch = {
  decision: 'matched' | 'review' | 'missing'
  candidates: {track: Track; score: number; evidence: string[]}[]
  chosen?: TrackRef
  enrichmentEvidence?: Handle
}
```

`catalog` 负责查找外部内容并生成引用，`player` 拥有播放和队列，`library` 拥有曲目及歌单事务，`metadata`、`lyrics` 各自提供结构化读取，`chapters` 走章节同步事务。搜索和读取永远不写库。插件音源请求交给已有播放器，不暴露媒体代理 URL、签名参数、数据库行或内部播放会话。`TrackRef`、候选和增补证据均属于当前授权实例。插件需要跨次启动保存 B 站匹配时，存储稳定的 `{provider, videoId, partId}`，再次使用时经 `catalog.resolve` 重新验证并获取当前实例的曲目引用。

| 接口 | 输入与结果 | 权限 |
| --- | --- | --- |
| `player.getState()` / `player.getQueue(cursor?)` | `PlayerState` 或 `Page<QueueItem>` | `player.read` |
| `player.run(action)` | 动作为 `play({tracks, startAt?, collection?, enrich?})`、`resume`、`pause`、`seek({positionMs})`、`skip({direction})`、`setVolume({volume})`、`setSpeed({speed})`、`setMode({mode})` | `player.control`。可选 `collection` 为 `CollectionRef`，有权且确认属于当前曲目时沿用现有合集队列续播。可选 `enrich` 为本次播放的 `track.enrich` 动作列表，复用同一授权及事务 |
| `player.editQueue({revision, edit})` | `add({tracks, where})`、`remove({entryIds})`、`reorder({entryIds})`、`clear`。返回新队列版本 | `player.queue.write` |
| `catalog.search(input)` | `{kind:'video' \| 'recording' \| 'lyrics', query, cursor?, provider?}`。视频查询类型为字符串，其余为 `SongIdentity`。分别返回 `Page<VideoCandidate>`、`Page<RecordingCandidate>`、`Page<LyricsCandidate>` | `catalog.search`，共享请求调度 |
| `catalog.resolve(input)` | `{candidate:Handle} \| {url:string} \| {source:SourceId}`，返回 `{tracks: Track[], collection?: Collection}`。未限定分 P 时可返回多个曲目，包含合集归属的音源可返回合集引用 | `catalog.search`，解析不写库 |
| `catalog.readCollection(input, cursor?)` | 输入 `CollectionRef` 或 `CollectionId`，返回 `{collection: Collection, tracks: Page<Track>}` | `catalog.search`，分页读取受支持的公开或授权合集 |
| `catalog.matchExternal(identity, options?)` | 输入 `SongIdentity`，可附 `{origin?: {provider, recordId, connection?}, candidate?: TrackRef}`，返回 `SongMatch`。补全证据来自已验证来源和候选；手动选择可指定候选，宿主仍验证所选曲目及来源。缓存恢复可根据获准来源中的稳定 ID 和重新解析的候选重新申请证据 | `catalog.search`，复用现有匹配策略和限流 |
| `library.listPlaylists(cursor?)` / `library.listTracks(query)` | 返回分页。曲目查询可指定 `kind: 'saved' \| 'favorites' \| 'recent' \| 'playlist'` 及明确的歌单引用 | `library.read` |
| `library.resolveSelection(selection)` | 读取由宿主交给当前上下文操作的所选曲目或歌单。返回最小字段和目标引用 | 限于该次选择，扩大读取范围需 `library.read` |
| `library.choosePlaylist(options?)` | 打开系统维护的歌单选择器，返回选中歌单或用户取消 | 宿主控制数据范围，返回目的引用 |
| `library.commit(request)` | 单次写入或受控批量写入。支持歌单创建、重命名、增删／移动条目、删除，收藏、最近播放删除，以及曲目元数据和歌词修改 | 宿主按每个动作检查 `library.write`、`metadata.write`、`lyrics.write` |
| `metadata.read(track)` | 读取当前显示元数据、原来源与手动修改标识，携带版本 | `metadata.read` |
| `lyrics.read(track)` | 读取 `{selection, lines: LyricLine[], offsetMs, instrumental?, revision}` 或空。歌词搜索复用 `catalog.search` | `lyrics.read` |
| `chapters.readCurrent()` | 返回 `{track, origin:'official' \| 'custom' \| 'none', entries: Chapter[], editToken?, limits:{durationMs?, maxCount, maxTitleLength}}`；无当前曲目时报 `not_found` | `chapters.read`；可编辑时向已获 `chapters.write` 的实例发放令牌 |
| `chapters.commit({editToken, entries})` | 写入 `Chapter[]`；传 `null` 清除用户章节。返回更新后的快照和新令牌 | `chapters.write`，重验当前账号、分 P、官方来源、时长和版本 |
| `statistics.query(input)` | 指定开始、结束时间、聚合维度 `summary \| day \| track \| artist` 和游标，返回聚合播放次数与总时长 | `statistics.read`，沿用现有本账号统计范围 |

`library.commit` 接受 `{operationId, actions}`。操作 ID 在插件及账号范围内幂等；目标有版本时，动作必须提供版本。动作及载荷定义如下。

| 动作 `kind` | 载荷 |
| --- | --- |
| `playlist.create` | `{name, mode:'local' \| 'linked', tracks?: TrackRef[]}`，允许将已确认的歌曲作为初始内容 |
| `playlist.rename` / `playlist.delete` | `{playlist, revision, name?}`，重命名必须传名称 |
| `playlist.add` / `playlist.remove` | `{playlist, revision, tracks, position?}`，位置仅用于新增 |
| `playlist.reorder` | `{playlist, revision, tracks}`，曲目顺序由当前快照给出 |
| `collection.bookmark` | `{target: CollectionRef \| SourceId, enabled}`，管理宿主收藏中的视频或合集 |
| `track.favorite` / `history.remove` | `{track, revision?, enabled?}`，收藏必须提供显式目标状态 |
| `track.metadata` | `{track, revision, patch:{title?, artist?, album?, artwork?}}`，每字段的空值表示移除手工覆盖 |
| `track.lyrics` | `{track, revision, change:{kind:'select', candidate} \| {kind:'replace', lines} \| {kind:'offset', offsetMs} \| {kind:'clear'}}` |
| `track.enrich` | `{track, revision, evidence: Handle, fields: ('metadata' \| 'lyrics')[]}`，通过宿主查找结果的短期证据回填缺项，需对应字段写权限。具有手改、手选或主动清空标识的字段继续沿用用户选择 |

结果包含 `operationId`、已应用项、拒绝项及最新版本。本地关联变更沿用宿主原子事务，组合歌词和歌曲信息编辑可在同一次提交完成。涉及 B 站收藏夹的批量操作报告每条结果，沿用既有远程顺序、分 P 和重复规则。用户在宿主确认界面接受目标歌单和范围后可批准一个批次，后续旧会话不能沿用授权。曲目补全可以随用户确认的播放或添加歌单动作执行，宿主在写入事务中校验查找证据、曲目身份及版本。经过验证的封面变更由宿主存储可重新读取的资源，下次查询发放新的 `ArtworkRef`。

<a id="chapters"></a>

章节编辑的 `editToken` 仅在宿主确认当前分 P 可编辑时返回。官方目录存在时，`origin` 为 `official` 且写入返回 `read_only`。时间必须在时长内，按开始时间严格递增。现有上限由宿主快照提供，编辑器无需复制规则。保存以现有会话、版本和同步范围为准。

`player.on('trackChanged' | 'stateChanged' | 'positionChanged' | 'queueChanged')` 分别发送曲目、状态、带时间戳的进度、队列版本，均需 `player.read`。`library.on('changed')` 需 `library.read`，发送可见变更域和对应引用。`chapters.on('changed')` 需 `chapters.read`，发送当前分 P 的章节版本。账号切换后重新申请引用。 [播放状态与写入边界](../PLAYBACK_STATE_OWNERSHIP.md) · [外部歌曲匹配](../EXTERNAL_PLAYLIST_MATCHING.md) · [章节保存事务](../../src-tauri/src/sync/chapters.rs)

## 5. 下载、文件、剪贴板和音频

| 接口 | 输入与结果 | 权限 |
| --- | --- | --- |
| `downloads.list({cursor?, status?})` | 页数据含句柄、曲目、状态、已下载和总字节数、可公开错误码。绝对目标路径由宿主管理 | `downloads.read`，当前账号范围 |
| `downloads.request({target})` | `target` 为明确的 `{tracks: TrackRef[]}` 或 `{video: SourceId}`。宿主复用分 P 选择、音质和目标目录界面，由用户确认后返回任务引用与不可用项 | `downloads.request`，下载源和目标由现有客户端服务校验 |
| `downloads.manage({action, items})` | `action: 'retry' \| 'remove'`，操作宿主返回的任务引用。删除时由宿主确认范围，返回每项结果 | `downloads.manage`，复用下载目录清理和离线状态通知 |

`downloads.on('changed')` 需 `downloads.read`，发送获得授权的下载状态和字节进度。下载文件要由用户重新授予读取句柄才可交给插件处理。

| 接口 | 输入与结果 | 权限 |
| --- | --- | --- |
| `files.pick({mode, types?, multiple?, suggestedName?})` | 通过宿主文件选择器选入或选出，返回 `{file: Handle, name, size?, mime?}[]`。视图拖放按相同方式产生输入引用 | 打开需 `files.read`，导出需 `files.write`。句柄限定到用户选择的文件 |
| `files.read(file, {offset?, length?})` | 按段读取 `Bytes`，检查输入句柄和配额 | `files.read` |
| `files.write(file, bytes, options?)` | 写入用户选择的目标。支持带偏移的分块写入，最后一次显式提交。失败或取消时清理临时文件 | `files.write` |
| `files.release(file)` | 关闭引用，移除尚未提交的临时内容 | 文件句柄所有者 |
| `clipboard.read({type})` / `clipboard.write({type, value})` | 用户操作时读取或写入已支持的文本或图像，返回文本或 `Bytes`。类型 `text` 或 `image` | `clipboard.read` / `clipboard.write` |
| `audio.probe({file})` | 获取所选音频的时长、声道和采样率，按平台支持返回 | `audio.decode`，且需可读文件句柄 |
| `audio.sample(request)` | 输入为 `{source:'microphone', durationMs}`、`{source:'current', durationMs, startMs?}` 或 `{source:'file', file, durationMs, startMs?}`。返回 `{bytes, encoding:'pcm-s16le', sampleRate, channels, durationMs}` | 麦克风需 `audio.capture` 和系统授权，当前播放需 `audio.current`，文件需 `audio.decode` 和可读句柄 |

`files.on('dropped')` 需 `files.read`，只向发起拖放的插件页面提供 `{view, files}`。剪贴板和导出仍要求宿主确认的交互和授权。

音频采集由明确的前台用户操作发起。宿主在采集前说明插件、来源、时长和已授权的网络目的地，显示采集状态并提供停止操作，限制时长、数据量和同时运行数。样本默认留在内存。字节一旦交给代码，插件可以自行复制、处理或保存在它的私有空间。宿主限制每条出站接口的权限，导出文件要求用户选择目标，网络请求要求目标域授权。授权提示以这一实际数据边界为准。系统音源、解码能力和设备状态由 `host.getInfo()` 报告。

## 6. 网络和服务账号

| 接口 | 输入与结果 | 权限 |
| --- | --- | --- |
| `http.request(request)` | `{url, method, headers?, body?, responseType:'json' \| 'text' \| 'bytes'}` → `{status, headers, data}`。响应头仅返回允许字段 | `http.request`，按 HTTPS 目的、路径、方法和响应大小限额 |
| `accounts.list(provider)` / `accounts.connect(provider)` | 列出用户授权给本插件的连接，或经宿主交互完成连接。返回 `{ref: Handle, provider, label, state}` | `accounts.connect`，按服务授权。显示名供界面使用 |
| `accounts.disconnect(connection)` | 解除这个插件对连接的授权，取消该连接上的请求 | `accounts.connect`，由宿主确认；服务的全局登出在应用账号页操作 |
| `accounts.request({route, connection?, params?, query?, body?})` | 使用获准的服务路由返回 `{status, data, retryAtMs?}`。标记允许访客的路由可省略连接 | `accounts.request`。路由限制服务、请求参数和可返回的字段 |

公开事件为 `accounts.on('connectionChanged')` 及 `accounts.on('sessionChanged')`。前者需 `accounts.connect`，只发送本插件已授权的连接引用和状态。后者向具有账号范围数据权限的插件发送应用音乐库当前会话代际。B 站和网易云等既有服务沿用现有认证、请求签名和限流。插件自行选择路由及参数，处理上游业务响应。请求代理负责校验目标地址、DNS 结果、重定向、方法和大小，公共请求不接受 `Cookie` 或 `Authorization`。认证凭据、签名参数及认证响应头由宿主管理。

第三方可在签名目录的 `serviceDescriptors` 加入受审核的 OAuth2 公共客户端或用户提供 API 密钥的服务。一个服务描述包含 `id`、`label`、`auth` 和 `routes`。

| 字段 | 约定 |
| --- | --- |
| `auth.kind: 'oauth2-pkce'` | 提供 HTTPS `authorizeUrl`、`tokenUrl`、公开 `clientId` 和 `scopes`。宿主管理标准授权码 + PKCE S256、一次性 state、桌面 loopback 回调、凭据加密存放、刷新和撤回 |
| `auth.kind: 'api-key'` | 定义 `promptLabel` 及审核过的凭据附加方式，支持 `Authorization: Bearer` 或一个指定的服务头。用户在宿主弹窗录入，包中无私钥 |
| `routes[]` | `{id, origin, pathTemplate, method, guest?, parameters, response}`。参数只可填入已验证的路径或查询及正文，`response` 声明允许转发的 JSON 字段，响应过滤由宿主执行 |

插件通过审核后的 `provider` 和 `route` ID 请求能力。目录变更授权地址、服务范围或访问操作时，宿主使旧授权失效并提示用户确认。第三方描述走通用连接器。应用原有的专用网页登录、Cookie 和签名操作由原连接器处理，供获准的路由使用。

| 内置服务路由 | 认证与返回约定 |
| --- | --- |
| `bilibili.hotsearch` | 支持访客。走共享限流，转发榜单原始词条字段及经允许的标签数据。 |
| `bilibili.personalized-feed` | 需要 B 站账号连接。宿主完成签名、会话校验和限流，插件提供允许的分页参数，接收结构化的分页数据和视频字段。 |
| `netease.daily-songs` | 需要网易云连接。宿主校验当前会话并附加凭据，转发允许的歌曲列表字段及安全的错误码。插件解析响应并负责日期、快照及匹配策略。 |

## 7. 私有数据、任务和插件协作

| 接口 | 输入与结果 | 权限 |
| --- | --- | --- |
| `storage.get(keys, options?)` / `storage.scan({prefix?, cursor?, partition?})` | 包读取自身命名空间的 `{key, value: Json, revision}` 或分页项。分区可按设备、当前应用账号或获准的连接 | 本插件；分区目标由宿主绑定 |
| `storage.commit({partition?, set?, delete?, expected?})` | 批量比较版本后原子更新，返回新版本或冲突。更新包时可执行幂等迁移 | 本插件；配额及迁移失败回滚 |
| `tasks.schedule({id, command, args?, atMs, repeatMs?})` | 安排声明的本插件命令，返回任务 ID；同 ID 更新同一任务。长任务用取消信号和存储保存可恢复进度 | `tasks.background`，按任务数量、频次和资源预算 |
| `tasks.list()` / `tasks.cancel(id)` | 管理自己的任务和执行状态。应用恢复时调度仍有效任务 | `tasks.background` |
| `extensions.provide({contract, version}, handler)` | 注册显式版本化的可协作服务。处理函数接受 `{method, input: Json}`，返回经过契约校验的 `Json` | `extensions.provide`，限定契约名 |
| `extensions.list(contract)` / `extensions.call({provider, contract, version, method, input})` | 枚举已启用且可见的提供方，按版本调用其公开接口 | `extensions.call`，限定契约和提供方。调用方权限不从提供方继承 |

公开事件为 `tasks.on('changed')` 和 `extensions.on('providersChanged')`，分别需 `tasks.background` 和 `extensions.call`，提供本插件的任务状态和可见提供方。任务不能在插件停用、授权撤销、账号变化或宿主退出后沿用旧会话。定时任务由运行中的应用调度，可对错过的触发合并恢复；时间窗的业务算法仍由插件实现。私有数据默认保留在本机，停用时保留，卸载时按用户选择清理。写入音乐库的数据按现有同步和移除规则管理。插件间服务消息经过大小、调用次数、嵌套深度和超时限制。协作接口不会转发原调用的用户动作或授权令牌。

宿主可消费以下标准来源契约。第三方来源使用 `extensions.provide` 注册，由用户启用并在搜索来源选择器选择。外部结果以公开来源标识进入宿主查找或匹配流程。

| 契约（版本 1） | 方法及输入 | 结果 |
| --- | --- | --- |
| `catalog.video-search` | `search({query:string, cursor?:Cursor})` | `Page<{source:{provider:string, videoId:string, partId?:string}, title:string, uploader?:string, durationMs?:number}>` |
| `catalog.recording-search` | `search({query:SongIdentity, cursor?:Cursor})` | `Page<{id:string, song:SongIdentity, releaseDate?:string}>` |
| `catalog.lyrics-search` | `search({query:SongIdentity, cursor?:Cursor})` | `Page<{id:string, song:SongIdentity, lines:LyricLine[], instrumental?:boolean}>` |

提供方 ID 随结果附加并与其候选身份绑定。宿主只从受支持且能验证的音源生成可播放引用。读取外部结果不会直接更改音乐库或已选歌词。

## 8. 权限清单格式

每项权限声明采用 `{name, required?, platforms?: Platform[], scope?}`。`required` 省略时为 `true`。`platforms` 省略时适用该版本声明的全部平台，填写时只允许该版本声明的目标平台。当前平台不在权限范围内时，该权限不可请求。适用于当前平台的必需能力如果缺少系统实现，该版本不兼容；可用能力所需设备暂时缺失时，通过能力查询和调用错误报告。用户拒绝必需权限后可以保留已安装状态，启用与更新须等待授权或选择兼容版本。可选权限可以在遇到对应用户操作时请求。一个权限名在清单中只出现一次，多项授权范围合并在同一项中。

| 权限组 | `name` 值 | `scope` |
| --- | --- | --- |
| 界面 | `views.open`、`workspace.notify`、`workspace.external` | 前两项使用默认范围，外链可限定到 HTTPS 来源 |
| 播放 | `player.read`、`player.control`、`player.queue.write` | 控制和队列支持按上文动作白名单声明。宿主控制时效和上下文 |
| 音乐数据 | `catalog.search`、`library.read`、`library.write`、`metadata.read`、`metadata.write`、`lyrics.read`、`lyrics.write`、`chapters.read`、`chapters.write`、`statistics.read` | 曲库查询和写入可限定对象类型、目标和动作。章节能力固定为当前分 P，实际目标由令牌约束 |
| 下载 | `downloads.read`、`downloads.request`、`downloads.manage` | 管理按动作授权，宿主按账号和任务句柄限制范围 |
| 用户资源 | `files.read`、`files.write`、`clipboard.read`、`clipboard.write`、`audio.capture`、`audio.current`、`audio.decode` | 按声明的文件或内容类型、音源和最长样本限制，加上本次用户授权 |
| 服务 | `http.request`、`accounts.connect`、`accounts.request` | 分别为 `{allow:[{origin, pathPrefix, methods}]}`、`{providers: string[]}`、`{routes: string[]}` |
| 后台与协作 | `tasks.background`、`extensions.provide`、`extensions.call` | 后台任务声明允许的本地命令；协作声明允许的契约及调用目标 |

每项调用由权限、授权范围、平台能力、实例状态和本次上下文共同决定。权限新增或范围扩大时重新确认，原签名权限声明和用户的实际授予分别存放。仓库内部绑定层统一使用上述字段，与页面桥接共享输入校验、会话校验和调用统计。
