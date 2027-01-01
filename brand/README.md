# 书签桥图标

<img src="icon-512.png" width="180" height="180" alt="书签桥，白色与薄荷绿的书签折成桥拱">

| 资源 | 用途 |
| --- | --- |
| [16 px](icon-16.png) · [32 px](icon-32.png) · [48 px](icon-48.png) | 浏览器工具栏、标签页和扩展列表 |
| [128 px](icon-128.png) | 扩展清单与商店图标。四周各保留 16 px 透明边距，图形占 96 × 96 px |
| [512 px](icon-512.png) | 产品介绍和商店宣传素材 |
| [原始图稿](bookmark-bridge.png) | 1254 × 1254 透明 PNG，用于重新导出各尺寸 |

常规扩展构建读取这里已经导出的 PNG，无需安装图像处理依赖。重新生成时在仓库根目录运行以下命令。

```sh
npm install --prefix tools/brand --no-save --package-lock=false sharp@0.35.6
node tools/brand/export.mjs
node --test tests/direct-build.test.mjs
```

更换原始图稿时请先核对 [导出脚本](../tools/brand/export.mjs) 的画布尺寸和可见区域，然后更新[商店素材](../tools/store-media/README.md)。
