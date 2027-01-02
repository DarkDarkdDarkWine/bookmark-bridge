# Chrome 与 Edge 商店发布评估

**v0.11.0 已通过 GitHub 发布。直连版尚未送审。** Chrome 的商店开发者注册尚未完成。Edge 草稿已上传联网候选包 1.0.1，包处理状态为 Complete。公开介绍与素材已保存，仍需完成正式账号验收和隐私声明。商店只有收到提交后才会启动审核。

Google 正式项目已创建，仅申请 `drive.appdata`。授权页域名已完成 DNS 验证。Google 受众为外部，发布状态为正式版，已验证的品牌正在向用户显示。 下列联网测试结果来自隔离测试项目。

## 选择正确的版本

| 版本 | 同步路径 | 用途 |
| --- | --- | --- |
| [v0.11.0 脚本版](google-drive.md) | 扩展通过用户部署的 Apps Script 与 Drive 同步。使用原配对资料和密钥 | 保留现有手动安装渠道。发布 ZIP 还包含部署与迁移工具，不直接送审 |
| [直连开发版](drive-direct.md) | 两端扩展直接读写用户的 Drive 应用专属目录，使用不同的 Google 授权路径 | 每个商店独立生成 Manifest V3 包。只有 `release` 模式可作为送审候选 |

两版的云端数据、密钥和本机数据库独立。测试时不要同时关联同一组原生书签。当前没有旧库原地升级流程。正式迁移前要另行验证备份、停止旧端写入、接入与恢复办法。由原生收藏重新建库不会带入脚本版回收站或冲突历史。

## 直连版目前具备什么

