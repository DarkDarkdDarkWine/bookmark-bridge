# Chrome 与 Edge 商店发布评估

**v0.11.0 已通过 GitHub 发布。Google Drive 直连版仍在开发，两个商店的联网包都需真实授权和端到端验收。** 当前可以准备商店草稿、离线演示和隔离测试。打包成功、模拟测试通过或商店分配 ID 都不能代替上线验收。

## 选择正确的版本

| 版本 | 同步路径 | 用途 |
| --- | --- | --- |
| [v0.11.0 脚本版](google-drive.md) | 扩展通过用户部署的 Apps Script 与 Drive 同步。使用原配对资料和密钥 | 保留现有手动安装渠道。发布 ZIP 还包含部署与迁移工具，不直接送审 |
| [直连开发版](drive-direct.md) | 两端扩展直接读写用户的 Drive 应用专属目录，使用不同的 Google 授权路径 | 每个商店独立生成 Manifest V3 包。只有 `release` 模式可作为送审候选 |

两版的云端数据、密钥和本机数据库独立。测试时不要同时关联同一组原生书签。当前没有旧库原地升级流程。正式迁移前要另行验证备份、停止旧端写入、接入与恢复办法。由原生收藏重新建库不会带入脚本版回收站或冲突历史。

## 直连版目前具备什么

- [构建器](../build-store.mjs)按商店生成清单、连接提示和隐私说明。[打包工具](../tools/package-store.py)回读 ZIP 根目录的清单并输出 SHA-256。`draft` 为 0.99.0 无授权占位草稿，禁止送审。`offline`、`test`、`release` 均显示 1.0.0，必须按文件名和实际清单区分。
- 联网包申请 `bookmarks`、`alarms`、`identity` 及 Drive API 主机权限。Edge 另需授权服务主机权限。扩展仅申请 `drive.appdata`，执行代码随包提供。离线和草稿包没有扩展或主机权限。
- 两端都需点击 **同意并连接 Google Drive**。首次上传和原生关联分别确认。收藏页可以暂停、恢复、导出和清除本机数据。仅停用原生同步时，扩展内收藏仍可同步。
- [隔离测试](drive-direct.md#隔离测试)能使用真实浏览器书签 API。`node tools/ci-native-direct.mjs --edge --relay` 让第二端运行 Edge 构建和内存授权服务，Google 授权和 Drive 仍为模拟。真实跨客户端同库、后台续期与撤权需另测。

## 分商店判断

### Chrome Web Store

[Chrome 提交材料](submission/chrome.md) · [独立隐私政策](submission/chrome-privacy.md)

Chrome 通过浏览器身份接口获取访问令牌。需要核对正式扩展 ID、公钥、OAuth 客户端和公开受众，验证拒绝、重试、令牌过期及撤权。按[最小权限](https://developer.chrome.com/docs/webstore/program-policies/permissions)、[隐私表单](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)和[测试说明](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions)逐项复核。可独立完成这一渠道的验收。

### Microsoft Edge Add-ons

[Edge 提交材料](submission/edge.md) · [独立隐私政策](submission/edge-privacy.md)

Edge 用 Web 客户端和[授权服务](../oauth-service/README.md)完成 Google 登录、令牌兑换与刷新。访问令牌和刷新令牌在本机加密保存。服务代码不持久化用户凭据，但运营者与托管平台可接触授权码、校验串和令牌。**有效令牌可以访问包含快照和恢复密钥的应用目录。** 提交前须核实实际部署、托管与日志策略，并在用户授权前明确说明。

按 [Edge 开发者政策](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies)分别核对以下事项。

- **第 1.1.2 和 1.3 条**　核对包内界面、隐私说明、文案和截图中的浏览器称谓。确认授权服务可用，审核人员可走完登录、同步和恢复流程。
- **第 1.5.1 至 1.5.3 条**　核实个人 Drive 存储、授权服务及其托管方的处理方式是否符合第三方共享条件。核对事前主动同意、随时撤回和立即停止处理的要求。仅停止新同步请求不能证明已经停止全部数据处理。未明确适用条件前暂缓提交。

## 送审前验收

| 核对项 | 通过条件 |
| --- | --- |
| 真实授权与云端 | 在独立测试账号分别核对授权取消、首次上传前预览、同一账号同一库、重启续期、撤权后停止写入。若第二端看不到已有库，停止验收，不创建第二份 |
| 书签与恢复 | 在目标系统用合成库核对同址不同目录、双向更新、排序、并发冲突、批量移除保护、回收站、加密备份导出和隔离恢复。重复同步保持数量与顺序 |
| 用户控制 | 有待上传记录时也能暂停。重启后仍保持暂停。恢复前提示暂停期间的改动和删除会传播。清除前可导出，清除后本机不再同步，原生书签及云端库保留 |
| 隐私与材料 | 在发布者控制的网站分别托管对应政策，匿名访问成功。扩展内说明、授权提示、OAuth 配置、商店披露和实际数据流一致。按当前版本核对[商店素材](store-media/)及审核步骤 |
| 发布包 | 按[构建说明](drive-direct.md#构建和打包)分别打包。核对商店 ID、版本、最小权限和根清单，不含测试配置、开发公钥或服务端密钥。在正式候选环境复测 |

[Chrome 提交包说明](https://developer.chrome.com/docs/webstore/prepare)与 [Edge 发布流程](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension)分别适用。满足条件后按商店独立提交，最终结果以各自实际审核为准。
