# GitHub 发布与校验

书签桥 v0.12.0 仅通过 [GitHub Releases](https://github.com/DarkDarkdDarkWine/bookmark-bridge/releases/tag/v0.12.0) 分发，手动加载和更新。当前没有上架 Chrome 网上应用店或 Microsoft Edge 加载项商店的计划。已安装的扩展可以继续自动同步书签，更新程序需要手动完成。

## 下载与校验

| 发布附件 | 用途 |
| --- | --- |
| [bookmark-bridge-google-drive-0.12.0.zip](https://github.com/DarkDarkdDarkWine/bookmark-bridge/releases/download/v0.12.0/bookmark-bridge-google-drive-0.12.0.zip) | 安装和升级使用此包。解压后用 `Chromium/` 加载扩展，新建库按说明部署 `google/` 下的脚本 |
| [bookmark-bridge-docs-0.12.0.zip](https://github.com/DarkDarkdDarkWine/bookmark-bridge/releases/download/v0.12.0/bookmark-bridge-docs-0.12.0.zip) | 可选的离线说明、AI 操作手册和本地核对工具，不能作为扩展加载 |
| [SHA256SUMS.txt](https://github.com/DarkDarkdDarkWine/bookmark-bridge/releases/download/v0.12.0/SHA256SUMS.txt) | 两个 ZIP 的 SHA-256 校验值 |

在下载目录中运行对应命令，把输出的 64 位十六进制摘要与同一版本 `SHA256SUMS.txt` 中相同文件名一行比较，忽略字母大小写。检查离线说明包时替换文件名。结果不符时不要加载，回到上面的发行页重新下载。

### macOS 终端

```sh
shasum -a 256 bookmark-bridge-google-drive-0.12.0.zip
```

### Windows PowerShell

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\bookmark-bridge-google-drive-0.12.0.zip
```

## 选择安装方式

- **首次使用**　按[首次安装](../README.md#首次安装)加载解压后的 `Chromium/`，目录内应直接包含 `manifest.json`。GitHub 的 Source code 压缩包用于自行构建。
- **从 v0.11.0 更新**　按[原位升级](google-drive.md#从-v0110-原位升级)备份并更新原目录内的扩展文件。保留原配置和扩展 ID，无需重新部署或配对。
- **从 v0.9.x 或 v0.10.x 更新**　先读[迁移已有库](google-drive.md#迁移已有库)。程序升级、旧记录切换到快照，以及清理旧文件是独立操作。
- **加入已有库**　使用同一份配对文件和密钥，首次建库文件留空。不要让两份扩展同时关联同一组原生书签。

## 本版的连接与权限

浏览器用本机密钥加密收藏，经用户部署的 Google Apps Script 与自己的 Google Drive 同步。扩展仅声明书签、定时任务和存储权限，联网主机为 `script.google.com` 和 `script.googleusercontent.com`。本版不需要 Cloudflare、开发者托管的登录服务或常驻本机服务。请妥善保管密钥、配对文件和明文导出，勿将其放在扩展目录或发布到 GitHub。

原生关联、普通删除和批量核对的处理方式见[使用指南](google-drive.md#日常使用与异常处理)。排查问题时，可对照[联机检查](../AGENTS.md#联机检查)记录版本与状态。反馈问题请使用[项目反馈页](https://github.com/DarkDarkdDarkWine/bookmark-bridge/issues)，仅提供去除私人信息的描述和合成示例。
