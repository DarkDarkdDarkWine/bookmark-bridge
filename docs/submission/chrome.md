# 书签桥 · Chrome Web Store 提交稿

适用于 Google Drive 直连联网包。**商店开发者注册尚未完成，未送审。** 隔离项目已完成真实 Google 授权。扩展收藏页收到两条同址书签，可单独修改和删除其中一条。另一端恢复后，扩展读回第 5 版，回收站为空。登录后原生书签已有不同内容，关联预览阻止了写入。仍需实测 Chrome 原生读写、令牌过期后的后台续期和撤权。面向用户的独立页面见 [Chrome 隐私政策](chrome-privacy.md)。

## 商品详情

| 字段 | 内容 |
| --- | --- |
| 名称 | 书签桥 · Bookmark Bridge |
| 发布者显示名 | DarkWine |
| 简短说明 | 通过自己的 Google Drive 在桌面浏览器之间同步书签，保留目录和顺序，支持删除恢复。 |
| 语言与类别 | 简体中文，建议 Workflow & Planning |
| 检索词 | 书签同步、收藏夹、Google Drive、回收站。融入自然描述，不追加关键词列表 |
| 支持 | [项目反馈](https://github.com/DarkDarkdDarkWine/bookmark-bridge/issues) |
| 图片 | [素材目录](../store-media/) 中的 01 至 05 和两张 promo 图。截图为离线示例，提交前按当前界面核对 |

名称和简短说明来自联网包清单。上限分别为 [75](https://developer.chrome.com/docs/extensions/reference/manifest/name) 和 [132](https://developer.chrome.com/docs/extensions/reference/manifest/description) 个字符。分类和检索词参见[商品详情](https://developer.chrome.com/docs/webstore/cws-dashboard-listing)及[分类建议](https://developer.chrome.com/docs/webstore/best-practices)。

### 详细说明

```text
在一台电脑上收藏网页，另一台电脑也能从原来的文件夹里找到它。书签桥通过你自己的 Google Drive，在已关联的桌面浏览器之间双向同步书签。

先用「试用示例」离线体验搜索、整理和恢复。正式同步需要 Google 账号和可用的 Google Drive。建议先导出各端收藏夹，再从有书签的一端开始。授权后核对账号和数量，确认首次上传，然后在每台电脑分别预览并启用原生书签同步。新端为空时可确认下载。已有内容不一致时会暂停关联，请先核对两份收藏。

启用后照常点击星标。书签名称、完整网址、文件夹、顺序和普通删除都会同步。同一个网址可以保留在不同目录。误删可从书签桥回收站恢复。关联后，本机一轮新增的书签和文件夹合计达到 10 项时，上传前会请你确认。批量移除也会触发核对。分多轮少量新增仍可能自动同步。可在左下角暂停、恢复同步，暂停后还能清除本机数据。选择「撤回本机同意」可停止此浏览器配置中的书签处理，其他设备和 Google 账号授权不受影响。浏览器关闭、休眠或断网会延迟同步。

同步范围包括可写的书签栏、其他书签和可用的移动收藏，支持 HTTP 与 HTTPS 网址。浏览器自带同步可能把改动带到更多设备，建议每个自带同步账号只在一台电脑启用书签桥。请勿让其他同步扩展同时写入同一组书签。

加密快照和恢复密钥保存在同一个 Drive 应用专属目录。能读取该目录的一方可以解密书签。请妥善保护账号。
```

## 隐私与权限表单

**单一用途**　通过用户自己的 Google Drive 在已关联的桌面浏览器间同步书签，支持核对改动和恢复误删。

| 权限或字段 | 后台说明 |
| --- | --- |
| `bookmarks` | 为首次建库和原生关联读取可写书签树。经确认后监听并写回已关联的书签。用户选择隔离自检时创建并撤销临时测试目录。 |
| `alarms` | 浏览器运行时定期检查云端版本、发送待上传变更并在暂时失败后重试。 |
| `identity` | 用户主动授权时取得 Google 访问令牌，后台续用授权，失效时提示重新授权。 |
| `https://www.googleapis.com/*` | 通过 HTTPS 调用 Drive API 核对账号，读写本应用的密钥和书签快照，清理已核对的旧版本。 |
| `drive.appdata` | 仅需 [Drive 应用专属数据](https://developers.google.com/workspace/drive/api/guides/appdata)，另用 [about.get](https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get) 核对账号标识和邮箱。 |
| 远程代码 | 否。执行代码随扩展打包，联网交换授权信息与数据。 |

**数据类别建议**　按[隐私表单](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)和[用户数据问答](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)核对最终包，包括本机处理和直传用户网盘的数据。

- 个人身份信息包括 Google 邮箱和账号标识。身份验证信息包括 OAuth 访问令牌。
- 按网页历史披露收藏的完整网址，按网站内容披露可能源自网页的标题。扩展不读取完整浏览历史、网页正文或表单。
- 按用户活动披露书签增删、移动及时间等变更记录，不采集页面点击流、击键或鼠标轨迹。
- 逐项核对后台承诺，包括仅为同步和恢复处理数据、不出售、不作无关转移、不作广告或信用评估。发布者确认属实后再勾选。

**授权前提示建议**　连接后将核对你的 Google 邮箱与账号标识，读取本应用的 Drive 数据。首次建库会读取本机书签供预览。确认后，书签名称、完整网址、目录、顺序、变更记录和恢复密钥将保存到你的 Drive。原生同步需另行确认，启用后删除也会传播。可随时在收藏页暂停同步或撤回本机同意。

## 审核测试说明

```text
离线体验请点「试用示例」，搜索、编辑、预览并取消，再移一条到回收站并恢复。退出示例后测试联网功能。

准备两台电脑或两个独立的 Chrome 测试配置 A、B。仅用可访问 Drive 的全新 Google 测试账号，两端登录同一账号，关闭内置书签同步和其他同步扩展。登录后再次核对两端没有个人书签。A 在书签栏建两个文件夹，每个各存一条 https://example.org/，名称分别为甲和乙。B 的可写书签保持为空。

A 点「同意并连接 Google Drive」，授权并核对邮箱和数量，点「确认上传并建库」。选「预览原生关联」和「确认启用双向同步」。完成后 B 同样连接，点「确认连接」，预览后确认下载。B 应有甲、乙各一条。两端再次同步，数量应不变。

在 B 的原生书签中给甲改名并移动，等 A 收到后删除该条。A 应保留乙。在书签桥回收站预览并恢复甲，检查两端目录和数量。若提示「核对批量变更」，先检查传输方向和名单，仅确认合成数据。在 B 点「暂停同步」，等显示「已暂停」后在 A 新增一条示例，核对 B 尚未接收。B 点「恢复同步」并确认后，新条目应出现一次。在 B 选择「撤回本机同意」，重开书签桥应仍停用。选择「重新同意本机处理」，确认仍为暂停。导出所需备份，点「清除本机数据」，确认原生书签保留。按隐私政策断开并删除测试库。
```

## 送审前核对，勿粘贴到商店

Google 正式项目已创建，只申请 `drive.appdata`。授权页域名已完成 DNS 所有权验证，Google 已向外部受众发布授权页并显示已验证品牌。按[官网生成与检查](../store-readiness.md#官网生成与检查)核对商店政策页 `/chrome-privacy` 和 Google 授权页使用的 `/privacy`。

1. 使用正式 ID 对应的联网包，核对公开授权受众及 API 可用性。用全新测试账号走完上面的流程，另验重启、撤权和续期。[受限访问资料](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions)只在审核后台安全提供。离线版不能替代完整测试。
2. **公开政策网址。** 在发布者控制的网站托管隐私政策，核对匿名可访问、支持入口有效。分别将独立政策和合并政策链接填入商店与 Google OAuth 配置，检查扩展内说明和首屏提示是否一致。核对[有限使用要求](https://developer.chrome.com/docs/webstore/program-policies/policies)和 [Google API 用户数据政策](https://developers.google.com/terms/api-services-user-data-policy)。
3. 实测暂停时的待上传、重启、恢复、导出和清除。确认内置说明、公开政策、截图、清单及数据类别都对应本次上传的包。
