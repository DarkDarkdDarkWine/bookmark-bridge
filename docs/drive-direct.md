# Google Drive 直连预览

**日常使用请保留已发布的 [v0.11.0](https://github.com/DarkDarkdDarkWine/bookmark-bridge/releases/tag/v0.11.0) 脚本版。** 本页说明开发分支的直连版。它有独立的本机数据库、Drive 应用空间和密钥。1.0.1 是开发构建版本，尚未上架。

直连版让每台电脑用同一 Google 账号连接书签库。用户无需部署脚本、传递配对文件或另设密码。请只在独立配置用合成数据测试，避免两个版本同时写入一组原生书签。从原生书签建新库不会迁移旧版的历史、冲突或回收站。

| 目标 | 入口 | 可以验证什么 |
| --- | --- | --- |
| 看界面、试整理 | 两端离线包中的 **试用示例** | 无扩展或主机权限，不登录、不读取原生收藏 |
| 复现双向同步 | [隔离测试](#隔离测试) | 真实书签 API、临时配置，Google 登录和 Drive 由测试程序模拟 |
| 接入真实 Google Drive | [联网构建](#联网构建) | 使用配置好的两端 OAuth 客户端和 Edge 授权服务，按[真实授权验收](#真实授权验收)核对同一份库 |

## 使用流程

1. 使用专门的测试账号和两个独立的桌面浏览器配置，关闭内置书签同步，不安装其他同步扩展。登录后再次检查原生收藏夹，确认没有从账号带回个人书签。在第一端建立两个测试文件夹，分别收藏同一 HTTP 或 HTTPS 网址，使用不同名称。第二端保持为空。先导出备份。
2. 安装对应版本，点击工具栏的书签桥图标。**试用示例** 可以直接体验搜索、整理、预览和恢复，退出后丢弃示例。联网包请先读 **隐私与数据删除**，再点 **同意并连接 Google Drive**。Chrome 需要能提供 Google 身份的浏览器配置。Edge 会打开 Google 授权窗口，并通过发布者的授权服务完成兑换和续期。
3. **先从有书签的一端建库。** 核对 Google 邮箱、书签和文件夹数量，确认无误再点 **确认上传并建库**。应用专属目录里已有库时，先下载供核对，点 **确认连接** 后接入。确认前不会把本机书签写入网盘。
4. 在 **原生书签设置** 中点击 **预览原生关联**。名称、完整网址、目录和顺序一致时可 **确认启用双向同步**。本机为空时可以确认下载。两边都有内容且不一致时会停止关联，请保留两份导出并人工核对。遇到不支持的网址或无法辨认的根目录时先解决提示。
5. 等第一端完成后，在第二端用同一 Google 账号连接，确认看到同一份库再启用。若意外出现首次建库提示，取消操作并核对账号与应用配置。不要创建第二份库。
6. 关联后可照常点击星标、Ctrl+D 或 ⌘D 收藏。同步范围为可写的书签栏、其他书签和可用的移动收藏。原生同址书签可以并存，改名、移动、重排和普通删除也会同步。冲突在收藏页处理。浏览器运行时约每分钟检查一次，休眠、断网、限流和关闭浏览器会推迟同步。

自带账号同步可能把修改带到更多设备。接入时每个自带同步账号建议只在一台电脑启用书签桥。手机与电脑之间的同步仍由浏览器提供。

### 核对批量变更

原生关联后，出现以下情况会暂停原生同步。打开 **原生书签设置 → 核对批量变更**，检查传输方向、数量、名称和网址。需要时先下载写前备份。写前备份不含本批新增内容，请另外保留本机导出。

- **本机新增**　同一轮检测到至少 10 个新增项目，上传前需确认。书签和文件夹合计，同址书签分别计数。原地改名、移动和系统映射目录不计入。首次建库和空端下载使用各自的关联预览。
- **移除**　上传或下载时，单轮移除至少 5 项，或一次移除全部已映射项目且至少 2 项，均需确认。

仅确认你认可的变更。核对期间内容变化时需要重新预览。**新增阈值按单轮计算。** 浏览器分多轮带回旧收藏时，每轮不足 10 项的内容仍可能自动上传。测试请使用不含私人收藏的独立账号。

## 暂停、撤回同意与清除

| 什么时候用 | 操作和影响 |
| --- | --- |
| 暂停本机收发 | 在收藏页左下点 **暂停同步**。显示「已暂停」后不再发起新的同步读写，已发出的请求可能完成。待上传记录保留。其他设备和浏览器自带同步不受此开关控制 |
| 继续收发 | 点 **恢复同步** 并确认。暂停期间的修改和删除，包括已关联原生收藏中的变化，也会参与同步 |
| 停止处理本机书签 | 选择 **撤回本机同意** 并确认。当前浏览器配置里的所有书签桥页面和后台会停止读取、解密和同步，重启后仍生效。未保存的编辑会丢失，已保存的待传记录和备份保留。已经交给浏览器或服务端的操作可能完成 |
| 撤回后重新使用 | 选择 **重新同意本机处理**。已连接的库保持暂停，可先查看和备份，再单独恢复同步。若已清除数据，需重新连接 |
| 撤回后清除缓存 | 在停用页点 **清除本机数据**，核对两次提示。停用期间无法读取待传数量，清除会舍弃未上传记录和本机写前备份。清除后仍停用 |
| 误删或误改 | 在 **回收站** 预览并恢复。**下载加密备份** 保存当前库，原生设置的 **下载写前备份** 保存写入前的关联基线。连接原库后可 **从备份导出 HTML**，得到明文书签树，不含历史、回收站或原生 ID。请在空白配置中检查，按需恢复 |
| 保留本机备份并断开 | 先 **停用原生同步**，确认没有未上传记录，再点 **断开本机连接**。仅停用原生同步时，扩展收藏页仍可同步。断开后如需删除缓存，另点 **清除本机缓存与写前备份** |
| 不再上传并清除本机资料 | 先暂停，导出需要的备份，再点 **清除本机数据**。会删除本机缓存、关联、写前备份和扩展保存的授权资料。未上传内容经确认后会丢失。原生收藏、网盘资料和下载文件仍保留 |

如需在多端停用，请在各浏览器配置分别撤回。若 Google 登录窗口仍开着，请将它关闭。撤回本机同意和清除数据均保留 Google 账号授权，可另行[管理 Google 账号授权](https://myaccount.google.com/connections)。要删除云端库，先在各端停止同步，保留需要的明文导出，再删除 Drive 隐藏应用数据。删除密钥后加密备份可能无法恢复。撤销 Google 访问需要单独操作。详见 [Chrome 隐私政策](submission/chrome-privacy.md)和 [Edge 隐私政策](submission/edge-privacy.md)。

## 两端如何连接

两端都使用 [Drive 应用专属数据权限](https://developers.google.com/workspace/drive/api/guides/appdata)。书签由扩展直接与 Drive 交换。应用目录通常保存一个密钥文件和最近八份加密快照。清理失败时可能暂时更多，回收站仍会增加快照体积。快照写入后回读核验，限流后延迟重试。账号或库发生变化时会停止写入。**能读取该应用目录的一方可以解密书签。**

- **Chrome** 使用 [浏览器身份接口](https://developer.chrome.com/docs/extensions/reference/api/identity)获取和缓存访问令牌，后台静默取用。仅在主动连接或重新授权时交互。
- **Edge** 的[扩展授权模块](../direct/edge-auth.mjs)用 [`identity.launchWebAuthFlow`](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/api-support) 打开授权页。DarkWine 在 Cloudflare Workers 上运行[授权服务](../oauth-service/README.md)，处理回调、令牌兑换与刷新。书签不经过该服务。扩展在本机加密保存访问令牌和刷新令牌。服务程序不持久化用户令牌，但运营者和 Cloudflare 能接触授权码、校验串及令牌。持有有效令牌就有能力访问应用目录、取得恢复密钥并解密书签。

## 隔离测试

从仓库根目录使用 Node.js 22+。第一条命令运行直连、原生同步和授权服务测试。其余浏览器测试需要按 [CI 工作流](../.github/workflows/drive-direct.yml) 安装 Playwright 和配套 Chromium。含 `--edge` 的命令要求本机安装桌面 Edge。

```sh
node tools/ci-direct.mjs
node tools/ci-direct.mjs --smoke
node tools/ci-native-direct.mjs
node tools/ci-native-direct.mjs --edge --relay --operations
```

- `--smoke` 检查临时配置中的示例操作、外部请求和原生书签隔离。
- `--operations` 在两个目录中收藏相同名称和网址，逐步测试改名、修改网址、移动、排序、删除其中一份和跨端恢复。每次检查目录、顺序和回收站。四轮重复同步后，原生 ID 和快照版本应保持不变。
- `ci-native-direct.mjs` 使用两个临时配置和真实书签 API。`--edge` 选择第二端的浏览器，`--relay` 让第二端运行 Edge 构建和内存中的授权服务。可追加 `--wait-alarm`，关闭收藏页后等待后台检查。核对首次上传预览、空端关联、改名、暂停后刷新、恢复补发及清除。
- `node tools/check-ui.mjs` 和 `node tools/check-ui.mjs --edge` 检查界面，输出到 `store-build/ui-check/`。示例见[连接页](store-media/00-connect.png)、[浅色列表](store-media/01-library.png)和[深色列表](store-media/05-library-dark.png)。
- **验证边界**　以上均使用合成数据。Google 登录、令牌响应和 Drive 为模拟实现。结果以本次运行的退出码及通过、失败、取消数为准。[历史跨平台记录](https://github.com/DarkDarkdDarkWine/bookmark-bridge/actions/runs/53171492343)仅对应当时提交。

## 构建和打包

在仓库根目录使用 Node.js 22+ 和 Python 3.9+。只生成目录用 `node build-store.mjs 浏览器 模式`，生成目录和 ZIP 用 `python3 tools/package-store.py 浏览器 模式`。浏览器填 `chrome` 或 `edge`。模式任选下表一项。两条命令均不提交商店。

| 模式 | 清单版本 | 用途 |
| --- | --- | --- |
| `draft` | 0.99.1 | 不含授权配置的占位草稿，禁止送审 |
| `offline` | 1.0.1 | 无扩展和主机权限的离线演示 |
| `test` | 1.0.1 | 使用固定测试 ID、开发公钥和测试客户端的联网包 |
| `release` | 1.0.1 | 使用正式商店 ID 与正式客户端，包中不嵌入开发公钥。通过构建检查不代表具备送审条件 |

```sh
python3 tools/package-store.py chrome offline
python3 tools/package-store.py edge offline
```

加载已解压扩展时选择 `store-build/chrome-offline` 或 `store-build/edge-offline` 等对应目录。脚本在 `store-build/` 下生成 ZIP，回读根目录清单并输出 SHA-256。

## 联网构建

以下为维护者配置步骤。先在独立测试环境中验证，发布配置与测试配置分开。使用同一 [Google Cloud 项目](https://developers.google.com/identity/protocols/oauth2/cross-client-identity)内的两个独立客户端，启用 Drive API，配置受众、授权信息和 `drive.appdata`。更换项目或客户端后，重新核对两端能否读到同一份库。

```sh
node tools/test-extension-id.mjs chrome
node tools/test-extension-id.mjs edge
```

工具分别在已忽略的 `.store-local/` 生成测试配置，重复运行保留原 ID。公钥用于固定测试扩展 ID，私钥不落盘。客户端密钥不得写入扩展、本机配置示例、仓库或反馈记录。

| 配置文件 | 需要核对的字段 |
| --- | --- |
| `chrome-test.json` | 保留 `itemId` 和 `publicKey`。按 [Chrome OAuth 指引](https://developer.chrome.com/docs/extensions/how-to/integrate/oauth)创建绑定测试 ID 的扩展客户端，填写 `clientId` |
| `edge-test.json` | 保留 `itemId` 和 `publicKey`。另建 Web 客户端，填写 `clientId` 和 `brokerOrigin`。后者是授权服务的 HTTPS 源，不带路径、端口或末尾斜杠。Google 回调为该源下的 `/oauth/callback`。另核对扩展的 `getRedirectURL('done')`。按[服务说明](../oauth-service/README.md)配置服务端密钥、允许的扩展 ID 和日志策略 |
| `chrome-release.json` | 正式的 `itemId`、`publicKey` 和 `clientId`。构建时检查 ID 与公钥匹配 |
| `edge-release.json` | 正式的 `itemId`、`clientId` 和 `brokerOrigin`。如提供 `publicKey` 也会核对匹配。服务端需要绑定正式扩展 ID |

完成对应配置后，使用 `python3 tools/package-store.py chrome test` 或 `python3 tools/package-store.py edge test` 生成联网测试包。正式包将模式改为 `release`。构建脚本不会自动创建 OAuth 客户端、部署服务或验证线上配置。

### 真实授权验收

隔离测试项目中的 Chrome 和 Edge 均已完成真实 Google 授权。下表区分扩展收藏页和浏览器原生收藏夹。

| 验收范围 | 实测结果 |
| --- | --- |
| Edge 原生收藏夹 → Chrome 扩展收藏页 | 两条同网址的合成书签通过 Drive 自动同步，两条均保留 |
| Chrome 扩展收藏页 → Edge 原生收藏夹 | 修改其中一条后再删除，Edge 保留另一条同址书签 |
| 恢复 | 从 Edge 端书签桥回收站恢复后，数量和顺序还原。Chrome 扩展读回第 5 版，回收站为 0 项 |
| 暂停与恢复 | 距初次授权超过 10 小时，暂停 Edge 后在 Chrome 收藏页改名。Edge 原生收藏仍为旧标题，恢复后收到第 6 版，未再次要求交互登录 |
| Chrome 原生关联 | 登录后本机已有书签，内容与云端不同。预览阻止了关联，没有覆盖现有书签。这次联网测试没有写入 Chrome 原生收藏夹 |

**仍待验证**　用确认无个人书签的独立账号完成 Chrome 原生接入与两端原生读写。在正式候选包重启后验证后台续期。撤权后应停止写入，重新授权时应核对原账号和库。还需在候选包上复测拒绝授权、重复同步、重排、批量拦截、断网补发、暂停和清除。

只记录版本、通过情况和数量，避免保存邮箱、真实网址、文件标识、令牌及响应正文。

送审前另按[商店评估](store-readiness.md)核对[官网生成与检查](store-readiness.md#官网生成与检查)、[商品说明与审核步骤](submission/)和[截图与宣传图](../tools/store-media/README.md)。

### 界面与快捷键

按 `/` 或 `⌘ K`、`Ctrl K` 聚焦搜索。单击文件夹分组标题折叠列表，左栏文件夹前的箭头单独控制子目录。使用排列方式旁的行距按钮切换紧凑显示。悬停或用 Tab 聚焦书签行可复制网址、编辑或移动条目。深浅配色跟随系统。
