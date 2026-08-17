# DeepSeek Harness GUI 安装器任务计划

## 目标

将当前“Electron + 内置固定版 dsh”安装包改造成 Windows x64 安装器：内置官方 Node.js、npm 和 npx，通过 npm 官方源安装和更新 `@deepseek-ai/dsh`，同时支持 GUI 自身更新。

第一版采用当前用户安装，默认不请求管理员权限；不安装系统 Node.js、不修改系统 `PATH`，也不依赖目标机器预装 Node.js、npm 或 Git。

## 安装目录与内部隔离

安装器只让用户选择一个根目录，例如：

```text
D:\DeepSeek Harness\
```

安装器在根目录内自动划分程序与可变数据：

```text
D:\DeepSeek Harness\
├── App\
│   ├── DeepSeek Harness.exe
│   └── resources\runtime\node\
└── Data\
    ├── dsh\versions\
    ├── npm-cache\
    ├── logs\
    ├── backups\
    └── launcher-state.json
```

约束：

- NSIS、GUI 自动更新器只管理 `App`，不得覆盖或清理 `Data`。
- dsh 安装器和更新器只写入 `Data`，不得修改 `App`。
- 覆盖安装、GUI 自动更新和普通卸载都必须保留 `Data`。
- 卸载时如需删除 `Data`，必须使用独立且默认不选中的明确选项。
- 用户重新安装到相同根目录时，自动识别并复用已有 dsh 版本和缓存。
- 默认配置、API Key、会话和工作区继续保存在 `%USERPROFILE%\.dsh`，任何安装、更新、回滚和卸载流程都不得删除它。
- 第一版不支持安装后直接移动整个根目录；需要改位置时通过后续迁移功能或重新安装完成。
- 只有用户主动选择 `Program Files` 等受保护目录时才可能需要提权；普通可写目录不需要管理员权限。

## Node.js 与构建

- 内置官方 Node.js 24 LTS Windows x64 完整 ZIP 运行时，包括 `node.exe`、npm、npx和许可证。
- 构建时固定 Node 版本并按 Node.js 官方 `SHASUMS256.txt` 校验 SHA-256，禁止直接复制开发机 Node。
- 用新的 Node staging 脚本替换当前完整 dsh staging 逻辑。
- 预计 NSIS 安装包体积约为 120～140 MB；dsh 及依赖在首次启动时联网下载，不计入安装包。

## dsh 首次安装与启动

1. GUI 启动后先显示本地环境检测页面，不显示空白窗口，也不得自动下载 dsh。
2. 页面列出内置 Node.js、内置 npm 和 dsh 的检测结果；每项保留操作位置，缺少 dsh 时允许单项安装，顶部提供“一键安装”。
3. 环境全部通过时直接启动；仅当用户点击安装按钮后，才使用内置 npm 查询 `@deepseek-ai/dsh` 的 `dist-tags.latest`。
4. 将解析出的精确版本安装到 `Data\dsh\versions\<version>.staging`，并显示查询、下载安装、验证和完成等阶段进度及实时日志。
5. npm 使用 `--omit=dev --no-audit --no-fund`，缓存固定到 `Data\npm-cache`。
6. 验证安装包版本、`lib/bin.js` 和生产依赖后，原子重命名为正式版本目录。
7. 原子更新 `launcher-state.json`，再使用内置 Node 启动 dsh Web UI。
8. 默认尝试端口 3080；被占用时选择 3081～3099 的空闲端口，不得复用身份未知的现有服务。
9. 同时验证子进程存活、HTTP 页面响应和 BrowserWindow 实际加载完成，才标记启动成功。

首次安装断网、超时或失败时，初始化页面必须提供“重试、取消、打开日志”，并保留 npm 输出；不得生成已安装或启动成功状态。npm 不提供全部传递依赖的预计算总字节数，因此不得只按 dsh 主包大小伪造精确进度。安装进度应根据官方 registry 实际解析出的依赖数、已完成 tarball 数和 npm 缓存索引记录的压缩包字节数动态推进，并保持百分比单调递增。

## dsh 更新与回滚

