# Google Drive 直连预览

这个分支在做下一版书签桥。目标是让每个浏览器都能通过同一个 Google 账号找到书签库。用户无需部署脚本、传递配对文件或另设密码。

**现有用户请继续用 [v0.11.0](https://github.com/DarkDarkdDarkWine/bookmark-bridge/releases/tag/v0.11.0)。** 直连版与脚本版使用不同的应用空间、密钥和本地数据库。它们不会互相读写云端记录。两者若同时关联同一组原生书签，仍会通过浏览器互相影响。不要在日常配置中并行启用。

| 构建 | 可用范围 |
| --- | --- |
| Chrome、Edge 离线预览 | 无扩展权限。可浏览、编辑和恢复虚构书签，不触发登录 |
| Chrome 直连测试 | 需要开发者在 Google Cloud 为扩展 ID 配置 OAuth 客户端。须在独立配置中实测授权、续期、建库和跨设备同步 |
| Edge 直连 | 尚未提供联网包。现有脚本版的双向同步不受影响 |

## 已验证的范围

| 测试方式 | 结果 |
| --- | --- |
| 本机 Node.js 22 完整测试 | 322 项通过。包含重复网址、离线编辑、首次建库丢失回执、限流重试、批量删除保护和备份恢复 |
| [隔离构建与跨平台测试](https://github.com/DarkDarkdDarkWine/bookmark-bridge/actions/runs/53171492343) | Windows 与 macOS 工作流使用临时 Chromium 配置。以链接中的各平台结果为准 |
| Mac 上 Chrome for Testing 149 与 Microsoft Edge 159 | 使用真实书签 API，Google 授权和 Drive 由测试程序模拟。确认前不写入，空端接入成功。双向改名后重复拉取无副本。关闭两个收藏页再改名，Edge 下一次后台定时检查收到变更 |
| 待验证 | Google 签发的真实访问令牌及到期续期、真实 Drive 文件创建和跨设备读写、Edge 的长期授权方式 |

这些结果仅覆盖开发分支的合成环境。[演示截图](store-media/01-library.png)中不含个人书签。

## 使用流程

1. 第一次测试请新建一个浏览器配置，关闭品牌账号的书签同步，不安装其他同步扩展。使用合成的 HTTP(S) 书签，可以把同一网址分别放进两个文件夹。先用浏览器导出 HTML 备份。
2. 打开扩展。在离线包里点 **试用示例** 即可整理书签，退出会丢弃示例。联网包中点击 **连接 Google Drive**，在 Google 页面授权访问书签桥专用数据。Chrome 需能为当前配置提供 Google 身份。
3. **先在有书签的一端建库，等成功后再接入下一端。** 首次连接会显示 Google 邮箱、书签和文件夹数量。确认前不写入 Drive。应用专属目录内已有库时会预览该库，不上传本机树覆盖它。只读取浏览器提供的可写书签栏、其他书签和移动收藏。遇到不支持的网址或无法辨认的根目录时，保留原内容并暂停。
4. 在 **原生书签设置** 里点 **预览原生关联**。两边完全一致可建立映射。当前浏览器为空时，可确认下载。两边都有不同内容时暂停，分别备份、人工核对后重试。无需清空现有浏览器来测试。
5. 在另一个独立配置中用同一 Google 账号连接，重复预览和确认。关联后照常使用星标、Ctrl+D 或 ⌘D。建议每个厂牌同步账号只启用一个桥接点。各厂牌的账号同步和手机支持由浏览器管理。
6. 新增、改名、移动、排序和普通删除会同步。同址书签可并存。批量移除在原生设置核对，冲突在收藏页处理。后台大约每分钟检查一次，休眠、断网及浏览器关闭会推迟同步。过期授权可在收藏页重新授权。切换账号或云端库丢失会停止写入。

## 恢复和删除

- 误删时在书签桥 **回收站** 恢复。同步成功后再核对另一端。
- **下载加密备份** 保存当前库，原生设置中的 **下载写前备份** 保存原生写入前的关联基线。保留原应用数据，连接原库后可点 **从备份导出 HTML**。确认后生成明文的有效书签树，不含回收站、历史或原生 ID。请在空白隔离配置查看，选取需要的条目，避免整库重复导入。
- 断开前先停用原生双向同步。断开仍保留加密缓存，清除本机缓存与写前备份另需确认。云端数据与 Google 授权分别管理，详见[隐私与数据删除](privacy.md)。
- 本版不提供旧脚本库原地升级。以后迁移需要先备份并停用旧端，验证新旧库的原生树、历史和回收站。直接从原生书签建库不会带入旧版回收站或冲突历史。

## Google 登录和长期同步

登录 Google 确定账号，OAuth 授权允许扩展访问此应用的数据。访问令牌会过期。即使用户已在网页上登录，扩展仍需一条受支持的续期路径。

- Chrome 使用 [chrome.identity.getAuthToken](https://developer.chrome.com/docs/extensions/reference/api/identity)。只有用户点击连接或重新授权时请求交互。后台静默取令牌，401 会移除相应缓存并结束本轮，不在同一批写入中切换身份。
- [Edge 支持的扩展 API](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/api-support) 缺少上述接口。授权窗口可以显示 Google 登录，但窗口本身不管理令牌。[Google 网页令牌模式](https://developers.google.com/identity/oauth2/web/guides/use-token-model)在令牌到期时需要用户手势。另一选择是[托管授权码交换](https://developers.google.com/identity/protocols/oauth2/web-server)，由服务保管客户端密钥并处理授权令牌。该方案改变数据访问边界，当前没有部署。
- 直连仅请求 [drive.appdata](https://developers.google.com/workspace/drive/api/guides/appdata)。应用目录通常保存一个密钥文件和最近八份快照。快照使用预分配 ID 追加并回读校验，写入竞争会在后续轮次重新合并。首次上传前在本地记录账号摘要和预分配文件 ID，回执中断时复用同一 ID 继续。限流时先在本地排队，按响应要求延长重试间隔。若两个新端同时在空目录建库，可能形成两份元数据。发现后会停止，不会自动删除任何一份。轮换只针对校验过的过期快照，失败时可暂时超出八份。回收站仍会增加单个快照体积，快照上限小于 4 MiB。
- 恢复密钥随账号保存在同一专属目录。取得这个目录的访问权即可解密。旧脚本版密钥只在本地保存，两版的保护边界不同。

## 开发者与 AI 验证步骤

在仓库根目录使用 Node.js 22+。测试使用临时目录和合成数据，不能读取日常浏览器配置。验证脚本会检查每个构建的权限和包内容。

```sh
node tools/ci-direct.mjs
node build-store.mjs chrome offline
node build-store.mjs edge offline
```

在独立配置加载 `store-build/chrome-offline` 或 `store-build/edge-offline`。若需复现真实 Chromium 操作，按 [CI 工作流](../.github/workflows/drive-direct.yml) 安装 Playwright 及其测试浏览器，再执行 `node tools/ci-direct.mjs --smoke`。脚本使用临时配置，验证新增、刷新、退出、无外部请求和原生书签隔离。Windows 和 macOS 运行同一流程。再运行 `node tools/ci-native-direct.mjs`，脚本仅修改临时构建，在两个测试浏览器中使用真实原生书签 API，用模拟的 Google 登录和内存 Drive 做双端测试。安装了桌面 Edge 时可以加 `--edge`，加 `--wait-alarm` 可在收藏页关闭后等待接收端后台闹钟。以上测试不会代替真实 OAuth 验证。

### 仅开发者需要做的 Chrome 测试配置

1. 运行 `node tools/test-extension-id.mjs`。工具在忽略目录 `.store-local` 生成公钥和固定扩展 ID，不落盘私钥。请保留配置，重复执行不会换 ID。
2. 开发者账号需要满足 [Google Cloud 两步验证要求](https://docs.cloud.google.com/docs/authentication/mfa-requirement)。在独立 Google Cloud 项目启用 Google Drive API，配置 Google Auth Platform 的应用名称、支持邮箱、外部测试受众、测试账号和 `https://www.googleapis.com/auth/drive.appdata`。按 [Chrome 官方说明](https://developer.chrome.com/docs/extensions/how-to/integrate/oauth) 创建类型为 Chrome 扩展的 OAuth 客户端，填写上一步输出的 ID。无需客户端密钥。
3. 将客户端 ID 写入 `.store-local/chrome-test.json` 的 `clientId` 字段。执行 `node build-store.mjs chrome test`。核对 `store-build/chrome-test/manifest.json` 的公钥、OAuth 客户端和权限，保持配置文件在版本库外。只在独立配置中加载。
4. 人工完成登录，重复上面的使用流程。合成库在两端往返验证同址、移动、重排、断网后补发、删除恢复、批量拦截、退出重开、令牌到期和撤销。记录条目数与结果即可，不记录邮箱、网址、令牌或响应正文。失败时保留备份与现场，不切换到真实收藏。
5. 正式构建需使用商店分配的 ID 及其公钥，在同一项目另注册正式客户端。`.store-local/chrome-release.json` 包含 `itemId`、`publicKey`、`clientId`。核对控制台绑定后运行 `node build-store.mjs chrome release`。正式包不嵌入开发公钥。发布前还需完成人工验证、隐私说明托管、商店披露与审核账号准备。[商店素材](../tools/store-media/README.md) 使用离线合成数据。

## 给审核人员

离线演示覆盖书签操作和撤销，不能用于证明真实跨端同步。联网审核需提供可用的正式授权环境。用两份隔离配置，第一份创建两条同址书签，第二份为空。确认首次上传及两端关联后，第二份应出现两条。再从第二份移动一条、改名并删除，第一份应只剩另一条。在回收站恢复后两端应再次各有两条。重复同步应保持数量、顺序和目录一致。断开后按隐私说明清理测试数据。

权限用途为 `bookmarks` 读取及经确认写入原生收藏、`alarms` 后台对账、`identity` 管理 Google 授权、`https://www.googleapis.com/*` 调用 Drive API。扩展不执行远端代码，不申请浏览历史、所有网页或整个网盘的访问权限。

### 生成可解压的安装包

使用 Python 3.9+ 运行 `python3 tools/package-store.py chrome offline` 或 `python3 tools/package-store.py edge offline`。脚本先重新构建，再生成 ZIP、核对根目录中的清单并输出 SHA-256。ZIP 在 `store-build/`。离线预览包内容相同，解压后在对应浏览器中加载。Chrome 完成配置后可将模式改为 `test` 或 `release`。打包不会向商店提交任何内容。

### 界面与快捷键

按 `/` 或 `⌘ K`、`Ctrl K` 聚焦搜索。单击文件夹分组标题折叠列表，左栏文件夹前的箭头单独控制子目录。使用排列方式旁的行距按钮切换紧凑显示。悬停或用 Tab 聚焦书签行可复制网址、编辑或移动条目。深浅配色跟随系统。真实网址使用本地绘制的通用图标，示例包含随包提供的站点图形。

按 CI 步骤准备 Playwright 后执行 `node tools/check-ui.mjs`，已安装 Edge 时再执行 `node tools/check-ui.mjs --edge`。脚本仅使用临时配置和内置示例。画面保存在本机的 `store-build/ui-check/`，不包含个人收藏。参考[连接页](store-media/00-connect.png)、[浅色列表](store-media/01-library.png)和[深色列表](store-media/05-library-dark.png)。