- [构建器](../build-store.mjs)按商店生成清单、连接提示和隐私说明。[打包工具](../tools/package-store.py)回读 ZIP 根目录的清单并输出 SHA-256。`draft` 为 0.99.1 无授权占位草稿，禁止送审。`offline`、`test`、`release` 均显示 1.0.1，必须按文件名和实际清单区分。
- 联网包申请 `bookmarks`、`alarms`、`identity` 及 Drive API 主机权限。Edge 另需授权服务主机权限。扩展仅申请 `drive.appdata`，执行代码随包提供。离线和草稿包没有扩展或主机权限。
- 两端都需点击 **同意并连接 Google Drive**。首次上传和原生关联分别确认。收藏页可以暂停、恢复、导出和清除本机数据。仅停用原生同步时，扩展内收藏仍可同步。
- [隔离自动化测试](drive-direct.md#隔离测试)调用真实浏览器书签 API。`node tools/ci-native-direct.mjs --edge --relay` 让第二端运行 Edge 构建和内存授权服务，Google 授权和 Drive 由测试程序模拟。
- [联网实测](drive-direct.md#真实授权验收)已完成两端真实 Google 授权。Edge 原生收藏夹与 Chrome 扩展收藏页验证了两条同址书签的同步、单条修改和删除、跨端恢复。恢复后第 5 版数量与顺序还原，回收站为空。Edge 暂停时保留原名，恢复后无需重新登录即可收到第 6 版的改名。Chrome 登录后本机已有不同内容，关联预览阻止了写入。仍需在正式包验收 Chrome 原生写入、后台续期及撤权。
- [批量变更保护](drive-direct.md#核对批量变更)在原生关联后单轮本机新增达到 10 项时暂停上传。批量移除继续按原阈值核对。分多轮、每轮少量的账号回填仍可能自动上传，验收请用专门的测试账号。

## 分商店判断

### Chrome Web Store

[Chrome 提交材料](submission/chrome.md) · [独立隐私政策](submission/chrome-privacy.md)

测试配置已通过浏览器身份接口取得真实授权。完成商店注册后，核对正式扩展 ID、公钥、OAuth 客户端和公开受众，验证拒绝、重试、令牌过期及撤权。按[最小权限](https://developer.chrome.com/docs/webstore/program-policies/permissions)、[隐私表单](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)和[测试说明](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions)逐项复核。

### Microsoft Edge Add-ons

[Edge 提交材料](submission/edge.md) · [独立隐私政策](submission/edge-privacy.md)

测试项目已通过 Cloudflare Workers 上的[授权服务](../oauth-service/README.md)完成 Google 授权。访问令牌和刷新令牌在本机加密保存。服务代码不持久化用户凭据，但运营者与 Cloudflare 可接触授权码、校验串和令牌。**有效令牌可以访问包含快照和恢复密钥的应用目录。** 提交前须核实正式商店 ID 与服务回调的绑定、托管及日志策略，并在用户授权前明确说明。

按 [Edge 开发者政策](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies)分别核对以下事项。

- **第 1.1.2 和 1.3 条**　核对包内界面、隐私说明、文案和截图中的浏览器称谓。确认授权服务可用，审核人员可走完登录、同步和恢复流程。
- **第 1.5.1 至 1.5.3 条**　核实个人 Drive 存储、授权服务及其托管方的处理方式是否符合第三方共享条件。核对事前主动同意、随时撤回和立即停止处理的要求。1.0.1 已加入独立的「撤回本机同意」，隔离回归覆盖跨页中止、停止后台请求、重新同意后保持暂停和取消清除。已向微软扩展支持团队咨询个人 Drive 和授权服务的适用条件。未明确适用条件前暂缓提交。

## 官网生成与检查

在仓库根目录用 Node.js 22+ 运行。生成器只读公开模板、指定的品牌与示例素材和两份面向用户的隐私政策。

```sh
node --test tests/site.test.mjs
node tools/build-site.mjs
```

测试使用临时目录，核对重复生成、页面链接、两端政策全文和输出目录隔离。生成器默认输出到 `.store-local/site/`，也可在命令末尾指定独立空目录。**部署时仅使用网站输出目录，切勿发布上一级配置目录。** 以上命令不部署网站。

在静态托管环境检查以下路径，无需登录即可查看。核对桌面和手机宽度下的截图切换、帮助入口及政策跳转。

| 路径 | 用途 |
| --- | --- |
| `/` | 产品介绍、功能截图、商店状态和公开支持 |
| `/privacy` | Google 授权页使用的合并政策，可分别定位两端 |
| `/chrome-privacy`、`/edge-privacy` | 各商店使用的独立政策，分别来自 [Chrome 稿](submission/chrome-privacy.md)和 [Edge 稿](submission/edge-privacy.md) |

若官网与授权服务同域，在 `.store-local/edge-release.json` 中配好正式的 `brokerOrigin`、`itemId` 和商店 `publicKey` 后，运行 `node tools/check-public-site.mjs`。它会比对全部公开资源，并发送一次合成的取消回调，核对重定向指向该商店 ID、禁止缓存和禁止发送来源。只访问配置中的公开站点，不跟随回调、不登录、不读取用户 Drive。退出码 0 且结果为 `{"assets":10,"contentMatches":true,"cancelCallback":true}` 表示当前 10 个静态文件及取消回调通过。正式令牌兑换、刷新仍需用授权账号实测。

## 送审前验收

| 核对项 | 通过条件 |
| --- | --- |
| 真实授权与云端 | 在独立测试账号分别核对授权取消、首次上传前预览、同一账号同一库、重启续期、撤权后停止写入。若第二端看不到已有库，停止验收，不创建第二份 |
| 书签与恢复 | 在目标系统用合成库核对同址不同目录、双向更新、排序、并发冲突、回收站、加密备份导出和隔离恢复。重复同步保持数量与顺序 |
| 批量变更 | 单轮本机新增 9 项与 10 项分别验证自动同步和上传前核对。验证单轮移除至少 5 项或一次全部移除至少 2 个已映射项目时暂停，并检查旧预览失效 |
| 用户控制 | 有待上传记录时也能暂停。重启后仍保持暂停。恢复前提示暂停期间的改动和删除会传播。清除前可导出，清除后本机不再同步，原生书签及云端库保留 |
| 隐私与材料 | 在发布者控制的网站分别托管包含撤回步骤的对应政策，匿名访问成功。扩展内说明、授权提示、OAuth 配置、商店披露和实际数据流一致。按当前版本核对[商店素材](store-media/)及审核步骤 |
| 发布包 | 按[构建说明](drive-direct.md#构建和打包)分别打包。核对商店 ID、版本、最小权限和根清单，不含测试配置、开发公钥或服务端密钥。在正式候选环境复测 |

[Chrome 提交包说明](https://developer.chrome.com/docs/webstore/prepare)与 [Edge 发布流程](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension)分别适用。满足条件后按商店独立提交，最终结果以各自实际审核为准。
