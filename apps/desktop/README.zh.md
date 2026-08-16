# DeepSeek Harness Windows 桌面启动器

这个包使用 Electron + NSIS 生成免装 Node.js、pnpm 和 Git 的 Windows 安装包。

## 本地开发

```powershell
pnpm --filter @deepseek-ai/dsh-desktop run start
```

开发模式使用仓库已经构建好的 `apps/cli/lib`，需要当前机器已有 Node.js。

## 构建自包含安装包

先在仓库根目录构建 Harness，再执行：

```powershell
pnpm run build
pnpm --filter @deepseek-ai/dsh-desktop run dist
```

安装包输出到 `apps/desktop/release/DeepSeek-Harness-Setup-0.1.0.exe`。

安装包会把生产依赖、构建后的 dsh 包和当前 Node.js runtime 放入安装资源；目标机器不需要预装 Node.js、pnpm 或 Git。用户配置、凭据、会话和工作区仍保存在用户自己的 `%USERPROFILE%\\.dsh` 中。
