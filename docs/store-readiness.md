# Chrome 与 Edge 商店发布评估

> 下一版的[直连测试和审核步骤](drive-direct.md)、[隐私说明](privacy.md)与[离线演示素材](store-media/)单独维护。真实授权与双端续期验证完成前不提交商店。

**评估对象为书签桥 Google Drive 版 v0.11.0。** 建议保留现有手动安装渠道，先为 Chrome Web Store 准备可独立审核的试用版。Microsoft Edge Add-ons 还需处理跨浏览器品牌表述和第三方数据处理的政策问题。当前 GitHub 安装包不宜直接送审。

## 架构是否合适

产品用途明确，用户主动接入后同步原生书签。扩展使用 Manifest V3，后台程序和书签操作逻辑随包提供。[传输模块](../shared/public/gdrive.mjs)与用户自己部署的 [Apps Script](../google/Code.gs) 交换签名请求和 JSON 数据。脚本在 Google 侧读写 Drive。当前实现未发现下载并在扩展内执行远程脚本的行为。

[Chrome 的 Manifest V3 要求](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements)允许用于同步数据的服务器通信。送审时应提供服务端源码、数据流说明和实际操作路径，让审核人员能验证完整功能。Edge 同样要按其[开发者政策](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies)核对远程资源和可测试性。

## 提交前检查

| 项目 | 当前情况 | 建议的验收条件 |
| --- | --- | --- |
| 商店包 | GitHub ZIP 的清单位于 `Chromium/manifest.json`，同时包含部署脚本和迁移工具 | 两个商店分别打包，只包含浏览器运行文件，根目录是 `manifest.json`。在全新浏览器配置中加载解压后的候选包并核对版本 |
| 权限 | `bookmarks` 用于原生书签，`alarms` 用于定时同步。声明了 `storage`，但[本机存储](../shared/public/store.mjs)使用 IndexedDB，当前包中未见调用扩展存储 API | 移除未使用权限后验证重启、断网重连和恢复。逐项说明书签权限、定时任务以及两个 Google 脚本域名的用途 |
| 隐私 | 书签名称、完整网址、目录、回收站和冲突都可能包含个人信息。原生关联有预览，缺少独立、公开的隐私政策 | 发布隐私政策并在商店和插件内提供链接。说明本机存储、云端加密内容和可见元数据、处理方、保留期限、备份、删除和撤回方式。按实际行为填写数据披露与适用的 Limited Use 声明 |
| 停用和清除 | 停用原生同步后插件收藏页仍可联网。断开本机连接会保留正式库加密缓存，Drive 数据也保留 | 区分暂停、完全断开、本机清除和云端清除。提供可执行的退出与数据删除步骤，先告知多设备影响。验证完全断开后停止发起同步 |
| 审核体验 | 新用户必须部署 Web 应用、下载配对文件并保管密钥。「试用示例」及「联机测试」均无法验证原生双向同步 | 提供短流程和独立合成数据。让审核人员在两个空配置中验证新增、改名、移动、删除和恢复。仅通过审核后台传递必要的隔离测试资料，不使用真实用户的配对、密钥或书签 |
| 平台和升级 | 已验证 macOS 上的 Chrome 和 Edge。部分提示只写 `⌘D` 和 `Mac.key` | 补测 Windows，提供系统对应快捷键和通用密钥说明。验证手动安装版迁移至商店版时的备份、重新配对与关联，避免两份扩展同时回写 |

打包与权限要求参见 [Chrome 提交包说明](https://developer.chrome.com/docs/webstore/prepare)、[最小权限要求](https://developer.chrome.com/docs/webstore/program-policies/permissions)和 [Edge 发布流程](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension)。

## 分商店判断

### Chrome Web Store

优先准备这一渠道。书签同步属于直接面向用户的单一功能。应明确说明同步范围，在首次上传前展示数据去向和删除如何传播。将隐私政策、商店披露、扩展页面和实际行为逐项对照。审查范围也包括用户自行配置的云端服务。

参考 [Chrome 用户数据政策](https://developer.chrome.com/docs/webstore/program-policies/policies)、[隐私政策要求](https://developer.chrome.com/docs/webstore/program-policies/privacy)与[审核测试说明](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions)。

### Microsoft Edge Add-ons

[Edge 开发者政策](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies)的以下条款需要单独核对。

- **1.1.2 与 1.3**　当前[构建描述](../build-google.mjs)和部分界面直接提及其他浏览器。为 Edge 单独准备清单、文案、截图与隐私政策，核对首次启动体验，并在认证说明中提供完整测试步骤。
- **1.5.1 至 1.5.3**　向用户说明书签信息的用途、传输路径和退出方式。书签库位于用户自己的 Google 账号中，服务同时涉及 Google 托管的脚本与存储。提交前应向 Microsoft 确认其对这种用户自选加密存储模式的第三方数据共享条款适用范围。不能仅凭加密或用户授权推定符合要求。

## 建议的发布顺序

1. 先解决隐私说明、最小权限、跨平台文案、商店打包和审核流程。
2. 用隔离库验证 Windows 与 macOS 上的操作、并发冲突、批量移除保护、离线重连和快照恢复。请一位没有接触过项目的测试者按说明从零完成配对。
3. 先做小范围分发，确认安装与迁移路径可用。根据 Edge 政策确认结果分别提交。商店最终决定以实际审核为准。
