# 书签桥 AI 操作手册

> 对于直连预览，使用[独立操作手册](docs/drive-direct.md)，禁止将测试版与脚本版并行关联到同一个原生书签库。

适用于 [Google Drive 版 0.11.0](README.md)。先确认用户要核对导出、检查运行状态、接入浏览器，还是迁移旧库。按已授权的范围执行，完成后给出可验证的结果。以下命令从源码仓库根目录运行，使用 Node.js 22+。

按用户指定的电脑和浏览器配置逐端操作。所有已关联的桌面端地位相同，不要求安装某个特定品牌，也无需指定主机。多端核对时，可选一份导出作为比较基准，分别与其余导出比较，不赋予它覆盖权限。手机到桌面的账号同步由各品牌负责。先区分这一步与书签桥的桌面同步，再判断问题在哪一段。

## 任务选择

| 用户目标 | 入口与输入 | 会发生什么 | 通过条件 |
| --- | --- | --- | --- |
| 核对两端原生书签 | [离线核对](#离线核对)，两份 HTML 路径 | 只读导出文件，不联网 | `sameTree=true` 表示导出树逐项一致 |
| 检查安装和实时状态 | [联机检查](#联机检查)，各端浏览器界面 | 插件可能上传或应用待同步内容 | 正式库、原生已开启、已同步，版本与数量相符，无待核对项 |
| 安装或新增一端 | [接入浏览器](#接入浏览器)，安装包、库状态、配对文件与密钥路径 | 加载扩展，确认后可能写入云端和本机 | 各端通过原生关联，联机检查通过 |
| 检查程序或复现问题 | [隔离测试](#隔离测试)，源码与合成数据 | 使用临时目录和模拟云端 | 测试退出码 0，失败与取消均为 0 |
| 合并旧 Google 记录 | [迁移旧库](#迁移旧库)，原配对、原密钥、独立备份目录 | 预览、切换、回读、回收分开执行 | 云端回读及各端核对通过 |
| 误删或冲突 | [恢复与冲突](#恢复与冲突)，用户指定的项目和目标位置 | 确认会传播到其他端 | 两端对应项目及位置符合预期，冲突消失 |

不要把 `.key`、`.bbpair` 的内容、部署地址、明文书签或带查询参数的网址写入聊天、日志或 Git。用系统文件选择器选择本机文件，按需由用户完成账号登录和授权。只拿到源码时，可以验证程序，无法据此断言用户设备已同步。

## 离线核对

适合要求严格只读的任务。使用用户指定的两份 Chromium 格式书签 HTML。不要为此打开插件页或点「立即同步」，这些动作可能触发写入。缺哪端导出就报告哪端缺失。

将 `FILE_A` 和 `FILE_B` 设为两份文件的本机路径，保留 A、B 与实际设备的对应关系。以下命令直接使用仓库解析器，只向标准输出写一行 JSON。无需配对文件、密钥或 Google 账号。

```sh
node --input-type=module -e "
import { readFile, stat } from 'node:fs/promises'
import { parseBookmarkHtml } from './extension/audit-html.mjs'
import { MAX_FILE_SIZE, summary } from './extension/audit-data.mjs'
import { compare } from './extension/compare.mjs'

async function parse(file) {
  const info = await stat(file)
  if (info.isFile() === false || info.size > MAX_FILE_SIZE) throw Error()
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file))
  return parseBookmarkHtml(text)
}
try {
  if (process.argv.length !== 3) throw Error()
  const [a, b] = await Promise.all(process.argv.slice(1).map(parse))
  const result = summary(compare(a, b), compare(b, a))
  const sameTree = JSON.stringify(a) === JSON.stringify(b)
  console.log(JSON.stringify({
    sameTree, a: result.edge, b: result.chrome,
    aToB: result.edgeToChrome, bToA: result.chromeToEdge,
    reviewA: result.edgeReview, reviewB: result.chromeReview
  }))
  if (sameTree === false) process.exitCode = 1
} catch {
  console.error('无法核对。请检查两个路径、文件大小与原生 HTML 格式。')
  process.exitCode = 2
}
" -- "$FILE_A" "$FILE_B"
```

- **退出 0**　解析后的名称、网址、层级与顺序一致。只证明这两份导出当时一致，无法证明后台正在同步。
- **退出 1 且有有效 JSON**　发现差异。先读 `a.bookmarks`、`b.bookmarks`、两端 `folders`。再分方向汇报 `aToB` 与 `bToA`，不要把两个方向相加。`new` 为未匹配，`elsewhere` 为同址异名或异位，`changed` 为同名异址，`extra` 为来源多出的份数，`unsupported` 为跳过项。若两端书签全部匹配但 `sameTree=false`，继续核对空目录、文件夹层级和排列顺序。不要仅凭相同 URL 建议删除。
- **退出 2**　输入缺失、文件过大或解析失败。其他异常、无有效 JSON 时也不能判为一致。

可用仓库内的合成文件验证命令。将命令末尾两个路径参数都替换为 `fixtures/audit.html`，预期退出 0，双方各 3 条书签。若用户需要可视化明细，可按[本地核对说明](docs/mac.md)生成报告，报告含明文，留在本机。

## 联机检查

1. 在各端扩展管理页（如 `chrome://extensions/` 或 `edge://extensions/`）找到「书签桥 · Google Drive」，分别记录版本、是否启用和当前浏览器配置。若用户只授权离线核对，改走上节。
2. 通过扩展图标打开收藏页。出现「连接你的收藏」或「重新连接收藏」时记录未连接。「本机示例」与「测试库」不能当作正式库验收。看到「原生书签设置」表示尚未关联。
3. 对已开启的正式库，记录各端「原生书签」状态、同步状态、「云端快照 · 第 N 版」、全部书签数、回收站数、冲突提示和待处理冲突。显示「已留存 N 条加密记录」时按旧记录库报告，不能把 N 当作快照版本或书签数。
4. 需要刷新且用户允许正常同步时，先在修改端点「立即同步」，等待结束后再检查接收端。待同步或版本暂不相同时先等本轮传输结束。若仍有差异、身份变化或「待核对」，保留现场并报告。不要用清库、重装、导入 HTML 或确认批量移除来消除报警。
5. 状态与数量一致只代表运行检查通过。如需证明内容一致，用同一时间段导出的两份 HTML 离线核对。如需验证实际写入，使用[隔离测试](#隔离测试)。

## 接入浏览器

按 [README 首次安装](README.md#首次安装)核对版本、备份、账号同步和其他写入工具。以下步骤对应插件可见控件，不能用迁移命令代替。

- **已在使用**　若已有正确关联，检查即可。若只是升级，在原目录更新并重新加载，保留浏览器配置、部署地址和配对。不要卸载现有实例。
- **新建正式库**　按[部署步骤](README.md#配置自己的-google-drive)准备自己的项目和文件。第一端选择 `.bbpair`、32 字节 `.key` 以及初始 HTML 或匹配的 `.bbcloud`。检查联机测试未勾选，点「预览连接」，核对库类型和数量后才「确认连接收藏库」。
- **新端加入或重连**　沿用原配对与原密钥，首次建库文件留空。不要新建脚本或重置密钥。无法确定是空库还是已有库时，先确认库的来源。
- **关联原生**　每个浏览器配置单独进行。隔离自检会临时写入原生书签栏，成功标志是「原生自测通过」。再点「预览原生关联」。本机一致时只建映射。本机为空时会下载云端全部内容。只在预览与授权范围一致时点「确认启用双向同步」。非空且有差异时停止，保存导出并离线对比。

## 隔离测试

```sh
node --version
node --test tests/google-build.test.mjs tests/native-flow.test.mjs tests/compact-sync.test.mjs tests/google-migrate.test.mjs
```

运行 `node --test` 可做全量回归。`node build-google.mjs` 会写入 `google-extension/Chromium/`，用独立源码副本可避免改到浏览器正在加载的目录。检查生成的 `manifest.json` 名称、版本与预期一致。解压的发行附件不含源码测试套件。

真实浏览器端到端演练使用[独立项目、空配置和合成书签](docs/google-drive.md#端到端测试方法)。新增、改名、移动、排序、删除、恢复分别核对接收端。无新操作时重复同步，版本与数量应不变。插件的「联机测试」只覆盖收藏页，「隔离自检」只覆盖一端原生读写。

## 迁移旧库

`google/migrate.mjs` 只用于旧 Google Drive 记录库。按[迁移指南](docs/google-drive.md#迁移已有库)准备路径、停止编辑、验证独立备份并升级原部署。所有阶段使用同一备份目录和同一对文件。测试库每次都追加 `--test`，使用原测试密钥。

```sh
node google/migrate.mjs preview --dir "$dir" --pair "$pair" --key "$key"
```

将上述命令的 `preview` 替换为当前授权阶段。分步运行并检查退出码和 JSON 输出。发生错误时保留现有文件，先核实上一步结果。

| 阶段 | 副作用与验收 |
| --- | --- |
| `preview` | 只读云端，在本机写入三份新文件。核对 `library`、`books`、`folders`、`trash`、`conflicts`、`issues`。`records` 是旧文件数。 |
| `commit` | 切换到快照。先核对预览和部署。若收到超时，先 `verify`，避免把已提交误判为未提交。 |
| `verify` | 依赖原预览文件。首版应为 `revision=1` 且 `exact=true`。出现后续版本时核对 `current` 和新增操作。随后检查所有接入端。 |
| `retire` | 仅在用户已授权清理且前述核对通过时执行。把清单内的旧文件移入 Drive 回收站，核对 `retired=records`，再回读云端。保留配对文件与本机备份。 |

## 恢复与冲突

单项误删按[回收站恢复](README.md#日常使用)操作。批量移除先保存写前备份，核对方向和受影响项。并发冲突按用户选择保留现状或采用修改。整库恢复先在独立空库和新配置中用原密钥验证，详见[备份与回退](docs/google-drive.md#备份与回退)。

## 汇报结果

报告实际执行的范围、证据、是否改动和未验证内容。可用下面的格式。按实际设备增减 `clients` 数组里的记录，使用匿名标签。未知值保留 `null`，未实测的项目不要填成成功。

```json
{
  "task": "live-check",
  "result": "not_verified",
  "clients": [
    {"id": "A", "browser": null, "platform": null, "version": null, "native": null, "sync": null, "revision": null, "books": null, "trash": null, "conflicts": null},
    {"id": "B", "browser": null, "platform": null, "version": null, "native": null, "sync": null, "revision": null, "books": null, "trash": null, "conflicts": null}
  ],
  "changes": [],
  "unverified": []
}
```
