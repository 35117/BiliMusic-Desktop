# BiliMusic 插件框架优化方案

评审稿 · 范围为 P0 和 P1

本方案沿用两个已确认的决定。**1A** 要求已安装插件在可信目录到期时停止运行。**2A** 要求以一次确认展示主插件及依赖的作者、版本和权限，由用户决定是否安装可选依赖、授予可选权限。P2 只保留接口扩展点。

本次交付以新版插件平台首次发布为起点。现有插件迁移至新平台，并保留账号和歌曲数据。验收从新版签名包、目录及 SDK 开始，无需重放已上线的文件式包或向旧客户端投影新版目录。

设计基线为 `5b20f04` 及本轮启动时的工作区。沿用独立 QuickJS 子进程、插件 WebView、能力网关、签名市场和 SDK。各阶段当前状态、验收证据与回退点在实施记录持续更新。 [实施记录](OPTIMIZATION_PROGRESS.md)

## 1. 整体架构演进

```text
现有
  签名目录 → 安装记录 → 按交互启动 QuickJS 子进程 → 能力网关 → 现有业务用例
  应用壳 → 原生插件 WebView → 页面消息 → 插件逻辑或能力网关
  作者工具 → 本地签名目录 → 调试宿主

目标
  官网 / Gitee → 可信目录快照 → 安装计划与授权事务 → 已安装版本
  已安装版本 → 声明索引 → 现有导航 / 槽位 / 设置 / 提供方列表
                             ↓ 用户交互或首次查询
                   实例监督器 → 平台执行容器 → 能力网关 → 现有业务用例
       应用壳 → 原生插件 WebView → 私有页面消息 ───────┘
                             ↑
                   原生资源通道 → 受限图片读取
       作者工具 → 独立开发会话 → 核验候选 / 事务切换 / 可回退的设置
```