- 首次安装直接安装 npm `latest`。
- 正常启动成功后后台检查 npm latest，每 24 小时最多自动检查一次；菜单允许强制检查。
- 发现新版本后显示当前版本和目标版本，用户确认后才下载。
- 新版本安装在独立 staging 目录，当前 dsh 在下载期间继续运行。
- 安装验证通过后写入 `pendingVersion`，提示立即重启或稍后重启。
- 新版本首次启动失败时自动恢复上一版本，并保留错误日志。
- 始终保留当前版和上一版，确认新版本稳定启动后再清理更早版本。
- 提供“检查 dsh 更新、回退上一版本、重启 dsh、打开日志”菜单。

`launcher-state.json` 至少包含：

```json
{
  "activeVersion": "0.1.0-rc.6",
  "previousVersion": null,
  "pendingVersion": null,
  "lastUpdateCheck": "ISO-8601"
}
```

## GUI 与安全边界

- 初始化页面通过受限 IPC 接收安装阶段、版本和日志摘要。
- 子进程使用参数数组直接启动，不通过 shell 拼接命令。
- 日志文件流必须在子进程创建后连接，纳入当前 `stdio fd:null` 修复。
- 关闭 GUI 时只终止本启动器创建的 dsh 进程树。
- 保持 `contextIsolation: true`、`nodeIntegration: false` 和渲染进程沙盒。
- 限制窗口导航、外部链接和权限请求，禁止 Web UI 任意调用本地启动器能力。
- 状态文件使用临时文件加原子替换写入，损坏时从实际版本目录恢复，不删除用户数据。

## 开发阶段必须额外注意

- 首次启动依赖网络；实现必须继承 npm 的代理、证书和 registry 配置，不能把失败误报为已安装。断网、代理错误、磁盘不足和权限不足都要保留原始日志，并允许重试。
- 取消初始化时必须终止内置 npm 及其子进程树，不能只关闭 Electron 窗口后留下后台安装进程。
- `Data\dsh\versions` 中只保留当前版本和上一版本用于回滚；状态更新前保留少量 `backups\launcher-state-*.json`，防止状态文件损坏后无法恢复。
- dsh 可执行文件和 npm 缓存与系统 Node/dsh 分离，但当前方案默认仍使用 `%USERPROFILE%\.dsh` 保存配置和会话；若后续要求多实例完全隔离，应将 `DSH_HOME` 改为每个安装根目录的独立路径并提供迁移提示。
- 安装根目录可能包含空格、非系统盘或受保护目录。普通可写目录不应提权；写入失败要明确提示路径权限，而不是静默切换到系统目录。覆盖安装和 GUI 更新必须先确认旧 dsh 进程已退出或由启动器接管。
- 未签名构建只用于本机/Sandbox 测试。正式自动更新必须配置 Windows 代码签名，并确认 Release 仓库、`publish` 配置、`latest.yml`、blockmap 和安装器来自同一版本。
- 现有系统 dsh 不会被卸载、覆盖、加入 PATH 或复用其 Node；但如果两者共享 `%USERPROFILE%\.dsh`，配置和会话可能相互可见，文档和界面必须明确这一点。
- Sandbox 验收使用生成的 `.wsb` 配置：源码映射只读、结果目录单独可写；配置不得把宿主机凭据或整个用户目录映射进 Sandbox。LogonCommand 先经过 ASCII 包装器记录启动和退出状态，即使 PowerShell 未启动也必须写出失败结果。
- 旧版 `0.1.x` 是直接把 Electron 文件放在根目录的自包含安装包，`0.2.x` 才使用 `App`/`Data`；首次升级必须验证旧快捷方式、卸载器、残留文件和已有 dsh 数据，不能用删除整个根目录的方式迁移。
- GUI dsh 与系统 dsh 默认共用 `%USERPROFILE%\.dsh`；不接管外部 dsh 进程，也不应静默杀掉它。检测到外部实例、端口冲突或共享配置时要给出明确提示；完全隔离测试必须设置独立 `DSH_HOME`。
- npm 安装必须固定为解析出的精确版本，并验证包名、版本和入口文件；不得记录完整环境变量、认证 URL 或命令行凭据。日志脱敏只作为保护层，不能替代不记录凭据的设计。
- npm 及其依赖安装脚本必须使用内置 Node：只在 npm 子进程的 `PATH` 前置 `App\resources\runtime\node`，不能修改用户级或系统级 `PATH`；否则 `koffi`、`node-pty` 等生命周期脚本执行裸 `node` 时会在无系统 Node 的机器上失败。
- npm 缓存、日志和回滚版本都属于 `Data`；清理必须有大小/保留规则和用户可见提示，默认不得删除配置、会话、工作区或用户主动保留的数据。
- 内置 Node 的版本更新属于 GUI 发布流程，必须重新下载官方 ZIP、校验官方 SHA-256 并重新打包；dsh 更新不能替代 Node 安全更新。
- GUI 自动更新必须用旧版安装器和新版安装器做真实覆盖升级回归，验证安装根目录、`App`、`Data`、快捷方式、卸载器和运行中的 dsh 任务；仅检查 `latest.yml` 或弹窗不算成功。
- 正式构建不得设置 `DSH_ALLOW_UNSIGNED_UPDATES=1`；无签名包只能用于本机/Sandbox，发布前还要验证签名、版本、`latest.yml`、blockmap 和 SHA-256 文件一致。

