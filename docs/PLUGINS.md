# BiliMusic 插件

BiliMusic 0.5.0 起提供跨端可执行插件平台。主题、交互页面、探索卡片、榜单、歌词源和工具均可随签名 `.bmplugin` 包独立更新。在应用内「设置 → 插件」搜索、安装、更新和评分，也可以随时停用插件或撤销权限。

同一份插件逻辑和响应式页面可在 macOS、Windows、Linux、iOS、Android 手机／平板、车机／TV 与 HarmonyOS 上按声明运行。宿主校验包、客户端版本、平台和所需能力，并在隔离环境中运行插件。联网、读写和账号操作需要对应的用户授权。

[官网插件市场](https://bilimusic.cn/plugins) · [开发者指南](plugin-platform/DEVELOPER.md) · [SDK 接口契约](plugin-platform/SDK.md) · [包格式与分发](plugin-platform/PACKAGE.md)

## 创建和提交新插件

在独立目录安装官方 SDK 与 CLI，创建项目后启动本机热重载。

```sh
npm install @bilimusic/plugin-sdk @bilimusic/plugin-tools
npx bilimusic-plugin init my-plugin --id author.my-plugin --min-app-version 0.5.0
npx bilimusic-plugin dev my-plugin
```

用 `bilimusic-plugin validate` 校验清单，`bilimusic-plugin test` 测试逻辑与权限边界，`bilimusic-plugin build` 生成 `.bmplugin` 和 SHA-256。按[投稿指南](https://github.com/licpp/BiliMusic-Plugins/blob/main/SUBMITTING.md)向[插件收录仓库](https://github.com/licpp/BiliMusic-Plugins)提交 PR，附上源码提交、依赖锁、产物摘要、权限用途及测试的平台。审核后由维护者签入 v4 目录，同步官网与 Gitee 镜像。

## 维护与发布

### 签发 v4 目录

客户端经 `BILIMUSIC_PLUGIN_DESKTOP_RECOVERY_PUBLIC_KEY` 信任离线恢复根。维护者用离线恢复根签发 `trust-desktop.json` 授权在线密钥，在线密钥签发 `catalog-v4.json`。官网市场读取同批生成的 `index-v4.json`。隔离保存恢复和在线私钥，在客户端构建和目录验证环境使用对应公钥。

```sh
node scripts/plugins/catalog.mjs trust-desktop --epoch <纪元> \
  --not-before <开始时间> --expires <授权到期时间> \
  --public-key <在线公钥.pem> --recovery-private-key <离线恢复私钥.pem> \
  --output <授权文件.json>
node scripts/plugins/catalog.mjs build-desktop-v4 --source <收录目录> \
  --private-key <在线私钥.pem> --recovery-public-key <离线恢复公钥.pem> \
  --trust <授权文件.json> --output <候选目录> \
  --previous <上一版v4目录> --revision <修订号> --expires <目录到期时间>
node scripts/plugins/catalog.mjs verify-desktop-v4 --directory <候选目录> \
  --recovery-public-key <离线恢复公钥.pem>
```

命令中的时间使用 ISO 8601。首次签发使用 `--first-release --revision 1`。同一纪元内递增修订号，轮换在线密钥时递增纪元。已发布的插件版本和包摘要保持固定。撤回记录随目录单调累积，修复通过新插件版本发布。

先让两个来源的包与资源可读，再发布同一份验签通过的目录。Gitee 用一次提交发布完整变更，官网通过原子切换版本目录的 `current` 链接发布。上线后分别核对签名、索引和包摘要。

```sh
node scripts/plugins/catalog.mjs verify-desktop-v4 --url https://bilimusic.cn/plugin-registry/ \
  --recovery-public-key <离线恢复公钥.pem>
node scripts/plugins/catalog.mjs verify-desktop-v4 --url https://raw.giteeusercontent.com/yoaker/BiliMusic-Plugins/raw/main/plugin-registry/ \
  --recovery-public-key <离线恢复公钥.pem>
```

### 90 天续签

维护者在配置了官网 SSH、Gitee Git 权限及 v4 本地签名材料的机器上运行 `npm run plugins:renew`。在线密钥授权默认有效 365 天。目录默认签发 90 天，剩余 30 天进入续签窗口，常规续签至少间隔 7 天。目录到期不得晚于在线密钥授权，签发窗口不足时先续发授权或轮换密钥。

续签保留现有包摘要和撤回集合，并递增目录修订号。脚本先验签并发布 Gitee，再切换官网并复验。官网复验失败会恢复原目录链接。若镜像已经发布而官网未切换，重跑可继续同一次续签。回环回归用 `node --test scripts/tests/test_plugin_catalog.mjs`。

自动续签工作流每 6 小时检查一次，由 `PLUGIN_V4_AUTO_RENEW` 启用，在 `plugin-catalog-publisher` runner 上运行。配置 `PLUGIN_WEBSITE_ROOT`、`PLUGIN_WEBSITE_URL`、`PLUGIN_MIRROR_GIT` 和 `PLUGIN_MIRROR_URL` 指定发布位置及公开验签地址，并用 `PLUGIN_V4_SIGNING_KEY_PATH` 和 `PLUGIN_V4_ROOT_KEY_PATH` 指定在线私钥与离线恢复根公钥的本机路径。

## 下载量和评分

官网和应用内展示同一套统计。插件包通过校验并成功安装或更新后，客户端上报匿名凭证。官网暂时不可达时保存在本机，连接恢复后补报。服务端对重试凭证去重，下载量反映成功装入的包次数。

已安装插件可以在应用内评一到五星并修改评分。客户端为每个插件随机生成评分凭证，服务端仅保存凭证摘要，对外展示平均分和人数。重建本机资料会生成新凭证。
