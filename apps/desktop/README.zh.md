# DeepSeek Harness Windows 桌面安装器

这个包使用 Electron + NSIS 生成 Windows x64 安装包。安装包内置官方 Node.js、npm 和 npx；dsh 不打进安装包，而是在首次启动时由内置 npm 从官方 npm 源安装到用户选择目录下的 `Data`。

## 本地开发

```powershell
pnpm --filter @deepseek-ai/dsh-desktop run start
```

开发模式使用系统 Node.js；可通过 `DSH_NODE_EXE` 和 `DSH_NPM_CLI` 指向指定运行时，并通过 `DSH_DESKTOP_DATA`、`DSH_HOME` 使用隔离测试目录。

## 构建自包含安装包

先在仓库根目录构建 Harness，再执行：

```powershell
pnpm --filter @deepseek-ai/dsh-desktop run dist
```

构建脚本会先从 Node.js 官方下载固定版本的 Windows x64 ZIP，按官方 `SHASUMS256.txt` 校验后放入 `runtime/node`，再生成安装包。安装包输出到 `apps/desktop/release/DeepSeek-Harness-Setup-0.3.0.exe`。

安装时只选择一个根目录，安装器内部划分为：

```text
<root>\\App\\       # GUI、内置 Node、electron-updater
<root>\\Data\\      # dsh 版本、npm 缓存、日志、状态和状态备份
```

目标机器不需要预装 Node.js、npm、pnpm 或 Git。首次启动只检测并列出内置 Node.js、内置 npm 和 dsh，不会自动下载；用户可单独安装 dsh 或使用“一键安装”。安装过程显示阶段进度、已处理/已发现的官方包数量、从 npm 缓存索引核对的实际压缩包数据量及实时 npm 日志，全部环境通过后自动启动 Web UI。断网失败时可重试、退出或打开日志。GUI 更新只替换 `App`，普通卸载也保留 `Data`，因此 dsh 可以独立更新而不需要重新安装 GUI。

默认 dsh 配置、凭据、会话和工作区仍保存在用户自己的 `%USERPROFILE%\\.dsh` 中；安装器不会删除它。需要完全隔离测试时，显式设置 `DSH_HOME` 到测试目录。

旧版 `0.1.x` 使用根目录直装布局，新版 `0.2.x` 使用 `App`/`Data` 隔离布局。正式发布前必须用旧版安装器覆盖升级回归；如果要与系统 dsh 同时运行，请注意两者默认共享 `%USERPROFILE%\\.dsh`，完全隔离时应为本实例设置独立的 `DSH_HOME`。

当前测试版未配置 Windows 代码签名；正式发布前需要配置签名证书，否则 Windows SmartScreen 可能提示未知发布者。GUI 自动更新的 GitHub Release 仓库需要与 `package.json` 中的 `publish` 配置一致。

发布工作流使用 `desktop-v<package.json version>` 标签。向目标 Release 仓库发布前，需要在源仓库配置具备目标仓库写权限的 `DESKTOP_RELEASE_TOKEN`；未配置该凭据时只保留构建产物，不会执行远程发布。

## Windows Sandbox 验收

在宿主机执行：

```powershell
pnpm --filter @deepseek-ai/dsh-desktop run sandbox:config
Start-Process "apps/desktop/.cache/DeepSeek-Harness-Sandbox.wsb"
```

配置会将安装包和验收脚本分别以只读方式映射到 Sandbox，并将验收结果写回 `apps/desktop/.cache/sandbox-output/sandbox-result.json`。Sandbox 功能启用和启动可能需要管理员权限；脚本会自动验证无预装 Node/npm、安装位置含空格、内置 Node、首次 dsh Web UI、状态文件以及卸载后保留 `Data`。