## GUI 自动更新与发布

- 接入 `electron-updater`，GUI 版本从 `0.2.0` 升到 `0.3.0`，新增首次启动环境检测和用户确认安装。
- 发布目标为公开仓库 `HEYD66/deepseek-harness-desktop` 的 GitHub Releases。
- GUI 启动成功后检查更新；发现新版先提示，用户确认后下载。
- 下载完成后提示重启安装，不强制中断当前 dsh 任务。
- GitHub Actions 在 `desktop-v*` 标签上构建并发布安装器、`latest.yml`、blockmap 和 SHA-256 文件。
- 第一阶段允许无代码签名测试并如实说明 SmartScreen 提示；正式公开发布前接入 Windows 代码签名。
- GUI 更新只替换根目录下的 `App`，不得写入或删除同级 `Data`。

## 验证与验收

### 主机验证

- Node ZIP 来源与 SHA-256 校验正确，内置 node/npm/npx 均可执行。
- 干净目录首次安装 npm latest 后，dsh Web UI 可以真实加载。
- 重启 GUI 后复用已安装版本，不重复下载。
- dsh 更新失败继续使用旧版，新版启动失败自动回滚。
- 3080 被占用时正确切换端口。
- GUI 退出后没有遗留的自有 dsh 进程。

### Windows Sandbox 验证

- 无预装 Node/npm/Git，安装器可完成当前用户安装。
- 安装位置可选，`App` 与 `Data` 按选择的根目录正确隔离。
- 首次离线显示重试页，恢复网络后可以继续安装。
- Web UI、模型设置、工作区选择和实际任务链路可用。
- 覆盖安装和 GUI 自动更新后，`Data` 与 `%USERPROFILE%\.dsh` 保持不变。
- 普通卸载删除 `App`、保留 `Data` 和 `%USERPROFILE%\.dsh`。

### 自动更新验证

- 发布测试 GitHub Release，旧版 GUI 能发现版本、确认下载并重启覆盖。
- 更新后的 GUI 版本、文件、运行进程和 dsh 数据均实际核验，不以提示框作为成功依据。

## 实施顺序

1. 单独提交当前 `stdio fd:null` 修复，保留现有自包含版本基线。
2. 实现安装根目录下的 `App`/`Data` 隔离和卸载保护。
3. 替换 Node staging，内置完整官方 Node/npm/npx。
4. 实现 dsh 首装、版本状态、更新、失败恢复和回滚。
5. 增加初始化页面、菜单和安全 IPC。
6. 接入 GUI 自动更新和 GitHub Release 工作流。
7. 构建 `DeepSeek-Harness-Setup-0.3.0.exe`，完成主机与 Sandbox 全流程验证。
8. 分阶段提交实现、测试和文档，记录每个可回滚 Git 哈希。

## 最终产物

```text
D:\AProgram\deepseek\deepseek-harness\apps\desktop\release\DeepSeek-Harness-Setup-0.3.0.exe
```

现有自包含安装包继续保留为回退产物；所有回滚均不得删除 `Data` 或 `%USERPROFILE%\.dsh`。
