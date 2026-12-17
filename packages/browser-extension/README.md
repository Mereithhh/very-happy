# Very Happy Browser

把桌面 Chrome 的指定标签页交给一个 Very Happy 个人会话。可以从手机发起，首次授权和每次重新连接都需要在目标电脑上核对连接码、选页。浏览器使用当前配置文件的登录态。

## 安装与使用

1. 使用本分支的 Web、会话 CLI 和目标电脑的 daemon，登录同一账号。中继沿用现有版本。更新 daemon 后要新开或重启会话，原有会话进程不会自动加载新工具。
2. 解压扩展包。在目标电脑的 Chrome 打开 `chrome://extensions`，开启开发者模式，点击「加载已解压的扩展程序」，选择含 `manifest.json` 的目录。保留该目录。源代码构建时选择 `packages/browser-extension/dist`。
3. 在普通个人会话右上角点「⋯ → 浏览器」，选电脑，点「连接」。在目标 Chrome 确认 **8 位连接码与聊天一致**，然后授权指定网页，或不选网页、仅新建空白页。
4. 可以试发「用浏览器工具读出已授权网页的标题，别做其他操作」。聊天显示设备、标签页数量和最近操作。会话或 Chrome 扩展管理页点「我来接管」即可断开。接管保留网页，不能撤销已发生的操作。

下图是隔离测试中的选页示例。只选了第一项，未选的页面不会出现在工具结果里。

![选页与连接码示例](approval.png)

## 使用边界

- 仅限可信私人会话及可信中继。授权按标签页生效，跟随跨站跳转，并包含它打开的标签页和弹窗。拖入已有标签不会授权。截图和页面内容会发给模型，可能进入聊天、日志和已分享的记录。密码、验证码及支付请先接管再操作。
- 关闭聊天或切换到其他会话不会自动撤销授权。等待批准 90 秒，连接后连续 10 分钟无工具操作自动断开。每台电脑最多 4 个并发连接，每个会话 1 个。共享参与者发来消息时，当前授权会被撤销。共享接收者、组织代办、团队成员进程、主 Agent 和精简工具模式没有入口。
- 机器与会话只走原账号的 RPC 通道。跨机器调用和返回内容对可信中继可见。浏览器侧使用一次性本机 WebSocket，校验扩展来源和随机路径。扩展使用 Chrome 的 debugger、tabs、tabGroups、storage 权限，不需要浏览器远程调试端口。关闭或停用扩展会断开连接。
- 连接页没出现时，确认设备在线、有图形桌面、扩展已在对应配置文件启用。可在 **目标 daemon 的环境** 设置 `VH_CHROME_PATH` 为浏览器可执行文件路径，`VH_CHROME_PROFILE` 为 Chrome 配置文件目录名（如 `Profile 1`）。客户端不会接收模型指定的程序或启动参数。
- 支持列出标签、页面快照、JPEG 截图、HTTP(S) 导航、点击、填表和常用按键。浏览器内部页、任意代码执行、上传文件、导出 Cookie 均无工具入口。遇到动作超时先检查页面，避免重复提交。

## 从源代码验证

在仓库根目录执行以下命令。使用仓库指定的 Node 和 pnpm 环境。

```sh
pnpm install --frozen-lockfile
pnpm -C packages/happy-wire build
pnpm browser:build
```

macOS 或 Linux 上可用带桌面的 Chrome for Testing 或 Chromium，在独立配置文件中运行端到端测试。指定实际浏览器的可执行文件路径。

```sh
CHROME_BIN="/path/to/chrome" bash packages/browser-extension/smoke.sh
```

测试启动本机回环中继，以独立的 Web、会话和设备连接复用生产 RPC 路由、会话加密、MCP 服务和浏览器驱动。身份是测试数据，无需登录，不访问真实账号。覆盖授权前拒绝、选页隔离、导航、表单、截图、两端接管、共享消息撤销和授权中途换页。真实跨物理设备和登录验证需使用配套版本。

## 代码来源

`upstream/` 基于 [Microsoft Playwright 1.66.0 的扩展后台](https://github.com/microsoft/playwright/tree/3c14ce782706e0a5c474a7034e5eafbd4fe0b7a4/packages/extension/src)。保留 [Apache 2.0](upstream/LICENSE) 和 [NOTICE](upstream/NOTICE)，修改过的文件在头部标明。修改覆盖选页复核、分组变动、手动取消调试和回环地址校验。界面、扩展身份及会话连接由 Very Happy 实现。清单里的 key 是确定扩展 ID 的公钥。