| 选型 | 对比与决定 |
| --- | --- |
| 计算隔离 | 桌面沿用按活动插件创建的 QuickJS 子进程。移动端按活动插件分配可中断的解释器线程，沿用同一 SDK 和消息协议，执行限制覆盖时间、堆栈和堆内存。线程方案的 native 崩溃边界是应用进程。自定义页面需要单独验证脚本失控、页面回收以及主界面和原生桥的隔离。参考 [VS Code Extension Host](https://code.visualstudio.com/api/advanced-topics/extension-host) 和 [Obsidian 生命周期](https://docs.obsidian.md/plugins/guides/lifecycle-management)。 |
| 通信与资源 | 沿用版本化的长度前缀消息与私有页面消息，控制消息使用有大小上限的 DTO。控制消息带请求 ID、截止时间及取消语义，调用身份由宿主连接确定。大图由原生通道提供页面本地 URL，避免远程图像经 JSON Base64 多次复制。直接给网页远程 URL 会绕开宿主的网络规则。参考 [VS Code Webview 资源授权](https://code.visualstudio.com/api/extension-guides/webview)。 |
| 加载 | 启动只读可静态验证的声明。点击命令、进入页面或首次调用选定的提供方时激活对应插件。主题、设置页和提供方枚举无需启动插件。既有授权事件保留并合并投递，适用插件须明确声明触发条件。参考 [VS Code Activation Events](https://code.visualstudio.com/api/references/activation-events) 和 [Obsidian 声明式设置](https://docs.obsidian.md/plugins/guides/migrate-declarative-settings)。 |
| 分发 | 官网与 Gitee 提供同一签名快照，保留现有包和 ZIP 验证。全端使用同一套新版目录信任链，采用离线根授权在线发布密钥、单调版本和严格到期。沿用现有发布链路，借鉴 [TUF 的密钥职责与一致快照](https://theupdateframework.github.io/specification/latest/)。 |
| 各端边界 | macOS、Windows、Linux、iOS、Android 手机／平板、车机／TV、鸿蒙都提供独立插件安装、执行和自定义页面。一个发布版本使用同一签名包及通用 SDK。作者用 `platforms` 声明支持范围，必要时通过 `minWebView` 为自定义页面指定更高的引擎要求。宿主校验实际引擎、应用版本和必需能力，并提供共用的参数、结果和错误语义。平台专有能力通过 `host.getInfo()` 查询。宿主管理导航、平台交互、数据提交及同步规则，推荐算法、来源数据和插件页面属于插件。 |

宿主可以提供跨多个插件可复用的业务流程，例如通过统一 DTO 执行视频匹配、写入歌词或入库。主程序不应根据每日推荐、B 站推荐等插件 ID 选择布局、字段或业务策略。声明排序、合并榜单、窄屏 Tab、主题和嵌入式页面过渡属于通用界面能力。插件调用同一用例时沿用用户手改保护、会话检查和现有同步规则。

## 2. 核心模块与接口设计

### 2.1 清单与版本

包保持 `bmplugin/1`。使用新增能力的可执行包声明 `hostApiVersion: 2`，并设置实际支持该契约的 `minAppVersion`。包清单和签名目录的支持平台必须一致。市场在安装前显示平台限制，原生宿主在安装及启动时重复校验。

| 字段 | 约定 |
| --- | --- |
| `contributes.configuration` | 可选。声明 `settingsVersion`、顺序、标题和字段。支持布尔、枚举、带范围的数字、有长度限制的文本。作用域为本设备或宿主绑定的本机账号。无字段时不生成设置入口。令牌和秘密不进入配置。 |
| `dependencies` | 可选，默认空。每项包含稳定插件 ID、SemVer 范围、`optional` 和可选平台限定。同一 ID 只允许一个活动版本。平台范围是当前包目标的子集。 |
| `minWebView` | 可选，以平台为键的自定义页面引擎版本。与签名目录一致。必需页面影响版本选择与运行，可选页面只影响页面能力。构建语法目标由 SDK 集中维护。 |
| `contributes.providers` | 可选。声明本地提供方 ID、版本化契约和展示名称。全局身份由插件 ID 与本地 ID 组成。宿主按契约查询声明索引，只在调用时激活。提供方还须申请对应注册权限，消费方申请限定契约及目标的调用权限。 |

```ts
type Platform = 'macos' | 'windows' | 'linux' | 'ios' | 'android' | 'car' | 'harmony'
type Scope = 'device' | 'account'
type SettingField = {key: string; label: string; scope: Scope} & (
  | {type: 'boolean'; default: boolean}
  | {type: 'enum'; values: readonly string[]; default: string}
  | {type: 'integer'; min: number; max: number; default: number}
  | {type: 'string'; maxLength: number; default: string}
)
interface ManifestV2 {
  format: 'bmplugin/1'
  hostApiVersion: 2
  minAppVersion: string
  platforms: readonly Platform[]
  // id、version、entry 和权限结构沿用现有规范
  dependencies?: readonly {id: string; range: string; optional?: boolean; platforms?: readonly Platform[]}[]
  contributes?: {
    // 现有 commands、views、slots、themes 等贡献照常支持
    configuration?: {settingsVersion: number; fields: readonly SettingField[]}
    providers?: readonly {id: string; contract: string; title: string}[]
  }
}
```

### 2.2 运行隔离、诊断与资源（P0）

一个活动实例绑定包版本、摘要、激活代次和需要的账号会话。相同实例的同时首次激活合并为一次。停用先撤销对外能力，取消未完成调用，再给可选停用钩子执行机会。停用请求起算共用 500 ms，超时强制终止并记录回收耗时。旧实例的异步结果不能写入新实例或新账号。已经进入原子提交的操作沿用原服务的提交与冲突语义。页面隐藏、关闭以及停用分别管理暂停、回收与整实例失效。

```ts
type StopReason =
  | 'disable' | 'update' | 'uninstall' | 'revoke'
  | 'accountChanged' | 'safeMode' | 'quit'
type Activate = (sdk: PluginSDK) => void | Promise<void>
type Deactivate = (context: Readonly<{
  reason: StopReason
  deadlineMs: number  // 宿主计算的剩余预算
}>) => void | Promise<void>

interface ArtworkResolution {
  url: string
  width: number
  height: number
}
interface ArtworkViewAPI {
  resolveArtwork(ref: ArtworkRef, options?: {signal?: AbortSignal}): Promise<string | null>
  resolveArtwork(ref: ArtworkRef, options: {
    metadata: true
    size?: 'thumbnail' | 'preview'
    signal?: AbortSignal
  }): Promise<ArtworkResolution | null>
  releaseArtwork(url: string): Promise<void>
}
```

- **隔离与诊断**。保留安全模式和单插件冷却。同一 ID 与摘要连续故障集中出现时暂停该版本，由用户主动重试。任务失败记录插件 ID、版本、阶段、错误码、耗时和限额，追踪号用于串联事件。日志有独立配额，过滤请求正文、凭据、账号标识、绝对文件路径。插件详情能识别过期、撤权、崩溃、限额和不兼容，并给出相应操作。
- **图片链路**。页面按可见区请求，原生使用现有出口约束、响应大小和尺寸校验读取 JPEG、PNG、WebP。返回仅本页面可读取的受控 URL。当前可见区优先，预览图只在有实际需求时获取。离开列表、关闭页面、撤权或换账号会取消未完成请求并回收。SDK 上传的包内处理结果也走同样的页面资源寿命。起始预算为每页 8 MiB、每实例 16 MiB、全宿主 64 MiB，同时计入读取中的预留和已发放资源，按压缩体积及像素上界估算。单页与全局分别设并发上限。资源池统计只代表宿主管理的资源，WebView 解码内存另行采样。
- **边界执行**。由原生层验证实例、页和账号归属，句柄不能跨插件、跨页或跨重开使用。资源读取不占插件命令执行队列。原生容器持续校验 CSP、导航和系统能力边界，已签名插件仍受权限和配额约束。

### 2.3 桌面目录、安装状态与恢复（P0）

`trust-desktop.json` 由离线恢复根签名，指明当前 `epoch`、在线密钥 ID、用途和有效期。全端共用的 `catalog-v4.json` 签名载荷含 `schemaVersion`、`epoch`、`revision`、`issuedAt`、`expiresAt`、发布版本、作者和撤回集合。官网公开的 `index-v4.json` 与签名载荷一致。沿用现有包摘要寻址和资源完整性校验。

- 可信状态原子持久化 `(epoch, revision, digest)` 及已生效的撤回集合。旧版本不可回放，同纪元同修订异摘要拒绝。新纪元的可信声明先落盘，匹配目录尚未抵达时进入隔离等待。撤回只有累加，修复通过新版本和新摘要发布。
- 刷新离开启动热路径。已验签的未过期快照允许离线运行。过期、撤回、信任提升或完整性失败时，原生立即停止相应的可执行实例，关闭页面并拒绝新的激活与能力调用。到期同时在定时器、唤醒与每次鉴权校验，防止睡眠跨过到期时间。有条件时检测系统时钟回拨并提示校时。应用主体、设置、已保存的歌曲资料和可用的声明端仍可工作。
- 发布按包与资源、签名载荷、公开索引的顺序切换。每个镜像可独立验真，读取时不拼接两个来源的快照。安装和更新继续使用现有包验证、权限对比和候选准备路径。用户选择回退时，只切换到仍在当前可信目录中的允许版本。

### 2.4 作者工具、设置与迁移（P1）

复用 `packages/plugin-tools` 的命令及监听器。工具可安装到独立作者项目，SDK 类型、验证规则与发布时使用的契约相同。开发宿主以单独的应用数据目录启动，使用本机短期会话与临时签名。保存后由工具去抖构建、校验并提交候选版本，宿主自动重载。候选准备或设置迁移失败时保留当前正常实例及设置，错误显示到对应作者会话。实际的生产账号、权限记录、市场统计不参与开发环境。

```ts
interface SettingsSnapshot<T> {
  version: number
  revision: string
  values: Readonly<T>
}
interface SettingsAPI<T> {
  read(): Promise<SettingsSnapshot<T>>
  update(input: {expectedRevision: string; patch: Partial<T>}): Promise<SettingsSnapshot<T>>
  onChanged(handler: (snapshot: SettingsSnapshot<T>) => void): Disposable
}
type MigrateSettings = (input: Readonly<{
  from: number
  to: number
  values: Record<string, unknown>
}>) => Record<string, unknown> | Promise<Record<string, unknown>>
```

自动生成的设置页和 SDK 更新共用原生校验和 CAS。迁移走现有 `prepare` 的隔离预检，宿主提供只读原快照，禁止特权副作用。候选设置与版本指针作为同一提交单元。迁移后的快照重验字段和作用域，提供回退快照。回退会列出高版本新增设置的影响并保留备份。通用私有存储仍走现有 API，无法直接覆盖设置的保留键空间。插件设置不因启用此框架而加入云同步。开发页支持原生 WebView 的源码映射调试，逻辑进程提供带阶段和源码位置的日志。

### 2.5 依赖计划与跨插件协作（P1）

安装计划基于一个经验证的目录快照和本地安装修订生成。SemVer 解析校验平台、应用版本、所需授权和撤回状态，优先保留满足约束的已装版本。必需依赖冲突或成环时返回具体依赖链，可选依赖可拒绝或在不满足约束时跳过。计划以单页展示所有参与插件的作者、版本、来源和权限变化。全部下载、校验、预检成功后再提交活动指针和授权。提交前快照、账号或本地安装状态变化时，返回计划过期并重新确认。删除或停用必需依赖前展示受影响插件。

```ts
interface InstallPlan {
  id: string
  snapshotDigest: string
  installRevision: string
  packages: readonly {
    id: string
    author: {id: string; name: string; homepage?: string}
    version: string
    digest: string
    required: boolean
    grants: readonly PermissionChange[]
  }[]
}
interface InstallPlanner {
  preview(target: {id: string; version?: string}): Promise<InstallPlan>
  apply(planId: string, consent: {
    optionalDependencyIds: readonly string[]
    optionalGrants: readonly GrantSelection[]
  }): Promise<void>
}
interface ExtensionAPI {
  list<K extends ContractId>(contract: K): Promise<readonly ProviderInfo<K>[]>
  call<K extends ContractId>(provider: ProviderRef<K>, input: Input<K>, options?: CallOptions): Promise<Output<K>>
  provide<K extends ContractId>(localId: string, contract: K, handler: ProviderHandler<K>): Disposable
}
```

提供方调用传输有大小上限的 DTO，宿主校验两方权限及实例状态。超时、停用和撤权取消当前调用。先拒绝提供方处理函数内再次跨插件调用，避免递归等待和权限传递。以 `catalog.lyrics-search@1` 验证整个链路。歌词选择器沿用既有预览和提交路径，插件只返回候选；内置来源故障和第三方故障分别处理。章节编辑器独立验证自定义页面，以及使用通用读写、冲突检测和同步提交能力。

### 2.6 拟调整目录

```text
src-tauri/src/
  plugin_runtime/                         复用进程、消息、页面、prepare
  interface/
    plugin_platform.rs                    实例交接和现有鉴权
    plugin_supervision.rs                 监督、冷却、安全模式
    plugin_pages.rs
    plugin_artwork.rs                     新增，页面资源与配额
  infrastructure/plugins/
    publication.rs                        现有发布入口
    desktop_trust.rs                      新增，桌面信任与快照
    install_plan.rs                       新增，依赖求解和授权计划
    settings.rs                           新增，设置校验与迁移事务
src/features/
  plugins/                                复用通用布局、设置与提供方接线
  settings/                               市场、安装计划和诊断入口
  lyrics/TrackLyricsDialog.tsx              调用版本化歌词候选契约
packages/
  plugin-sdk/                             单一契约、类型、原生页面 SDK
  plugin-tools/                           现有 CLI、开发连接与测试夹具
scripts/plugins/                          生成全端共用的 v4 签名目录
website/                                  复用公开市场路由与统计
plugins/desktop/                          各插件独立升级与回归
```

现有文件仍按各自层级持有职责。IPC 不承担依赖求解或数据迁移，仓储不引用页面和 SDK。可在现有能力表中注册新契约，P2 的逻辑调试协议及更丰富的跨插件调用保留接入点。

## 3. 兼容性与迁移方案

| 破坏性变更或行为变化 | 迁移和回退 |
| --- | --- |
| 严格过期与撤回会停止一个已安装、已启用的插件。离线时间超过有效期也会触发。 | 保留安装和设置，标注暂停原因。刷新到合法快照后可使用。新版客户端的信任地板不可随回退降低。 |
| 原页面可见的图片地址变为短寿命、本页面拥有的 URL。 | `resolveArtwork(ref)` 保留原调用形状，旧调用直接赋给 `img.src` 可继续。持久保存旧 URL 或跨页复用的代码改为保留引用并重新获取。SDK 明确空值及取消语义。 |
| 新版插件要求新的宿主契约。 | 现有插件迁移并以新签名发布。市场显示最低宿主版本与适用平台。沿用稳定插件 ID，保持对应的作者署名、评分和下载统计。 |
| 权限扩张和新必需依赖都可能暂停自动更新。设置结构升版后旧代码也可能无法读取。 | 权限变更与依赖合并成一次确认，已有授权按已同意的范围继承。设置先预检，提交时保留旧快照。回退使用匹配该版本的快照，提示覆盖范围。旧插件未声明新字段时不增加迁移负担。 |
| 新版协作 API 对调用链深度、响应尺寸与等待时间施加限制。 | 使用独立、可取消的提供方调用。拉取大结果使用已定义的分页契约。调用失败时保留宿主原有来源。 |

- **每日推荐**保留内嵌页面、网易云登录入口、更换视频样式和当前匹配行为。封面异步加载，优先使用推荐源的歌名、歌手、专辑和封面。命中后走已有歌词匹配和信息写入流程，用户手改使用现有写入保护。覆盖无封面和未匹配状态。
- **B 站推荐**迁移到原生图片通道。保留主题背景、自动续载、单／双栏及选中态。打开队列或歌词时按现有槽位调整空间和焦点。旧页面过渡及返回滚动位置回归。
- **B 站、QQ 音乐、网易云热搜**维持三个单独的可执行插件，复用同一槽位的集合规则。宽窗口根据空间并列，窄窗口有多项时切换 Tab。每个签名包在所有作者声明的平台使用同一套插件逻辑。
- **Lantern 主题和章节编辑器**继续作为零执行主题与第三方代码示例。主题资源按声明读取，章节编辑器通过 SDK 保存并沿用现有章节同步，不增加宿主插件特判。

## 4. 分阶段实施与验收

每阶段先固定源码和测试资料的可恢复点，再验证候选。保存源码摘要、运行环境、测试脚本、原始结果和偏差。每阶段通过后再开启下一阶段；失败时回到可用快照或关闭对应新能力。签名、目录、账户和构建全用本地隔离资料验收。

| 里程碑 | 改动范围 | 可独立验收的门槛 |
| --- | --- | --- |
| **M1 · P0 运行隔离、诊断** | `plugin_runtime/`、`plugin_platform.rs`、`plugin_supervision.rs`、共享诊断和插件详情。 | 0／6／20 个已启用未使用的插件，各做基线、候选冷启动各 30 次。首个可交互帧同时满足 P95 增量 ≤50 ms 且 ≤10%，此时 worker 为 0。死循环、崩溃、队列超限下播放继续，第二个插件仍能响应。停用超过 500 ms 启动强制回收，单列 OS 回收时间。账号切换不接受旧结果，安全模式跨重启生效。已有 Mac ARM 证据见实施记录。 |
| **M2 · P0 原生资源** | `plugin_pages.rs`、`plugin_artwork.rs`、`plugin_io.rs`、SDK 页面入口、日推和推荐视图。 | 用同一列表和固定快慢图片源测试。慢图不能挡住文字或快图；300 行含快速滚动，点击到可见反馈 P95 ≤100 ms。验证旧 API、同页释放、跨页句柄拒绝、尺寸和并发限额，换号与关闭后在途请求取消。50 次开关和滚动后页面、句柄和原生资源预算回到起始值，另记 WebView RSS 趋势。 |
| **M3 · P0 分发与平台** | `publication.rs`、`desktop_trust.rs`、目录生成、官网静态路由、各端执行与页面容器。 | 用本地双镜像验证过期、断网、睡眠跨期、撤回、纪元提升、重放、错误签名及提交中断。同一包可在所声明的端安装并运行。桌面限定包在手机和平板端显示原因，原生拒绝安装。逐端验证嵌入导航、系统权限、主应用桥隔离和异常回收。Android 车机同时验证支持基线的旧 WebView 和现代 WebView。Windows 本轮按用户要求暂缓原生运行验证。 |
| **M4 · P1 作者工具与设置** | `packages/plugin-tools/`、`packages/plugin-sdk/`、`settings.rs`、插件设置页及现有 `prepare`。 | 用独立目录安装工具和 SDK，完成初始化、类型检查、测试、构建与本地安装。同一源码和锁文件两次打包摘要一致。真实宿主保存代码或页面后自动加载新版本，固定小夹具 20 次重载 P95 ≤3 秒，无需重启；错误候选保留上一版。覆盖并发设置写入、两账号隔离、迁移失败、退出中断和版本回退。 |
| **M5 · P1 协作与迁移** | `install_plan.rs`、市场授权页、提供方索引、歌词选择器、现有插件。 | 用外部作者的歌词提供方验证“打开选择器可发现、首次搜索才激活、宿主保存”。覆盖版本冲突、必需依赖成环、可选项拒绝、事务中断及权限扩张重新授权。用固定宿主分别升级及回退插件。截图比对日推、推荐与热搜的导航、窄窗、单双栏、明暗主题、队列覆盖、手机 Tab 和旧车机插件页面。架构检查禁止宿主新增按插件 ID 分支、禁止插件导入宿主私有模块。 |

## 5. 风险与待确认事项

| 风险 | 应对 |
| --- | --- |
| 原生 WebView 的辅助进程配置不同。QuickJS 的隔离证明无法用于页面脚本。 | 单独验证页面卡顿时的导航恢复、播放响应和容器回收。某个平台无法满足要求时，准确收窄可执行页面支持范围。 |
| 到期会暂停长期离线或睡眠后唤醒的桌面插件。延长有效期也会延长未收到撤回信息的客户端还能使用旧快照的时间。 | 签名续期自动化，发布前验证两个镜像，页面可查看暂停原因及刷新入口。使用系统时钟和本地单调记录做合理性检查。时钟或系统资料被本机完全控制是风险边界。 |
| 镜像传播不同步。密钥轮换与包回退也可能同时发生。 | 先上传不可变包并检查两镜像，分别验签后切换索引。固定可信版本地板和撤回集合。业务回退通过发布一个合法的更新快照完成。 |
| 设置迁移与安装计划并发会覆盖用户刚做的操作。 | 宿主校验预期修订，在同一提交边界更新指针、授权与设置。保留上一可用快照，回退前展示受影响设置。 |
| 一次确认的依赖多时，关键权限容易被折叠信息淹没。 | 默认展开新增敏感权限和依赖作者。可选项可单独拒绝。计划变化时重新生成清单。 |

**签名目录续期策略**

- 目录最大有效期为 90 天。剩余 30 天时续签，两次常规续签至少相隔 7 天。在线密钥授权默认有效 365 天，目录不得晚于授权到期。
- 已分发的 0.4.8 build 3 校验上限为 14 天。官网和 Gitee 在客户端过渡期间继续使用 14 天目录，剩余 7 天时续签。两种时效均沿用签名目录严格到期和一次依赖确认策略。
