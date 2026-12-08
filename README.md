<p align="center">
  <img src="website/public/foreman-line-cat-icon.png" width="104" alt="Model Foreman logo">
</p>

<h1 align="center">Model Foreman</h1>

<p align="center">
  <strong>和 AI 讨论需求，让不同的编码 Agent 协作完成开发。</strong><br>
  从确认执行指令，到检查代码、验证结果和交付，在同一个桌面工作区完成。
</p>

<p align="center">
  <a href="https://github.com/zhoujiacheng1031/Model-Foreman/releases/tag/v2.0.4">下载 v2.0.4</a> ·
  <a href="https://model-foreman.jiachengz135.chatgpt.site">产品官网</a> ·
  <a href="https://model-foreman.jiachengz135.chatgpt.site/guide">使用指南</a>
</p>

<p align="center">macOS Apple Silicon · Windows x64</p>

**Foreman 是一款本地优先的 AI 开发协作桌面应用。** 你在主对话中描述目标、补充资料和讨论方案，确认整理好的执行指令后，再把工作交给编码 Agent。Foreman 将项目、对话、任务、代码变更和交付记录放在同一个工作区，方便你跟进一次修改的完整过程。

主助手、规划、执行和审核可以使用不同的客户端与模型。你可以复用现有 CLI 的登录和原生配置，也可以配置兼容 API；Foreman 负责任务之间的上下文交接、执行状态和验证证据。对话与运行记录保存在本机，模型请求仍通过你选择的连接器发送。

![Foreman 主对话、任务结果与一体化输入区](docs/images/conversation-2.0.4.png)

*截图来自实际应用渲染器，使用演示项目和模拟任务数据，不代表真实模型调用的验收结果。*

## 从一段对话开始

1. **打开项目**：选择本地 Git 仓库、空目录，或从 GitHub 克隆项目。
2. **讨论与澄清**：在主对话中描述需求，附上文件或图片；只想讨论时，可切换到“仅讨论”。
3. **确认执行指令**：主助手整理目标、约束和验收要求，你可以编辑后确认，再创建任务。
4. **跟进执行**：按批准策略检查计划；在任务详情中查看改动、日志、独立验证和审核结论。
5. **检查并交付**：通过交付向导处理提交、合并及工作区清理；失败时保留现场，检查后接续任务。

输入区内可以切换项目、查看分支、选择协作分工；主助手的型号与推理强度在同一弹层中配置。对话支持重命名、置顶、归档和回收站恢复。

## 给每个阶段选择合适的模型

主助手负责当前对话的理解、澄清与委派；任务角色负责已经确认的工作。更换主助手模型，不会替换已启动任务的角色分工。

| 阶段 | Foreman 如何组织工作 |
| --- | --- |
| 规划 | 检查仓库，形成包含步骤、文件范围、依赖和验收标准的执行计划 |
| 执行 | 按计划修改代码，记录实际变更、执行命令与未完成事项 |
| 独立验证 | 由本地验证器运行配置的测试、检查或构建命令，保存退出码与日志 |
| 审核 | 由单独配置的审核角色检查需求、Git Diff 和验证证据，给出问题与修改要求 |
| 交付 | 将成果、验证记录与审核结论关联到任务，再按向导交付到源项目 |

任务可选择轻量、标准或严格流程；规划与审核的批准方式分别配置。需要返工时，执行角色根据审核意见继续修改，再次验证与审核。验证失败会阻止任务通过；跳过验证会明确显示，不会作为验证成功。

## 一个项目，多种协作方式

- **多 Agent 执行**：单个任务最多配置 4 个并行执行 Agent，默认串行。无依赖且文件范围不重叠的步骤可以并行；每个步骤使用独立分支与 worktree，合格产出再按顺序汇总。
- **任务接续**：保留状态、日志、检查点与用量。暂停或失败后先核对工作区，再复用有效产出，重新验证与审核；也可以重新创建任务。
- **长期目标**：把持续性工作拆成有依赖的子任务，以成功标准推进，支持时间、Token、费用和循环次数预算。用量以执行器实际报告为准。
- **项目记忆**：默认使用本地 SQLite + FTS5，保存带来源的项目事实、决策与经验；按审批状态、角色和上下文预算检索。可选外部记忆服务的接入范围见[记忆治理说明](docs/architecture/parallel-agents-memory.md)。

