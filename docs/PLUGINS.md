# BiliMusic 插件开发

用户在「设置 → 插件」搜索、安装和管理插件。官网 `/plugins` 展示同一份目录，包括作者主页、截图、平台支持和更新记录。

## 创建和提交新插件

新插件和后续版本使用 `.bmplugin`，由作者在 `manifest.platforms` 声明支持的客户端。主题也使用相同的包格式。参见[插件开发者指南](plugin-platform/DEVELOPER.md)和[签名、权限及投稿流程](plugin-platform/PACKAGE.md#作者和维护者工作流)。

已发布的 JSON 声明包作为历史版本保留，供现有客户端读取。新版本停止使用声明包格式，也停止按该格式收录投稿。

## 旧声明参考

社区插件可以提交主题，宿主读取插件声明并渲染界面。插件包是 UTF-8 JSON，最大 64 KiB。播放器、数据库、登录和原生接口由宿主管理。主题可以声明强调色，BiliMusic 按浅色与深色背景调整实际色值以保证对比度。五个官方热搜和推荐插件通过各自保留的 ID 使用宿主内置提供商。

复制 [灯笼主题示例](../plugins/packages/bilimusic-examples.lantern/1.0.0.json)，保存为 `plugins/packages/<作者>.<名称>/1.0.0.json`。作者与名称使用小写字母、数字及连字符，以字母开头，以字母或数字结尾，每段最长 48 字符。发布版本使用三段数字。

[插件声明 JSON Schema](../plugins/plugin.schema.json) 为支持 JSON Schema 的编辑器提供校验和补全。可在 VS Code 的工作区设置中关联版本文件；`plugin.json` 是独立的市场资料。

```json
{
  "json.schemas": [
    {
      "fileMatch": ["/plugins/packages/*/*.json", "!/plugins/packages/*/plugin.json"],
      "url": "./plugins/plugin.schema.json"
    }
  ]
}
```

```json
{
  "schemaVersion": 1,
  "id": "your-name.dusk",
  "version": "1.0.0",
  "contribution": {
    "kind": "theme",
    "tokens": {"accent": "#A66339"}
  }
}
```

| `contribution.kind` | 可提交的声明 | 样例 |
| --- | --- | --- |
| `theme` | `tokens.accent` 为六位十六进制颜色 | [灯笼主题](../plugins/packages/bilimusic-examples.lantern/1.0.0.json) |
| `rankedList` | 官方热搜插件声明宿主 `provider` | [B 站热搜](../plugins/packages/bilimusic.bili/1.0.0.json) |
| `recommendation` | 官方推荐插件声明宿主 `provider` | [每日推荐](../plugins/packages/bilimusic.daily/1.0.0.json) |

### 在浏览器预览旧声明

需要 Node.js 22+。从仓库根目录运行以下命令，打开终端显示的 `127.0.0.1` 页面。省略文件参数时使用 B 站热搜示例。

```sh
node scripts/plugins/preview.mjs plugins/packages/bilimusic-examples.lantern/1.0.0.json
```

- 修改 JSON 后点击「重载声明」。预览与目录构建共用声明校验。
- 在桌面、手机、车机 / TV 尺寸分别检查深浅色和键盘焦点。车机模式在榜单内支持四个方向键。
- 榜单和推荐可以切换加载中、过期缓存、空列表和请求失败。点击条目可检查发给宿主的搜索参数。预览全程使用本机示例数据，使用真实账号测试前请先准备单独的开发环境。
- 主题预览显示原始色样。实际控件对比度、原生状态栏、旧 WebView 和设备遥控器由应用测试验证。

### 旧目录的文件结构

下面的路径以 [BiliMusic 插件收录仓库](https://github.com/licpp/BiliMusic-Plugins) 为根目录，用于核对已发布的声明包和市场资料。

1. 新作者增加 `plugins/authors/<作者>.json`。填写 `id`、`name` 和 `description`，可选 HTTPS `homepage`。后续版本复用同一作者 ID。
2. 为插件增加 `plugins/packages/<插件 ID>/plugin.json`。填写 `id`、`name`、`description`、`author`、`category`、`keywords` 和 `releases`。`releases` 每条记录包含 `version`、`minAppVersion`、`platforms`、`permissions` 和 `changelog`。主题填 `category: "theme"` 及 `permissions: []`。平台值为 `macos`、`windows`、`linux`、`ios`、`android`、`car`、`harmony`，请填写已验证的目标。
3. 可选 `icon` 与 `screenshots` 使用 `assets/<插件 ID>/<文件名>`，对应文件放在 `plugins/assets/` 下。使用 PNG、JPEG 或 WebP，单图最大 3 MiB。作者简介、说明和更新记录使用纯文本，截图请使用可公开分发的素材。
4. 运行 `node scripts/plugins/catalog.mjs validate`，确认声明、版本、图片与目录一致后发起 PR。修改已发布的包时创建新版本并保留旧版，维护者负责审核和签名。

## 在桌面开发版测试安装

进入作者项目运行 `bilimusic-plugin dev`，然后在已安装依赖的 BiliMusic 宿主源码根目录，复制其输出的 macOS/Linux 或 PowerShell 启动命令。命令包含临时恢复公钥、回环目录地址和会话标识，宿主用该标识隔离开发资料。CLI 只监听本机，修改项目后会重新打包和推进目录修订。

在「设置 → 插件」搜索并安装，检查启用、停用、测试更新和卸载。双源切换、各版本投影和回退验收见[本机目录回归](plugin-platform/DEVELOPER.md#本机目录回归)。页面发布前，按支持平台检查实际引擎及原生能力。

## 维护与发布

插件签名密钥与安装程序更新密钥独立管理。公开的发行客户端固定信任插件注册表公钥。在 GitHub 仓库的 Settings → Secrets and variables → Actions → Variables 配置 `BILIMUSIC_PLUGIN_PUBLIC_KEY`，值用 `node scripts/plugins/catalog.mjs public-key --public-key <public.pem>` 生成。本地构建正式客户端时向构建进程传同名环境变量。私钥只放在维护者的密钥库或受保护的发布环境，PR 与常规预览使用临时测试密钥。

### 新版桌面目录

七个平台通过 `BILIMUSIC_PLUGIN_DESKTOP_RECOVERY_PUBLIC_KEY` 固定信任 v4 的离线恢复根。恢复根只签发带有效期和纪元的在线密钥授权，日常续签使用被授权的在线密钥。缺少有效根公钥的客户端会停用插件执行，并在市场显示尚未配置。

```sh
node scripts/plugins/catalog.mjs trust-desktop --epoch <纪元> \
  --not-before <ISO日期> --expires <密钥授权到期日期> \
  --public-key <在线公钥.pem> --recovery-private-key <离线恢复私钥.pem> \
  --output <授权文件.json>
node scripts/plugins/catalog.mjs build-desktop-v4 --source <收录目录> \
  --private-key <在线私钥.pem> --recovery-public-key <离线恢复公钥.pem> \
  --trust <授权文件.json> --output <候选目录> \
  --previous <上一版v4目录> --revision <修订号> --expires <ISO日期>
node scripts/plugins/catalog.mjs verify-desktop-v4 --directory <完整候选目录> \
  --recovery-public-key <离线恢复公钥.pem>
```

首次签发 v4 使用 `--first-release --revision 1`。有已发布 v3 投影时，加 `--predecessor-v3 <上一版v3目录> --desktop-public-key <v3公钥.pem>`，核对旧桌面包摘要和撤回记录。轮换在线密钥时提高纪元，可重新从修订号 1 开始。一个纪元内续签使用原授权文件和更高修订号。当前签发工具和下一版客户端允许的最长目录有效期为 90 天。在线密钥授权默认有效 365 天。目录不得晚于授权到期。已分发的 0.4.8 build 3 会拒绝超过 14 天的目录，官网和 Gitee 在客户端更新前继续发布 14 天目录。

可在隔离的签发环境定期运行 `renew-desktop-v4`。它校验上一版签名、网站索引和全部插件包，使用原纪元和在线私钥生成更高修订号的候选，保留撤回记录和包字节。默认剩余 30 天时触发，距离上次签发至少 7 天。到期不足一天或已经到期时可提前恢复。用 `--snapshot-days 14` 保持 build 3 兼容，此时剩余 7 天触发。密钥授权无法延长目录时应轮换密钥。

```sh
node scripts/plugins/catalog.mjs renew-desktop-v4 --previous <当前目录> \
  --output <候选目录> --private-key <在线私钥.pem> \
  --recovery-public-key <离线恢复公钥.pem>
```

使每个镜像的包和资源先可读，再切换 `trust-desktop.json`、`catalog-v4.json` 和 `index-v4.json`。官网可用现有的目录原子切换，Gitee 可用一次提交提交完整产物。两个来源各自验证，保留旧版的签名投影及其包。新版桌面客户端一旦接受更高纪元，在对应签名目录抵达前会停用可执行插件。离线客户端可运行到本地签名目录到期。续签验证后重新按需激活。

维护者在已配置官网 SSH 和 Gitee Git 权限的本机运行 `npm run plugins:renew`。命令默认使用 `~/.config/BiliMusic/plugin-signing/v4/signing/private.pem` 和 `~/.config/BiliMusic/plugin-signing/v4/recovery/public.pem`，签名在本机完成，官网只收到三份公开目录文件。Gitee HTTPS 可直接使用本机已登录的 `gitee` CLI 认证。客户端过渡完成后使用 `PLUGIN_V4_SNAPSHOT_DAYS=90 npm run plugins:renew`。

自动续签工作流每 6 小时检查一次。默认兼容 14 天目录。客户端过渡完成后可把发布环境变量 `PLUGIN_V4_SNAPSHOT_DAYS` 设为 `90`。发布环境的 `PLUGIN_V4_AUTO_RENEW` 开关启用后，任务在带 `plugin-catalog-publisher` 标签的专用 Linux runner 执行。配置 `PLUGIN_WEBSITE_ROOT`、`PLUGIN_WEBSITE_URL`、`PLUGIN_MIRROR_GIT` 和 `PLUGIN_MIRROR_URL`，使脚本能访问官网的版本目录及 `current` 软链接、已有的 Gitee 仓库认证和各自的公开目录 URL。将在线私钥和离线根公钥文件路径分别配置为 `PLUGIN_V4_SIGNING_KEY_PATH` 和 `PLUGIN_V4_ROOT_KEY_PATH`。

所有官网目录发布操作共用 `PLUGIN_WEBSITE_ROOT/.catalog-publisher.lock`。脚本核对本地资料与两个公开来源，再验证两份候选，提交国内镜像的三份 v4 元数据。确认国内镜像可以完整验签后，原子切换官网 `current` 并复验。官网复验失败时，恢复原目录链接，已发布内容的修订号保持不变。国内镜像已前进一步而官网还在旧版时，重跑可恢复同纪元、同包和同撤回集合的单次续签。其他分歧应先核对两个已发布快照。回环验收命令为 `node --test scripts/tests/test_plugin_catalog.mjs`。

同一版本出现在 v3 和 v4 时，两份目录必须同步记录撤回。用同一份收录记录生成候选，两份目录各用自己的发布密钥。合并产物后，在 `verify-desktop-v4` 加 `--desktop-public-key <v3公钥.pem>` 验证旧目录的签名与共同版本的撤回状态。官网和 Gitee 都执行这项核对。声明式插件的撤回继续通过 v1 和 v2 的签名投影发布。

### 旧桌面客户端的 v3 投影

```sh
node scripts/plugins/catalog.mjs build --desktop-only --source <已审核的插件目录> \
  --private-key <桌面目录私钥.pem> --output <新版目录> \
  --previous <上一版桌面目录> --revision <修订号> --expires <有效期>
node scripts/plugins/catalog.mjs verify --desktop-only --directory <新版目录> \
  --public-key <桌面目录公钥.pem>
```

首次发布使用 `--first-release --revision 1`。部署时加入 v3 目录、索引和对应的包与资源。旧声明包和原签名目录按原文件保留。发布后用 `--url https://bilimusic.cn/plugin-registry/` 代替 `--directory` 验证官网，插件包可以独立于客户端更新。

### 旧声明目录的留档和恢复

1. **签名并核对产物。** 在维护者的发布环境运行 `node scripts/plugins/catalog.mjs validate`。从插件收录仓库的已审核提交构建候选目录。可使用上面的命令，并通过 `--source <收录仓库>/plugins` 指定源目录。使用生产私钥和未来有效期，并带 `--previous <上一版已签名目录>` 与递增的 `--revision`。第一版用 `--first-release`。运行 `verify --directory <候选目录> --public-key <public.pem>` 核对签名、文件和网站索引。
2. **同步国内镜像。** 在 Gitee `yoaker/BiliMusic-Plugins` 的 `main` 中，将同一候选的完整产物树放到 `plugin-registry/`，检查暂存内容仅含公开目录、包和图片，再提交并推送。Git 提交将目录和所引用文件同时生效。等 Gitee 的 raw 地址能读取新版本后再进入官网切换。
3. **切换官网目录。** 网站默认读取 `website/public/plugin-registry`。线上可把产物放在只读发布目录中，向容器配置 `PLUGIN_REGISTRY_PATH=/plugin-data/current`，挂载 `/plugin-data` 这个父目录。复制完整候选到新的版本子目录，确认容器能读取，然后原子切换 `current`。新旧目录均保留已经发布的包。
4. **验收两个来源。** 应用内用签名目录校验版本、有效期和包摘要，官网用同批生成的索引展示。发布 v2 时，核对 `catalog-v2.json` 和 `index-v2.json`，同时验收 v1 接口。分别核对两个来源，确保输出的 `revision` 与候选一致。再屏蔽 GitHub 验证浏览、安装与更新，最后模拟官网不可达验证 Gitee 回退。

```sh
node scripts/plugins/catalog.mjs verify --url https://bilimusic.cn/plugin-registry/ --public-key <public.pem>
node scripts/plugins/catalog.mjs verify --url https://raw.giteeusercontent.com/yoaker/BiliMusic-Plugins/raw/main/plugin-registry/ --public-key <public.pem>
```

目录必须在有效期之前续签。客户端在已安装插件时会定期检查撤回记录。修复错误发布时，使用更高 `revision` 重新签发目录，按需在 `plugins/registry.json` 的 `revoked` 追加 `{id, version}` 并发布修复版。用户可以恢复到目录中兼容且未撤回的版本。保留上一版的签名目录用于比对和复核，客户端会拒绝回退到较低的目录序号。

### 兼容旧客户端和已安装插件

- `catalog.json`、`index.json` 和现有插件包保留 v1 格式。启用 `build --publish-v2` 时另外生成 `catalog-v2.json` 和 `index-v2.json`。应用、官网市场和统计接口都支持读取既有 v1 目录。
- v2 目录为每项声明标注 `hostApiVersion`。目前工具签发 API 1，客户端独立略过更高版本的条目。以后可以扩展工具签发新的声明类型，v1 目录仍使用原有能力。给现有插件升级时，已发布的版本及其摘要保持原样。
- 客户端重验本地包的真实内容，从签名目录核对版本和平台。旧安装若能按原格式还原并通过摘要校验，可以直接离线迁移。详情显示「待验证」时，可从签名目录重新安装该版本。修复保留启停设置，并且不重复计入下载。

### 轮换或恢复发布密钥

首次启用恢复能力前，在正式构建环境配置 `BILIMUSIC_PLUGIN_RECOVERY_PUBLIC_KEY`。它是独立 Ed25519 恢复公钥的原始 Base64，生成方式与当前发布公钥一致。发布公钥继续作为初始密钥。恢复私钥单独离线保存并做加密备份，日常签发只使用发布私钥。

1. 先用当前发布密钥签发 v1 和 v2，使用 `build --publish-v2`。客户端把这一阶段视为授权序号 0。
2. 轮换时，用恢复私钥授权新发布公钥。序号必须高于之前的授权。

   ```sh
   node scripts/plugins/catalog.mjs trust --epoch 1 \
     --public-key <新发布公钥.pem> --recovery-private-key <离线恢复私钥.pem> \
     --output <信任文件.json>
   ```

3. 用新发布私钥执行 `build --publish-v2 --trust <信任文件.json> --recovery-public-key <离线恢复公钥.pem>`，并按正常发布步骤传入 `--previous`、`--revision` 和有效期。例行轮换时用 `--legacy-private-key <旧发布私钥.pem>` 同时续签 v1。旧私钥不可用时，从已知可信的归档取上一版，传 `--preserve-legacy --previous-public-key <旧发布公钥.pem>`，原样保留归档中的 v1 目录和网站索引。
4. 使用 `verify --verify-v2 --public-key <旧发布公钥.pem> --recovery-public-key <离线恢复公钥.pem>` 验证两个来源。保留的 v1 目录过期后，只在验证恢复发布时使用 `--allow-expired-legacy`。官网和镜像各自按完整发布目录切换，使 `trust.json`、新版目录和相应插件包一起可读。保留每次验证过的发布归档。

配置了恢复公钥的客户端会比较两个来源的授权序号，并记住验证过的最高序号。更高序号可以接管旧密钥签发的目录，即使旧目录的修订号更大。授权已经更新而新版目录暂不可读时，客户端暂停插件，等对应目录验证成功后恢复。一直离线的设备须等到重新联网才能接收新授权。旧客户端仅能使用原公钥对应的 v1 目录。旧私钥不可用时，依赖 v1 的客户端须升级，才能收到新密钥续签的目录和后续撤回。官网市场和统计会继续使用 v2 数据。

## 下载量和评分

官网和应用内展示同一套统计。每次插件包通过校验并成功安装或更新后，客户端生成一个匿名下载凭证。Gitee 下载成功但官网暂时不可达时，凭证保存在本机，恢复连接后补报。服务端对重试凭证去重。下载量反映成功装入的插件包次数，一个用户可能产生多次下载。

在应用内打开已安装插件的详情，可以选择一到五星或修改已有评分。每个插件使用本机单独随机生成的评分凭证，服务端只保留凭证的摘要。平均分和人数汇总后公开展示。重新建立本机资料后会生成新的凭证。
