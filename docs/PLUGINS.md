# BiliMusic 插件开发

用户在「设置 → 插件」搜索、安装和管理插件。官网 `/plugins` 展示同一份目录，包括作者主页、截图、平台支持和更新记录。

## 创建插件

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

## 在浏览器预览

需要 Node.js 22+。从仓库根目录运行以下命令，打开终端显示的 `127.0.0.1` 页面。省略文件参数时使用 B 站热搜示例。

```sh
node scripts/plugins/preview.mjs plugins/packages/bilimusic-examples.lantern/1.0.0.json
```

- 修改 JSON 后点击「重载声明」。预览与目录构建共用声明校验。
- 在桌面、手机、车机 / TV 尺寸分别检查深浅色和键盘焦点。车机模式在榜单内支持四个方向键。
- 榜单和推荐可以切换加载中、过期缓存、空列表和请求失败。点击条目可检查发给宿主的搜索参数。预览全程使用本机示例数据，使用真实账号测试前请先准备单独的开发环境。
- 主题预览显示原始色样。实际控件对比度、原生状态栏、旧 WebView 和设备遥控器由应用测试验证。

## 提交至插件目录

在 [BiliMusic 插件收录仓库](https://github.com/licpp/BiliMusic-Plugins) 发起 PR。下面的路径以收录仓库为根目录。维护者核对作者命名空间归属、资料来源和插件内容，校验通过并审核后再签名发布。

1. 新作者增加 `plugins/authors/<作者>.json`。填写 `id`、`name` 和 `description`，可选 HTTPS `homepage`。后续版本复用同一作者 ID。
2. 为插件增加 `plugins/packages/<插件 ID>/plugin.json`。填写 `id`、`name`、`description`、`author`、`category`、`keywords` 和 `releases`。`releases` 每条记录包含 `version`、`minAppVersion`、`platforms`、`permissions` 和 `changelog`。主题填 `category: "theme"` 及 `permissions: []`。平台值为 `macos`、`windows`、`linux`、`ios`、`android`、`car`、`harmony`，请填写已验证的目标。
3. 可选 `icon` 与 `screenshots` 使用 `assets/<插件 ID>/<文件名>`，对应文件放在 `plugins/assets/` 下。使用 PNG、JPEG 或 WebP，单图最大 3 MiB。作者简介、说明和更新记录使用纯文本，截图请使用可公开分发的素材。
4. 运行 `node scripts/plugins/catalog.mjs validate`，确认声明、版本、图片与目录一致后发起 PR。修改已发布的包时创建新版本并保留旧版，维护者负责审核和签名。

## 在桌面开发版测试安装

浏览器预览适合核对声明和布局。签名、目录搜索、安装、更新与回退需通过宿主测试。以下示例生成临时测试密钥和目录，并在回环地址启动静态服务器。

```sh
plugin_lab="$(mktemp -d)"
node scripts/plugins/catalog.mjs keygen --output "$plugin_lab/keys"
node scripts/plugins/catalog.mjs build \
  --output "$plugin_lab/public/plugin-registry" \
  --private-key "$plugin_lab/keys/private.pem" \
  --first-release --revision 1 \
  --expires "$(node -p 'new Date(Date.now() + 86_400_000).toISOString()')"
node scripts/plugins/catalog.mjs verify \
  --directory "$plugin_lab/public/plugin-registry" \
  --public-key "$plugin_lab/keys/public.pem"
printf '本机目录 %s\n' "$plugin_lab/public"
```

另一个终端启动目录服务。把 `<本机目录>` 替换成上一步打印的实际路径。

```sh
python3 -m http.server 4176 --bind 127.0.0.1 --directory '<本机目录>'
```

回到第一个终端，启动使用独立应用标识和开发端口的桌面调试窗口。

```sh
BILIMUSIC_PLUGIN_PUBLIC_KEY="$(node scripts/plugins/catalog.mjs public-key --public-key "$plugin_lab/keys/public.pem")" \
BILIMUSIC_PLUGIN_REGISTRY_URL=http://127.0.0.1:4176/plugin-registry/ \
npm run tauri -- dev --config '{"identifier":"app.resonance.plugins.dev","build":{"devUrl":"http://localhost:1428","beforeDevCommand":"npm run dev -- --port 1428"}}'
```

在「设置 → 插件」搜索并安装示例，检查启用、停用与卸载。验证镜像时，可在另一个端口提供相同产物并设置 `BILIMUSIC_PLUGIN_REGISTRY_MIRROR_URL` 指向该回环地址，再停止主地址。测试更新时为插件添加新版本，构建时使用 `--previous <上一版目录>`，并递增 `--revision`。也应覆盖签名不符、包校验失败、版本不兼容、发布方撤销和已安装插件离线加载。针对实际目标再用 [Android 兼容基线](ANDROID.md) 检查手机 WebView 91 与车机 WebView 66。

## 维护与发布

插件签名密钥与安装程序更新密钥独立管理。公开的发行客户端固定信任插件注册表公钥。在 GitHub 仓库的 Settings → Secrets and variables → Actions → Variables 配置 `BILIMUSIC_PLUGIN_PUBLIC_KEY`，值用 `node scripts/plugins/catalog.mjs public-key --public-key <public.pem>` 生成。本地构建正式客户端时向构建进程传同名环境变量。私钥只放在维护者的密钥库或受保护的发布环境，PR 与常规预览使用临时测试密钥。

1. **签名并核对产物。** 在维护者的发布环境运行 `node scripts/plugins/catalog.mjs validate`。从插件收录仓库的已审核提交构建候选目录。可使用上面的命令，并通过 `--source <收录仓库>/plugins` 指定源目录。使用生产私钥和未来有效期，并带 `--previous <上一版已签名目录>` 与递增的 `--revision`。第一版用 `--first-release`。运行 `verify --directory <候选目录> --public-key <public.pem>` 核对签名、文件和网站索引。
2. **同步国内镜像。** 在 Gitee `yoaker/BiliMusic-Plugins` 的 `main` 中，将同一候选的完整产物树放到 `plugin-registry/`，检查暂存内容仅含公开目录、包和图片，再提交并推送。Git 提交将目录和所引用文件同时生效。等 Gitee 的 raw 地址能读取新版本后再进入官网切换。
3. **切换官网目录。** 网站默认读取 `website/public/plugin-registry`。线上可把产物放在只读发布目录中，向容器配置 `PLUGIN_REGISTRY_PATH=/plugin-data/current`，挂载 `/plugin-data` 这个父目录。复制完整候选到新的版本子目录，确认容器能读取，然后原子切换 `current`。新旧目录均保留已经发布的包。
4. **验收两个来源。** 应用内用签名的 `catalog.json` 校验版本、有效期和包摘要，官网用同批生成的 `index.json` 展示。分别核对两个来源，确保输出的 `revision` 与候选一致。再屏蔽 GitHub 验证浏览、安装与更新，最后模拟官网不可达验证 Gitee 回退。

```sh
node scripts/plugins/catalog.mjs verify --url https://bilimusic.cn/plugin-registry/ --public-key <public.pem>
node scripts/plugins/catalog.mjs verify --url https://raw.giteeusercontent.com/yoaker/BiliMusic-Plugins/raw/main/plugin-registry/ --public-key <public.pem>
```

目录必须在有效期之前续签。客户端在已安装插件时会定期检查撤回记录。修复错误发布时，使用更高 `revision` 重新签发目录，按需在 `plugins/registry.json` 的 `revoked` 追加 `{id, version}` 并发布修复版。用户可以恢复到目录中兼容且未撤回的版本。保留上一版的签名目录用于比对和复核，客户端会拒绝回退到较低的目录序号。


## 下载量和评分

官网和应用内展示同一套统计。每次插件包通过校验并成功安装或更新后，客户端生成一个匿名下载凭证。Gitee 下载成功但官网暂时不可达时，凭证保存在本机，恢复连接后补报。服务端对重试凭证去重。下载量反映成功装入的插件包次数，一个用户可能产生多次下载。

在应用内打开已安装插件的详情，可以选择一到五星或修改已有评分。每个插件使用本机单独随机生成的评分凭证，服务端只保留凭证的摘要。平均分和人数汇总后公开展示。重新建立本机资料后会生成新的凭证。