“变更”页集中展示 Git 提交图、本地与远程分支记录、标签，以及每次提交的作者、提交者、时间、文件清单和差异。可按分支筛选历史，区分已暂存、未暂存和未跟踪的本地改动；任务独立工作区与源项目分别查看。Foreman 的定位是开发协作与交付管理，文件修改由编码 Agent 完成，界面不提供通用文件编辑器。刷新提交图只读取本地 Git 信息，远程分支显示本地已有的记录。

共享的上下文由 Foreman 以执行计划、报告和经筛选的记忆组织；各 CLI 的私有会话历史不做双向同步。

## 连接你已有的编码工具

连接器中心集中显示本机检测、登录状态、模型目录、版本和维护入口。

| 接入方式 | 当前支持 |
| --- | --- |
| 编码客户端 | Codex CLI、Claude Code、ZCode |
| 其他 CLI 适配 | OpenCode、Gemini CLI、Antigravity、Cursor Agent |
| 自定义 API | OpenAI Responses / Anthropic Messages 兼容接口，分别通过 Codex CLI / Claude Code 运行 |
| 历史导入 | Codex、Claude Code、Pi 的本地对话历史 |

安装检测、账号登录和实际模型调用是不同的状态；具体可用能力以本机检测与调用预检为准。ZCode 及其他沿用原生配置的连接器使用客户端当前模型与设置。导入历史与可执行连接器分别管理。

## 安装与快速开始

[v2.0.4 Release](https://github.com/zhoujiacheng1031/Model-Foreman/releases/tag/v2.0.4) 提供安装包、SHA-256 校验文件和构建核验记录。

| 平台 | 安装包 |
| --- | --- |
| macOS Apple Silicon | [下载 DMG](https://github.com/zhoujiacheng1031/Model-Foreman/releases/download/v2.0.4/Model-Foreman-2.0.4-arm64.dmg) |
| Windows x64 | [下载 EXE](https://github.com/zhoujiacheng1031/Model-Foreman/releases/download/v2.0.4/Model-Foreman-Setup-2.0.4-x64.exe) |

macOS 包使用临时签名、未做 Apple 公证；首次打开可能需要在“系统设置 → 隐私与安全性”中选择“仍要打开”。Windows 安装程序未配置商业代码签名，SmartScreen 可能显示提示。

安装后按首次引导连接所用客户端，打开项目，在主对话中选择主助手模型，并通过输入区的“分工”配置后续任务角色。页头“操作引导”可随时回看。

## v2.1.0 Git 变更视图

- “文件”和“变更”合并为一个“变更”入口，移除通用文件树与文件预览页。
- Git 提交图展示真实分叉与合并关系、分支和标签；可查看作者、提交者、时间、改动文件与逐文件差异。
- 本地改动区分已暂存、未暂存、未跟踪和冲突，源项目与任务独立工作区分别查看。
- 支持分支筛选、提交查找、历史加载和键盘浏览；窄窗口在提交列表与详情间切换。
- 保留任务审批与交付流程，并包含 2.0.5–2.0.6 的功能和界面修复。

完整记录见 [CHANGELOG](CHANGELOG.md)，本次安装包与验收范围见 [2.1.0 安装包说明](docs/releases/2.1.0.md)。Git 图与差异的源码验收见 [提交图验收](docs/testing/repository-graph.md)；双端安装包的源码提交、测试和运行结果以随包验证记录为准。

## 本地开发与打包

需要 Node.js 22+、Git，以及所用的本地执行器。

```bash
npm ci
npm run dev
```

验证源码：

```bash
npm run typecheck
npm test -- --maxWorkers=2
npm run build
```

生成安装包：

```bash
# macOS Apple Silicon：临时签名、未公证
npm run dist:mac:adhoc

# Windows x64
npm run dist:win
```

## 数据与执行边界

- CLI 账号与凭据由对应客户端管理。自定义 API Key 保存在本机，通过执行器环境变量注入。
- Git 分支和 worktree 用于协作隔离，不是操作系统安全沙箱；执行器仍可能访问本机凭据与共享服务。
- 验证结论取决于实际运行的命令。Commit、Push 与交付操作遵循产品中的预览和确认流程，不自动 force push。

## 进一步了解

- [产品使用指南](https://model-foreman.jiachengz135.chatgpt.site/guide)
- [并行执行与记忆治理](docs/architecture/parallel-agents-memory.md)
- [任务失败与恢复](docs/architecture/failure-recovery.md)
- [ZCode 接入说明](docs/architecture/zcode.md)
- [macOS 签名、公证与分发](docs/macos-signing-notarization.md)
- [提交问题与建议](https://github.com/zhoujiacheng1031/Model-Foreman/issues)
