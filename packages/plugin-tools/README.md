# BiliMusic Plugin Tools

使用 Node.js 22 或更新版本和 npm。

```sh
npm install --global @bilimusic/plugin-tools
bilimusic-plugin init my-plugin --id myname.chapter-editor
cd my-plugin
npm install
bilimusic-plugin test
bilimusic-plugin validate
bilimusic-plugin build
```

`build` 生成 `.bmplugin` 并打印 SHA-256。发布签名由市场维护者在审核后完成。发布到 GitHub Releases 的配对 tarball 可用 `npm install --global ./bilimusic-plugin-sdk-1.0.0.tgz ./bilimusic-plugin-tools-1.0.0.tgz` 安装。

运行 `bilimusic-plugin dev` 启动签名的回环开发目录，文件保存后重新打包。保持工具进程运行，在新终端进入已安装依赖的 BiliMusic 宿主源码根目录，复制 CLI 打印的 macOS/Linux 或 Windows PowerShell 命令。调试宿主使用独立应用标识和临时目录公钥。桌面开发入口适用于 macOS、Windows 和 Linux。

[SDK 文档](https://github.com/licpp/BiliMusic-Desktop/blob/main/docs/plugin-platform/SDK.md) · [投稿仓库](https://github.com/licpp/BiliMusic-Plugins)
