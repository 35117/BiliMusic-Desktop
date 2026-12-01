# 插件开发者指南

[返回设计目录](README.md) · [SDK 接口契约](SDK.md) · [包格式与分发](PACKAGE.md)

本指南适用于 BiliMusic 0.5.0 起的可执行插件。使用本机开发宿主和测试目录验证安装与运行。

## 选择插件形态

| 要做的功能 | 作者提供的内容 |
| --- | --- |
| 成套主题 | 配色、字体、图标和背景声明，以及包内资源。仅含主题贡献的包可以使用 `entry: null`。 |
| 查看器、编辑器或计算工具 | 清单入口、JS 处理程序和自定义页面。自己的算法、组件和界面依赖随包提供。 |
| 内容来源或定期查询 | 插件定义刷新规则、上游响应解析、缓存和页面。宿主提供任务、网络、账号和入库操作。 |
| 文件或音频处理 | 插件调用经用户授权的选取、导出、解码和短时采样能力，自己处理数据、展示或保存结果。 |

作者通过公开的 `@bilimusic/plugin-sdk` 与宿主交互。构建器使用 esbuild，原生支持 `.ts`、`.tsx`、`.jsx` 和 npm 依赖。逻辑与页面入口可直接使用这些扩展名，清单指向包内生成的 `.js` 文件。代码入口和页面入口分别编译，页面使用 `@bilimusic/plugin-sdk/view` 的视图消息连接本插件的逻辑进程。可用能力、数据接口和错误码见 [SDK 接口契约](SDK.md)。

`manifest.platforms` 由作者填写。可用平台标识是 `macos`、`windows`、`linux`、`ios`、`android`、`car` 和 `harmony`。只做桌面工具时可以仅列桌面平台。支持手机、平板或车机的插件沿用同一个包格式和 SDK，并按实际使用的原生能力声明必需或可选权限。可选能力的可用性和授权状态通过 `host.getInfo()` 查询。

脚手架默认选择全部平台。使用同一份逻辑、响应式页面和签名包。共用能力在各端采用相同的接口名、参数、返回值及错误码，文件选择、系统权限、容器、布局和导航的差异由宿主实现。平台专有能力可按平台列入清单，其可用状态由宿主报告。插件含自定义页面并依赖新版引擎时，可以按需填写 `minWebView`。 [页面兼容性](PACKAGE.md#页面兼容性)

## 从独立目录开发

```sh
npm install @bilimusic/plugin-sdk @bilimusic/plugin-tools
npx bilimusic-plugin init my-plugin --id author.my-plugin --min-app-version 0.5.0
npx bilimusic-plugin dev my-plugin
```

1. 在 BiliMusic 源码目录之外运行示例中的 `init` 命令。将 `author.my-plugin` 改为自己的稳定 ID，填写用途、主要入口和支持平台，逐项标记必需与可选权限。只随某个平台生效的权限在清单中标明平台。 [清单格式](PACKAGE.md#包格式) · [权限与平台](PERMISSIONS.md)
2. 运行 `bilimusic-plugin dev my-plugin`，在已安装依赖的宿主源码根目录复制 CLI 打印的 macOS/Linux 或 PowerShell 启动命令。回环地址、临时公钥和独立应用标识由工具生成。运行中的宿主显示插件使用的权限，可查看该插件自己的日志。保存代码或页面资源后，本地重载产生新实例，便于检查关闭前实例和恢复草稿。
3. 用 `bilimusic-plugin validate` 校验命令、菜单和页面引用、SDK 版本及权限申请。先在 `bilimusic-plugin test` 的模拟环境跑纯逻辑和边界，再在实际桌面宿主里走授权、页面和原生能力。
4. 用 `bilimusic-plugin build` 生成 `.bmplugin` 和内容摘要。从本机临时签名目录安装，重新验证表现，核对关闭开发模式之后仍可通过正常安装路径运行。

## 本机目录回归

开发单个插件时，用 `bilimusic-plugin dev` 输出的回环目录和宿主启动命令。测试同一宿主切换到新签名包、回退或处理目录失联时，使用 [平台验收矩阵](ACCEPTANCE.md) 和 [本机验证办法](LOCAL_VERIFICATION.md) 中的签名夹具。测试使用独立应用资料和临时密钥。

## 示例 · 章节编辑器

清单注册一个编辑命令和一个页面。权限申请使用 `views.open`、`chapters.read` 和 `chapters.write`。编辑器的时间输入、排序和错误提示由作者的 HTML、CSS 和 JS 实现。

插件逻辑绑定命令和页面操作。

```js
export function activate(sdk) {
  sdk.commands.bind('edit', async () => {
    await sdk.views.open('chapter-editor')
    return null
  })

  sdk.views.handle('chapter-editor', {
    load: () => sdk.chapters.readCurrent(),
    save: ({editToken, entries}) => sdk.chapters.commit({editToken, entries})
  })
}
```

页面打开后调用 `view.request('load', null)` 取得当前分 P、章节和编辑令牌。保存请求由页面发送给插件逻辑，最终通过 `chapters.commit` 交给宿主。收到版本冲突或上下文失效时，页面保留草稿并提示重新读取。宿主的编辑授权、同步及写入规则见 [章节接口](SDK.md#4-播放和音乐数据)。

在固定宿主上出两个插件版本。第一个版本手动编辑章节，第二个版本增加一种时间轴粘贴格式。通过市场测试接口更新包，观察实际输入解析变化，然后回退和卸载。插件停用后，已经保存到歌曲上的章节仍属于音乐库。

## 测试和投稿记录

- 为每个所用能力测试成功、用户取消、缺少授权和宿主上下文切换。页面同时检查浅色、深色、窄窗口和键盘操作。重载、关闭和停用要清理订阅、任务及临时资源。
- 用 SDK 模拟器复现网络返回和确定性数据。账号或设备依赖用实际宿主验证。提交截图时使用示例资料，日志中保留错误码和阶段。
- 更新时递增插件版本，在源码仓库发布 GitHub Release 并上传 `.bmplugin`。运行 `npx @bilimusic/plugin-tools publish ./my-plugin --release-url <资产HTTPS地址>` 发起元数据 PR。若配置了 GitHub `origin`，工具也可从同版本的 Release 查找资产。
- 可在项目根目录放置投稿用的 `plugin.json`，填写名称、描述、分类、关键词和该版本的 `changelog`。用 `--author-name`、`--repository`、`--support-url` 补充归属。用 `--dry-run` 离线查看文件和 PR 摘要，加 `--registry-dir <本机收录仓路径>` 可预览与既有记录合并后的结果。
- 在 PR 补充源码提交号、依赖锁、权限用途与已验证的平台。收录仓 CI 比对权限和归属变化，将首次上架或扩权提交交给维护者复核。通过审核的插件由维护者签入 v4，并同步官网和 Gitee。紧急撤回由维护者运行 `npm run plugins:revoke -- --id <插件ID> --version <版本>`。 [投稿仓库](https://github.com/licpp/BiliMusic-Plugins) · [签发与撤回](../PLUGINS.md#维护与发布)
