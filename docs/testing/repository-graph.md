# Git 提交图与变更页验收

当前范围：合并“文件”和“变更”入口。本次纳入 2.1.0 安装包；源码验收和平台安装包验收分别记录。

## 产品行为

- 应用导航为主对话、任务、变更、目标、记忆；没有独立文件树、通用文件预览页和文件文档页签。
- 提交图遵循 Git 的拓扑顺序，以父提交关系连接。分支/标签显示其所指向的提交，未加载的父提交用虚线表示。
- 详情区显示作者、提交者、两种时间、完整哈希、父提交、提交说明和改动文件。合并提交的文件与差异明确相对于第一父提交。
- 本地改动按已暂存、未暂存、未跟踪、冲突分组；同一文件的暂存差异与工作区差异分别查看。
- 源项目和任务 worktree 使用同一个范围选择器。已关闭或移除的任务工作区不会静默退回源项目。
- 分支筛选保持 Git 拓扑；查找仅定位已加载的提交，不隐藏中间节点。首次加载 100 条，每次增加 100 条，上限 1000 条，可按分支缩小范围。
- 刷新只读取本地 Git 数据；远程分支是本地已有记录，不执行 fetch、checkout、stage 或提交。
- 宽窗口同时显示提交图和详情；窄窗口切换列表/详情，返回后恢复焦点。上下方向键、Home/End 浏览提交，Enter 打开详情。

## 自动化与真实仓库

`tests/repository-history.test.ts` 使用临时真实 Git 仓库覆盖根提交、分叉、合并、分支筛选、标签、作者/提交者、重命名、删除、二进制、中文路径、暂存/未暂存并存、未跟踪、冲突、未首次提交、非 Git 目录、路径与工作区边界。检查读取前后索引字节与 Git 状态保持一致。符号链接用例在 Windows 跳过。

`tests/git-graph.test.ts` 验证线性、分叉合并、多父合并、不同根及未加载父提交的真实连线关系。`tests/diff-view.test.ts` 另覆盖 Git 的 C 风格 UTF-8 八进制转义与仅有元数据的带引号路径。

```sh
npm run typecheck
npm test
npm run build
```

## 浏览器渲染验收

使用 ego-browser 加载实际 React 渲染器和 `tests/browser/repository-graph-fixture.js` 的模拟 IPC 数据，不启动模型或修改真实项目：

- `verifyRepositoryGraph`：1600×1000 浅/深色、900×650 浅色、840×620 深色，覆盖 36 个记录状态；检查分支筛选、父提交跳转、逐文件差异、查找、分类、刷新、范围、空仓库、非 Git 与读取失败。
- `verifyConversationNavigation`：1480×940、840×620 各 10 个状态，检查五个导航入口、草稿、任务文档和跨项目范围。
- 另核对方向键/Enter 导航与窄窗口返回后的焦点恢复。

可在本地 Vite 启动后，通过 ego-browser 的 Node.js API 导入 `tests/browser/repository-graph.mjs` 和 `tests/browser/conversation-navigation.mjs` 执行；默认地址为 `http://127.0.0.1:5191`，可传 `baseURL`。

## 原生桌面链路

`tests/electron/verify-repository-graph.mjs` 经实际 preload、IPC、主进程 Git 服务读取临时仓库。使用独立配置目录，创建真实分叉与合并，检查 4 条提交、第一父提交的文件清单、三类本地改动、未授权任务拒绝、通用文件 API 移除和界面呈现。读取前后 HEAD、索引和状态保持一致。

构建后，以一个全新的临时目录执行：

```sh
node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  tests/electron/onboarding-smoke.mjs \
  --entry="$PWD/out/main/index.js" \
  --smoke-root=/private/tmp/foreman-onboarding-smoke-git-graph \
  --expected=pending --repository-graph
```

2026-12-08 类型检查与构建通过，全量测试 663 通过、11 按条件跳过；macOS arm64 原生 Git 链路通过。平台安装包与 Windows 原生安装验收结果见 [2.1.0 说明](../releases/2.1.0.md) 和随包验证记录。相关截图、JSON 和原生链路记录位于本地 `output/git-graph-20261208/`。浏览器模拟数据与原生真实 Git 结果分开记录，不等同于安装包验收。
