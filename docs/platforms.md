# 平台限制与扩展路线

**原型只验证桌面 Chromium 浏览器之间的单向传递。** 在两个未登录、未开启同步、未安装 Floccus 的临时浏览器配置文件中，用合成书签和独立测试文件夹操作。保留日常配置文件及其同步设置。测试文件夹本身挡不住浏览器的账号同步。

测试版支持手动导出和选择 JSON 快照，也可在扩展页打开时定时检查指定的专用文件夹。当前首选 [OneDrive 个人版的专用子目录](onedrive.md)。等文件完整落地后再选择。扩展不登录网盘，关闭扩展页后不再检查目录。把快照当作含私人网址的明文文件，仅放在自己能访问的位置。

## 各端能做什么

| 平台 | 接入方式与限制 |
| --- | --- |
| 手机 Edge → 电脑 Edge | 正式接入时沿用[微软账号的收藏夹同步](https://support.microsoft.com/en-us/edge/sign-in-to-sync-microsoft-edge-across-devices)。手机无需插件。在电脑上看到手机新增的收藏后再发布。扩展读取选定子树，不能据此判定每项是在哪台设备收藏的。 |
| Windows / Mac 上的 Edge、Chrome | [Edge 支持 MV3 的书签接口](https://learn.microsoft.com/zh-cn/microsoft-edge/extensions/developer-guide/api-support)。源、目标浏览器各自运行扩展，目标端负责写入。其他 Chromium 浏览器需单独验证权限、可写目录和重启后的行为。 |
| 手机及其他电脑上的 Chrome | 后续可让一台电脑把内容写入保存到 Google 账号的书签文件夹，其他设备通过 [Chrome 的账号同步](https://support.google.com/chrome/answer/165139?hl=zh-Hans)接收。本地专用目录不会随账号分发。 |
| Firefox | [MDN 兼容性数据](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/bookmarks.json)显示桌面版支持书签接口，安卓版不支持该接口。后续单独适配桌面版并测试文件夹、分隔符、权限和恢复，再由 [Firefox Sync](https://support.mozilla.org/en-US/kb/how-do-i-set-sync-my-computer)分发。 |
| Mac、iPhone、iPad 上的 Safari | 同一份 [MDN 数据](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/bookmarks.json)显示 macOS 和 iOS 上的 Safari 不支持 WebExtensions 的 `bookmarks` 接口。原型不能直接更新 Safari 原生书签。 |

## 如何避免多个设备重复写入

用一台固定电脑上的一个 Edge 配置文件发布。每组通过同一账号同步的目标书签，只指定一个桌面配置文件导入。例如，家中 Chrome 负责导入，办公室 Chrome 和手机只通过 Google 账号接收。若两个目标完全独立、未共享书签，各自保留自己的映射。原型无法在多台设备之间强制执行这个约定。

[Chrome 书签接口](https://developer.chrome.com/docs/extensions/reference/api/bookmarks)保证节点 ID 在当前配置文件内唯一、重启后仍有效。两个配置文件中的同一个数字可能指向不同书签。更换发布电脑、重建配置文件、丢失映射或发现同步生成了另一个同名目录时，先停止导入，核对备份和目录归属。不要以相同名称、网址或 ID 自动认领内容。Chrome 134 起提供的 `syncing` 字段只能帮助判断原生账号同步状态，无法排除第三方同步。

正式接入前检查 Floccus、其他跨浏览器扩展和定时导入是否也会写这些目录。若有重叠，先保留原配置和数据，继续隔离测试。目标端不向 Edge 回传。浏览器自身同步带回的改动按目标端编辑处理，不能触发重新发布。

## Safari 的使用方式

1. **经常查阅**可用发布端的「下载只读网页」导出 `edge-reading.html`，用 Mac Safari 打开本地文件查看分级目录。网页是导出当时的静态副本，更新时重新导出并打开新版。若日后在个人 NAS 上托管，可收藏一个固定的私有入口，只更新网页。文件预览能否打开链接取决于手机系统和所用应用。
2. **需要原生书签**时，可另做一次性 HTML 导出，先备份，再在 Mac 上核对选定范围并手动导入。[Apple 的导入说明](https://support.apple.com/zh-cn/guide/safari/ibrw1015/mac)指出书签会追加到已有内容后面。不能把重复导入当成幂等更新。开启 [iCloud 的 Safari 同步](https://support.apple.com/zh-cn/guide/icloud/mm9b8da4f328/icloud)后，追加项也会传到其他 Apple 设备。
3. [Windows 版 iCloud 书签](https://support.apple.com/zh-cn/guide/icloud-windows/icw4a50de3c3/icloud)的设置包含合并现有书签的步骤。它会引入另一条同步路径，不适合在现有 Edge 或 Chrome 收藏上叠加试验。

原型只实现了第一项中的静态网页导出。它和 JSON 快照都不是 Safari 的书签导入文件。请勿改写 Safari 的私有书签数据库。
