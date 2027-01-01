# 书签桥的隐私与数据删除

选择与你安装的版本对应的说明。Google Drive 直连版与 v0.11.0 脚本版使用独立的云端数据和本机缓存。

| 版本 | 授权方式 | 详细说明 |
| --- | --- | --- |
| Chrome 直连版 | Chrome 管理访问令牌，扩展直接访问 Drive 应用专属目录 | [Chrome 隐私政策](submission/chrome-privacy.md) |
| Edge 直连版 | DarkWine 的授权服务处理授权码和令牌，扩展直接访问 Drive 应用专属目录 | [Microsoft Edge 隐私政策](submission/edge-privacy.md) |
| GitHub v0.11.0 | 通过自己部署的 Apps Script 配对，使用自己的密钥 | [脚本版配置、备份和恢复](google-drive.md) |

**直连版的信任范围。** 连接后，Google 账号的应用专属目录同时保存加密快照和恢复密钥。能读取该目录的一方也能解密书签。Edge 授权服务不转发书签，但在处理令牌时有能力使用令牌访问该目录。请在连接前阅读对应的隐私政策。

## 暂停和清除直连版数据

1. 逐个设备选择 **暂停同步**。等界面显示“已暂停”，本机就不会再发起新的云端同步或原生书签读写。其他设备和浏览器自带同步需分别处理。
2. 需要保留的资料请先导出。如果要删除整个库，请在删掉 Drive 中的恢复密钥前导出可用的 HTML 备份，妥善保管其中的明文网址。
3. 暂停后选 **清除本机数据**。已断开的设备可选 **清除本机缓存与写前备份**。尚未上传的改动会丢失，原生书签和已下载文件仍保留。
4. 需要删除云端库时，在 Drive 设置的“管理应用”中找到书签桥并[删除隐藏的应用数据](https://support.google.com/accounts/answer/6374270)。要撤销授权，在 [Google 账号的第三方连接](https://myaccount.google.com/connections)中移除访问权限。两步相互独立。

反馈问题请使用[项目反馈页](https://github.com/DarkDarkdDarkWine/bookmark-bridge/issues)，不附上私人网址、邮箱、备份、密钥或令牌。
