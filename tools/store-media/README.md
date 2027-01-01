# 重新生成商店素材

在仓库根目录用 Node.js 22+ 执行。系统需有中文字体。安装 Playwright 与其 Chromium 时需要联网，依赖只用于制图。

```sh
npm install --prefix tools/store-media --no-save --package-lock=false playwright@1.62.1
node tools/store-media/node_modules/playwright/cli.js install chromium
node tools/store-media/generate.mjs
```

如已安装 Playwright 配套的独立测试浏览器，可将 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指向它的可执行文件。脚本每次都创建临时浏览器配置，生成完成后删除临时构建和配置。

脚本构建商店版离线预览，检查扩展权限和主机权限均为空、无 OAuth 配置，再打开「试用示例」。它核对 7 条内置示例，通过界面新增 3 条示例，预览改名和移动后取消，将 3 条书签和 1 个文件夹移入回收站，再恢复其中 1 条书签。回收时间由测试时钟固定。这组截图只展示离线功能，不能据此判断账号授权、原生书签关联或云端同步是否连通。

脚本完成上述操作并核对 PNG 尺寸与 RGB 格式后，覆盖 [商店素材目录](../../docs/store-media/) 下的 6 张同名图片。上传前检查文字、图标和对话框是否完整，确认界面显示「本机示例」。

| 上传字段 | 文件 | 像素 |
| --- | --- | --- |
| 截图，按序展示分组、整理、变更预览、回收站 | `01-library.png` 至 `04-restore.png` | 1280 × 800 |
| 小宣传图 | `promo-440x280.png` | 440 × 280 |
| 大宣传图 | `promo-1400x560.png` | 1400 × 560 |

宣传图由 [artwork.mjs](artwork.mjs) 绘制，中央图标来自 [品牌文件](../../brand/icon-512.png)。提交时请复核 [Chrome Web Store 图片规范](https://developer.chrome.com/docs/webstore/images) 和 [Microsoft Edge Add-ons 提交规范](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension)。

[连接页面](../../docs/store-media/00-connect.png)与[暗色列表](../../docs/store-media/05-library-dark.png)是额外的界面预览，分别取自 `node tools/check-ui.mjs` 及 `node tools/check-ui.mjs --edge` 输出的 `chrome/1280x800-light/gate.png` 和 `edge/1280x800-dark/library.png`。
