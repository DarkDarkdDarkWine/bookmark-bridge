# Edge 的 Google 授权服务

供扩展维护者部署一次。用户在 Edge 中授权自己的 Google 账号，无需自建服务、填写客户端 ID 或另设密码。Chrome 继续使用浏览器提供的授权接口。[Microsoft 的支持表](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/api-support)说明 Edge 不支持 `identity.getAuthToken`。

**当前目录提供源码、配置模板和离线测试。仓库本身不会部署服务。**

## 信任边界

扩展直接请求 Drive。这个 Worker 只向 Google 的固定令牌端点发起兑换或刷新请求，没有书签读写接口、数据库、用户令牌缓存或应用日志。Google Web 客户端密钥保存在服务端。用户刷新令牌由 Edge 扩展在本机加密保存。

**授权码、校验串和令牌会经过服务内存。** 授权服务运营者和托管平台处于信任边界内。拿到有效访问令牌的一方可访问该账号的应用专属目录，包括恢复密钥。发布前要在隐私说明中列出实际运营者、域名、托管平台、处理的数据和撤销方法。停用本机同步不会撤回 Google 的授权，用户可以在 [Google 账号的第三方连接](https://myaccount.google.com/connections)中撤销。

## 离线验证

在仓库根目录用 Node.js 22 运行，无需 Cloudflare 账号、Google 凭据或联网。

```sh
node --test tests/oauth-service.test.mjs
```

测试将 Google 响应替换为内存数据，核对成功、取消、错误回调、预检、权限超出范围、令牌轮换及网络失败。它不证明 Google 已批准生产客户端或 Edge 能访问 Chrome 创建的同一份云端数据。

## 配置 Google 和 Edge

1. 在 Chrome 客户端所在的同一 [Google Cloud 项目](https://developers.google.com/identity/protocols/oauth2/cross-client-identity)中启用 Drive API，另建 **Web application** OAuth 客户端。只申请 [`drive.appdata`](https://developers.google.com/workspace/drive/api/guides/appdata)。使用自己控制且可验证的 HTTPS 域名，配置公开主页、隐私政策、支持联系方式和授权域名。参照 [Google OAuth 政策](https://developers.google.com/identity/protocols/oauth2/policies)处理品牌及审核要求。外部应用在 [Testing 状态](https://developers.google.com/identity/protocols/oauth2)下，这类刷新令牌通常只有 7 天有效期。
2. 在 Google 的 Web 客户端中登记精确回调 `https://oauth.example.org/oauth/callback`，将示例主机替换成自己的域名。专用客户端只登记这一项。开发、测试和生产分别配置，不将测试扩展 ID 加入生产环境。
3. 确定 Edge 正式扩展 ID，核对 [`chrome.identity.getRedirectURL('done')`](https://developer.chrome.com/docs/extensions/reference/api/identity) 的实际值。它是 Worker 返回扩展的第二跳。Google 回调和扩展回调不可交换。
4. 扩展只需 Web 客户端的公开 ID、服务源、对应主机权限及 CSP 允许的连接地址。扩展包、源码、截图和日志中不得包含 `WEB_CLIENT_SECRET`。

## 配置 Cloudflare Worker

模板使用 [自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)，要求该域名在自己的 Cloudflare 账户中可用。[Workers 免费额度](https://developers.cloudflare.com/workers/platform/limits/)有请求量和 CPU 上限。购买域名可能另有费用。服务不依赖付费存储。

| 配置 | 值 |
| --- | --- |
| `ORIGIN` | Worker 的 HTTPS 源，例如 `https://oauth.example.org`。不带路径、末尾斜杠或非标准端口。必须与模板的 `routes` 主机一致。 |
| `WEB_CLIENT_ID` | 上一步的 Google Web 客户端 ID，与 Edge 配置一致。 |
| `WEB_CLIENT_SECRET` | Google Web 客户端密钥，只放入同名 [Worker Secret](https://developers.cloudflare.com/workers/configuration/secrets/)。 |
| `EXTENSION_ID` | Edge 扩展的 32 字符 ID。也可改用 `EXTENSION_REDIRECT` 指定完整的 `https://<id>.chromiumapp.org/done`。同时提供时两者必须一致。 |

在 `oauth-service/` 中将 `wrangler.toml.example` 复制为 `wrangler.toml`，替换示例值，检查域名、路由和账号。用 Wrangler 执行本地打包检查。

若要让官网和授权服务共用一个域名，先从仓库根目录执行 `node tools/build-site.mjs`，再将以下配置追加到 `oauth-service/wrangler.toml`。目录相对于配置文件，切勿把整个 `.store-local` 发布到公网。授权路由由 Worker 处理，网页由静态托管提供。部署后按[官网检查](../docs/store-readiness.md#官网生成与检查)核对。

```toml
[assets]
directory = "../.store-local/site"
run_worker_first = ["/oauth/*", "/exchange", "/refresh"]
html_handling = "auto-trailing-slash"
not_found_handling = "none"
```

```sh
npx wrangler deploy --dry-run
```

以下命令会向 Cloudflare 发布变更，只有确定要上线时才运行。首次部署尚未提供密钥时，服务返回 503。第二条命令在提示时接收密钥并更新部署，切勿将密钥放在命令参数中。

```sh
npx wrangler deploy
npx wrangler secret put WEB_CLIENT_SECRET
```

确认 [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)、调用日志、链路跟踪、预览域名与额外路由已关。Google 会把一次性授权码放在回调查询串里，避免启用请求采样、实时跟踪、代理访问日志或记录请求体的排障工具。核对 CDN、WAF 和账户级日志策略，应用代码无法保证平台完全没有元数据留存。为令牌端点配置平台限流和额度告警。浏览器的 Origin 检查只能限制网页来源，不能证明请求一定来自真实扩展。

## 接口约定

扩展在用户点击连接后创建独立随机 `state` 和 `code_verifier`，建议各用 32 字节随机数转为无填充 base64url。按 [Google 授权码流程](https://developers.google.com/identity/protocols/oauth2/web-server)发起请求，固定 `response_type=code`、`access_type=offline`、`scope=https://www.googleapis.com/auth/drive.appdata`、`redirect_uri=ORIGIN/oauth/callback`，并按 [PKCE](https://developers.google.com/identity/protocols/oauth2/native-app) 设置 `code_challenge_method=S256` 和对应挑战值。首次需要刷新令牌时请求同意。禁止使用嵌入式自控登录页。

| 请求 | 返回与限制 |
| --- | --- |
| `GET /oauth/callback` | 302 到唯一扩展回调，查询串只含 `state` 与 `code` 或 `error`。状态必须为 43–128 个 base64url 字符。拒绝缺失和重复参数。不使用请求中的跳转地址。 |
| `POST /exchange` | JSON 对象仅含 `code` 和 `code_verifier`。校验串为 43–128 个 RFC 7636 非保留字符。服务端补充固定 Google 客户端、密钥和回调。 |
| `POST /refresh` | JSON 对象仅含 `refresh_token`。扩展应缓存未过期的访问令牌，避免每次同步都请求刷新。 |

扩展必须精确核对最后一跳、比对并消费一次性 `state` 后才兑换授权码。Worker 校验输入格式，实际 PKCE 绑定由 Google 在兑换时验证。无状态服务不保存登录事务，无法自行证明最初请求已使用 S256。

两种 POST 都要求浏览器自动发送匹配的 `Origin: chrome-extension://<id>`，使用 `Content-Type: application/json`、`credentials: 'omit'` 和 `redirect: 'error'`，请求体不超过 8 KiB。成功只返回 `access_token`、`expires_in`、`scope`、`token_type` 和可能存在的 `refresh_token`。权限缺失或不精确匹配时拒绝。刷新响应没有新刷新令牌时继续用本机原值，若有新值则安全替换。首次连接缺刷新令牌时应提示重新授权。

错误只返回 `{"error":"类别"}`。取消登录保留本机数据。遇到 `invalid_grant` 时暂停并请用户重新授权。遇到 `invalid_scope`、`invalid_request` 或 `forbidden` 时检查权限、配置及版本。服务端故障时退避重试，保留待同步记录。不要把令牌、响应正文或回调 URL 复制到问题报告。

## 上线验收

用独立测试账号与临时浏览器配置，先拒绝一次授权并确认没有写入。再用同一账号在 Chrome 建立合成书签库，在 Edge 确认读到同一个库和同一个文件 ID。验证后台续期、浏览器重启、撤销授权及重新连接。若两端未看到同一库，停止验收，禁止自动新建第二份库或覆盖本机收藏。无需上传真实用户书签进行验收。
