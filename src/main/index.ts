import { workspaceFileRoot } from './workspace/files'
import { RepositoryHistory } from './repository-history'
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, safeStorage } from 'electron'
import { desktopWindowOptions } from './window-options'
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AppSettings, DeliveryGuideAction, ExecutorKind, GitOperationKind, GoalCommand, GoalInput, ModelDefinition, RunCommand, TaskInput } from '../shared/contracts'
import { ExecutorRegistry, defaultExecutors } from './executors/registry'
import { Orchestrator } from './orchestrator'
import { ForemanDatabase } from './storage/database'
import { GitWorktreeManager } from './workspace/git-worktree'
import { DeliveryService } from './delivery'
import { appSettingsSchema, customModelDefinitionSchema, goalInputSchema, memoryCurationSchema, taskInputSchema, validated } from './validation'
import { ForemanMemoryModule } from './memory/memory-module'
import { DurableScheduler, GoalRuntime } from './goals'
import { AgentEnvironmentService } from './agent-environment'
import { RepositoryService } from './repository'
import { configureCliEnvironment } from './executors/cli-environment'
import { RunLifecycleService } from './run-lifecycle'
import { GitHubFollowupRuntime } from './github-followup'
import { pullRequestInputSchema } from './validation'
import { isGitHubNavigationUrl } from '../shared/github-feedback'
import { ModelRuntimeGate } from './model-runtime'
import { discoverClaudeModelIds } from './executors/claude-model-discovery'
import { TencentDbSetupService } from './memory/tencentdb-setup'
import { CustomApiExecutor } from './executors/custom-api'
import { ConnectorLoginService } from './connector-login'
import { ConnectorMaintenanceService } from './connector-maintenance'
import { connectorDesktopHelpUrl } from '../shared/connector-login'
import { ConversationRuntime } from './conversations/runtime'
import { ConversationSources } from './conversations/sources'
import { ConversationActivitiesService } from './conversations/activities'
import { branchSwitchSchema, roleSchema } from './validation'
import { branchSwitchWorkBlocker } from '../shared/repository-branches'
import { ConnectorDiscovery } from './connector-discovery'
import { ConnectorHistoryImport } from './conversations/history-import'
import { hasTerminatingProcesses, whenProcessTreesStopped } from './executors/process-tree'
import { resolveVerificationCommands } from './verification/command-plan'

let mainWindow: BrowserWindow | null = null
let database: ForemanDatabase
let registry: ExecutorRegistry
let orchestrator: Orchestrator
let delivery: DeliveryService
let memory: ForemanMemoryModule
let goalRuntime: GoalRuntime
let githubFollowup: GitHubFollowupRuntime
let scheduler: DurableScheduler
let agentEnvironment: AgentEnvironmentService
let repositories: RepositoryService
let runLifecycle: RunLifecycleService
let modelRuntime: ModelRuntimeGate
let tencentDbSetup: TencentDbSetupService
let conversations: ConversationRuntime
let conversationSources: ConversationSources
let conversationActivities:ConversationActivitiesService
let connectorMaintenance:ConnectorMaintenanceService | undefined
let decidingUpdateQuit = false
let waitingForProcesses = false

function createWindow(): void {
  mainWindow = new BrowserWindow({
    ...desktopWindowOptions(process.platform),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  })
  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('close', event => { if (process.platform !== 'darwin' && connectorMaintenance?.hasPendingUpdates()) { event.preventDefault(); app.quit() } })
  if (process.env.ELECTRON_RENDERER_URL) mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
}

function registerIpc(): void {
  const historyImport=new ConnectorHistoryImport(database)
  ipcMain.handle('connectors:history-scan',(_event,providers)=>historyImport.scan(providers))
  ipcMain.handle('connectors:history-files',async()=>{
    const result=await dialog.showOpenDialog({title:'选择客户端历史文件',properties:['openFile','multiSelections'],filters:[{name:'客户端会话记录',extensions:['jsonl']}]})
    return result.canceled?null:historyImport.files(result.filePaths)
  })
  ipcMain.handle('connectors:history-preview',(_event,token,id)=>{if(typeof token!=='string'||typeof id!=='string')throw new Error('导入预览无效。');return historyImport.preview(token,id)})
  ipcMain.handle('connectors:history-import',(_event,input)=>historyImport.commit(input))
  ipcMain.handle('conversations:list', (_event, workspace: string, scope?: import('../shared/conversations').ConversationListScope) => conversations.list(workspace,scope))
  ipcMain.handle('conversations:manage', (_event,id:string,command:import('../shared/conversations').ConversationManagementCommand) => conversations.manage(id,command))
  ipcMain.handle('conversations:choose-sources', async (_event,id:string) => {
    conversations.get(id)
    const result=await dialog.showOpenDialog(mainWindow!,{properties:['openFile','multiSelections'],title:'添加对话来源',buttonLabel:'添加来源'})
    if(!result.canceled)await conversationSources.add(id,result.filePaths)
    return conversations.get(id)
  })
  ipcMain.handle('conversations:remove-source',(_event,id:string,sourceId:string)=>{conversationSources.remove(id,sourceId);return conversations.get(id)})
  ipcMain.handle('conversations:preview-source',(_event,id:string,sourceId:string)=>conversationSources.preview(id,sourceId))
  ipcMain.handle('conversations:create', (_event, workspace: string) => conversations.create(workspace))
  ipcMain.handle('conversations:get', (_event, id: string) => conversations.get(id))
  ipcMain.handle('conversations:model', (_event, id: string, model: import('../shared/contracts').RoleConfig) => conversations.setModel(id, validated(roleSchema, model)))
  ipcMain.handle('conversations:policy', (_event, id: string, policy: import('../shared/conversations').ConversationPolicy, expectedVersion: number) => conversations.setPolicy(id, policy, expectedVersion))
  ipcMain.handle('conversations:send', (_event, input: import('../shared/conversations').ConversationMessageInput) => conversations.send(input))
  ipcMain.handle('conversations:stop', (_event, id: string) => conversations.stopReply(id))
  ipcMain.handle('conversations:command', (_event, input: import('../shared/conversations').ConversationRunAction) => conversations.command(input))
  ipcMain.handle('conversations:instructions',(_event,id:string,command:import('../shared/conversations').ConversationInstructionCommand)=>conversations.commandInstructions(id,command))
  ipcMain.handle('conversations:activities',(_event,id:string)=>conversationActivities.get(id))
  ipcMain.handle('conversations:activity-command',(_event,id:string,command:import('../shared/conversations').ConversationActivityCommand)=>conversationActivities.command(id,command))
  ipcMain.handle('conversations:delivery-preview',(_event,id:string,runId:string)=>conversationActivities.previewDelivery(id,runId))
  ipcMain.handle('conversations:delivery-step',(_event,id:string,previewId:string,action:DeliveryGuideAction,confirmation:string)=>conversationActivities.executeDelivery(id,previewId,action,confirmation))
  ipcMain.handle('conversations:continue-run',(_event,runId:string)=>conversations.get(conversationActivities.continueRun(runId)))
  const connectorLogin=new ConnectorLoginService(join(app.getPath('userData'),'connector-logins'),{
    probe:kind=>registry.get(kind).probe(), desktop:kind=>agentEnvironment.desktop(kind), openDesktop:path=>shell.openPath(path)
  })
  ipcMain.handle('connectors:login',(_event,kind:ExecutorKind,workspace:string)=>{modelRuntime.invalidate(kind);return registry.withConfiguration(kind,()=>connectorLogin.start(kind,workspace))})
  ipcMain.handle('connectors:copy-login-command',(_event,kind:ExecutorKind)=>{const command=connectorLogin.command(kind);clipboard.writeText(command);return command})
  ipcMain.handle('connectors:login-help',(_event,kind:ExecutorKind)=>shell.openExternal(connectorLogin.helpUrl(kind)))
  ipcMain.handle('connectors:install-help',(_event,kind:ExecutorKind)=>shell.openExternal(connectorLogin.installHelpUrl(kind)))
  const maintenance = connectorMaintenance = new ConnectorMaintenanceService(join(app.getPath('userData'),'connector-updates'), {
    probe:kind=>registry.get(kind).probe(), busy:()=>conversations.isResponding() || modelRuntime.isChecking() || database.listRuns().some(run=>orchestrator.isExecuting(run.id))
  })
  ipcMain.handle('connectors:maintenance',(_event,kind:ExecutorKind,checkLatest?:boolean)=>registry.withConfiguration(kind,()=>maintenance.inspect(kind,checkLatest === true)))
  ipcMain.handle('connectors:update',async(_event,kind:ExecutorKind,workspace:string)=>{const result=await registry.withConfiguration(kind,()=>maintenance.update(kind,workspace));modelRuntime.invalidate(kind);return result})
  ipcMain.handle('connectors:update-terminal',async(_event,kind:ExecutorKind,workspace:string)=>{const result=await registry.withConfiguration(kind,()=>maintenance.openTerminal(kind,workspace));modelRuntime.invalidate(kind);return result})
  registry.setMaintenanceBlocker(kind=>maintenance.isUpdating(kind))
  ipcMain.handle('connectors:copy-update-command',async(_event,kind:ExecutorKind)=>{const command=await registry.withConfiguration(kind,()=>maintenance.copyCommand(kind));clipboard.writeText(command);return command})
  ipcMain.handle('connectors:update-help',(_event,kind:ExecutorKind)=>shell.openExternal(maintenance.helpUrl(kind)))
  ipcMain.handle('connectors:desktop-help',(_event,kind:ExecutorKind)=>shell.openExternal(connectorDesktopHelpUrl(kind)))
  ipcMain.handle('settings:get', () => database.getSettings())
  ipcMain.handle('settings:save', (_event, settings: AppSettings) => {
    const previous=database.getSettings(),saved=database.saveSettings(validated(appSettingsSchema, settings))
    if(JSON.stringify(previous.models.custom)!==JSON.stringify(saved.models.custom))modelRuntime.invalidate('custom')
    return saved
  })
  ipcMain.handle('executors:probe', async () => Promise.all(registry.all().map(async (executor) => ({ kind: executor.kind, ...await executor.probe() }))))
  const connectorDiscovery = new ConnectorDiscovery(registry)
  ipcMain.handle('connectors:discover', async (_event,kind:ExecutorKind,workspace:string) => {
    if(kind==='custom'||!['codex','claude','antigravity','cursor','gemini','opencode','zcode'].includes(kind))throw new Error('连接器类型无效')
    if(typeof workspace!=='string'||!workspace.trim()||resolve(workspace)!==workspace||!(await stat(workspace)).isDirectory())throw new Error('请选择有效项目')
    if(maintenance.isUpdating(kind))throw new Error('客户端正在更新，完成后再重新连接。')
    modelRuntime.invalidate(kind)
    return connectorDiscovery.discover(kind,workspace)
  })
  ipcMain.handle('models:probe', (_event, kind: ExecutorKind, model: string, effort: import('../shared/contracts').Effort, workspace: string, fresh?: boolean) => {
    if (fresh) modelRuntime.invalidate(kind)
    return modelRuntime.check({ executor: kind, model, effort }, workspace)
  })
  ipcMain.handle('models:probe-custom', (_event, value: ModelDefinition, workspace: string) => {
    const model = validated(customModelDefinitionSchema, value)
    const executor = new CustomApiExecutor((id) => id === model.id ? model : undefined)
    return new ModelRuntimeGate(new ExecutorRegistry([executor]), 0).check({ executor: 'custom', model: model.id, effort: 'medium' }, workspace)
  })
  ipcMain.handle('models:scan-capabilities', async (_event, targets: import('../shared/contracts').ModelCapabilityTarget[], workspace: string) => {
    const discovered = targets.some((target) => target.executor === 'claude') ? await discoverClaudeModelIds(undefined, workspace) : []
    return modelRuntime.scan([...targets, ...discovered.map((model) => ({ executor: 'claude' as const, model }))], workspace)
  })
  ipcMain.handle('agent-environment:inspect', (_event, workspace: string) => agentEnvironment.inspect(workspace))
  ipcMain.handle('repository:inspect', (_event, workspace: string) => repositories.inspect(workspace))
  const fileRoot = (input: import('../shared/workspace-files').WorkspaceFileRequest) => workspaceFileRoot(input, database.getSettings().workspace, id => database.getRun(id)?.run, id => delivery.inspect(id))
  const repositoryHistory = new RepositoryHistory(fileRoot)
  ipcMain.handle('repository:history', (_event, input) => repositoryHistory.history(input))
  ipcMain.handle('repository:commit', (_event, input) => repositoryHistory.commit(input))
  ipcMain.handle('repository:commit-patch', (_event, input) => repositoryHistory.commitPatch(input))
  ipcMain.handle('repository:local', (_event, input) => repositoryHistory.local(input))
  ipcMain.handle('repository:local-patch', (_event, input) => repositoryHistory.localPatch(input))
  ipcMain.handle('repository:changes', (_event, workspace: string) => repositories.inspectChanges(workspace))
  ipcMain.handle('repository:switch-branch', (_event, raw: unknown) => {
    const input = validated(branchSwitchSchema, raw)
    if (resolve(input.workspace) !== resolve(database.getSettings().workspace)) throw new Error('当前项目已变化，请重新打开分支列表')
    const blocked = branchSwitchWorkBlocker(database.getSettings().workspace, database.listRuns(), database.listGoals())
    if (blocked) throw new Error(blocked)
    return repositories.switchBranch(input)
  })
  ipcMain.handle('repository:github-delivery', (_event, workspace: string) => repositories.inspectGitHubDelivery(workspace))
  ipcMain.handle('repository:github-feedback', (_event, workspace: string) => repositories.readGitHubRepairFeedback(workspace))
  ipcMain.handle('github-followup:get', (_event, workspace: string) => githubFollowup.get(workspace))
  ipcMain.handle('github-followup:start', (_event, workspace: string, maxAttempts: number) => githubFollowup.start(workspace, maxAttempts))
  ipcMain.handle('github-followup:stop', (_event, workspace: string) => githubFollowup.stop(workspace))
  ipcMain.handle('repository:pr-preview', (_event, input: import('../shared/contracts').PullRequestInput) => repositories.previewPullRequest(validated(pullRequestInputSchema, input)))
  ipcMain.handle('repository:pr-create', (_event, id: string, confirmation: string) => repositories.createPullRequest(id, confirmation))
  ipcMain.handle('repository:git-plan', (_event, workspace: string, kind: GitOperationKind, message?: string) => repositories.planOperation(workspace, kind, message))
  ipcMain.handle('repository:git-execute', (_event, planId: string, confirmation: string) => repositories.executeOperation(planId, confirmation))
  ipcMain.handle('repository:clone-github', async (_event, url: string) => {
    const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory', 'createDirectory'], title: '选择 GitHub 仓库的存放位置', buttonLabel: '克隆到这里' })
    if (result.canceled || !result.filePaths[0]) return null
    return repositories.cloneGitHub(url, result.filePaths[0])
  })
  ipcMain.handle('repository:open-remote', async (_event, url: string) => {
    if (!isGitHubNavigationUrl(url) && url !== 'https://cli.github.com/') throw new Error('拒绝打开未允许的外部地址')
    await shell.openExternal(url)
    return url
  })
  ipcMain.handle('desktop:handoff', async (_event, kind: ExecutorKind, workspace: string, runId?: string) => {
    const desktop = await agentEnvironment.desktop(kind)
    if (!desktop.installed) return { opened: false, promptCopied: false, message: desktop.message }
    const run = runId ? database.getRun(runId)?.run : undefined
    const prompt = run ? desktopHandoffPrompt(run) : `请在项目目录 ${workspace} 中开始一个新的编码会话。`
    clipboard.writeText(prompt)
    const error = process.platform === 'win32' && desktop.appPath.startsWith('shell:AppsFolder\\')
      ? await openWindowsStoreApp(desktop.appPath)
      : await shell.openPath(desktop.appPath)
    return error
      ? { opened: false, promptCopied: true, message: `接管提示已复制，但无法打开 ${desktop.appName}：${error}` }
      : { opened: true, promptCopied: true, message: `已打开 ${desktop.appName}，接管提示已复制到剪贴板` }
  })
  ipcMain.handle('runs:list', () => database.listRuns())
  ipcMain.handle('runs:get', (_event, runId: string) => database.getRun(runId))
  ipcMain.handle('runs:start', (_event, input: TaskInput) => orchestrator.start(validated(taskInputSchema, input)))
  ipcMain.handle('runs:approve', (_event, runId: string) => orchestrator.approve(runId))
  ipcMain.handle('runs:contract:update', (_event, runId: string, contract: import('../shared/contracts').ExecutionContract) => orchestrator.updateContract(runId, contract))
  ipcMain.handle('runs:verification:preview', (_event, runId: string, contract?: import('../shared/contracts').ExecutionContract) => orchestrator.previewVerification(runId, contract))
  ipcMain.handle('verification:workspace-preview', (_event, workspace: string, settings: unknown) => {
    if (typeof workspace !== 'string' || resolve(workspace) !== resolve(database.getSettings().workspace)) throw new Error('当前项目已变化，请刷新设置后重试。')
    return resolveVerificationCommands(workspace, validated(appSettingsSchema.shape.verification, settings))
  })
  ipcMain.handle('runs:command', async (_event, runId: string, command: RunCommand) => {
    if (command.type === 'resume') return goalRuntime.resumeRun(runId, command.instructions)
    if (command.type === 'pause') { await goalRuntime.pauseRun(runId); return database.getRun(runId)!.run }
    return orchestrator.command(runId, command)
  })
  ipcMain.handle('runs:pause', (_event, runId: string) => goalRuntime.pauseRun(runId))
  ipcMain.handle('runs:resume', (_event, runId: string, instructions?: string) => goalRuntime.resumeRun(runId, instructions))
  ipcMain.handle('runs:cancel', (_event, runId: string) => orchestrator.cancel(runId))
  ipcMain.handle('runs:inspect', (_event, runId: string) => delivery.inspect(runId))
  ipcMain.handle('runs:merge', (_event, runId: string) => delivery.merge(runId))
  ipcMain.handle('runs:delivery-guide', (_event, runId: string) => delivery.guide(runId))
  ipcMain.handle('runs:delivery-step', (_event, runId: string, action: DeliveryGuideAction) => delivery.executeStep(runId, action))
  ipcMain.handle('runs:discard', (_event, runId: string) => delivery.discard(runId))
  ipcMain.handle('runs:retry', (_event, runId: string) => runLifecycle.retry(runId))
  ipcMain.handle('runs:recovery', (_event, runId: string) => orchestrator.getRecovery(runId))
  ipcMain.handle('runs:recover', (_event, runId: string, failureAt: string) => orchestrator.recover(runId, failureAt))
  ipcMain.handle('runs:delete', (_event, runId: string) => runLifecycle.delete(runId))
  ipcMain.handle('memory:list', (_event, workspace?: string) => memory.list(workspace))
  ipcMain.handle('memory:curate', (_event, input: unknown) => database.curateMemories(validated(memoryCurationSchema, input)))
  ipcMain.handle('memory:approve', (_event, id: string, version?: number) => memory.decide(id, 'approve', version))
  ipcMain.handle('memory:reject', (_event, id: string, version?: number) => memory.decide(id, 'reject', version))
  ipcMain.handle('memory:forget', (_event, id: string) => memory.forget(id))
  ipcMain.handle('memory:stats', (_event, workspace?: string) => memory.stats(workspace))
  ipcMain.handle('memory:probe', (_event, settings?: AppSettings) => memory.probe(settings ? validated(appSettingsSchema, settings) : database.getSettings()))
  ipcMain.handle('memory:tencentdb:setup', () => tencentDbSetup.prepareAndLaunch())
  ipcMain.handle('settings:choose-workspace', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory', 'createDirectory'], title: '选择已有项目或创建空文件夹', buttonLabel: '在 Foreman 中打开' })
    return result.canceled ? null : result.filePaths[0] ?? null
  })
  ipcMain.handle('workspace:open', (_event, path: string) => shell.openPath(path))
  ipcMain.handle('workspace:terminal', async (_event, path: string) => {
    const workspace = resolve(path)
    const info = await stat(workspace)
    if (!info.isDirectory()) throw new Error('只能在文件夹中打开命令行')
    const child = process.platform === 'win32'
      ? spawn('cmd.exe', ['/K'], { cwd: workspace, detached: true, stdio: 'ignore', windowsHide: false })
      : process.platform === 'darwin'
        ? spawn('/usr/bin/open', ['-a', 'Terminal', workspace], { detached: true, stdio: 'ignore' })
        : spawn('x-terminal-emulator', ['--working-directory', workspace], { detached: true, stdio: 'ignore' })
    await new Promise<void>((done, reject) => { child.once('spawn', done); child.once('error', reject) })
    child.unref()
    return ''
  })
  ipcMain.handle('goals:create', (_event, input: GoalInput) => goalRuntime.create(validated(goalInputSchema, input)))
  ipcMain.handle('goals:list', () => goalRuntime.list())
  ipcMain.handle('goals:get', (_event, id: string) => goalRuntime.get(id))
  ipcMain.handle('goals:command', (_event, id: string, command: GoalCommand) => goalRuntime.command(id, command))
}

app.whenReady().then(() => {
  configureCliEnvironment()
  app.setAppUserModelId('com.modelforeman.app')
  const defaultWorkspace = process.cwd()
  database = new ForemanDatabase(join(app.getPath('userData'), 'foreman.db'), defaultWorkspace,{
    encrypt:text=>{if(!safeStorage.isEncryptionAvailable())throw new Error('系统凭据存储不可用，环境变量未保存。');return safeStorage.encryptString(text).toString('base64')},
    decrypt:text=>safeStorage.decryptString(Buffer.from(text,'base64'))
  })
  conversationSources = new ConversationSources(database,join(app.getPath('userData'),'conversation-sources'))
  database.recoverInterruptedRuns()
  database.recoverConversationTurns()
  database.recoverConversationCalls()
  registry = new ExecutorRegistry([...defaultExecutors(), new CustomApiExecutor((id) => database.getSettings().models.custom.find((model) => model.id === id))])
  registry.setConnectorPreferences(kind=>database.getSettings().connectors?.[kind])
  modelRuntime = new ModelRuntimeGate(registry)
  agentEnvironment = new AgentEnvironmentService()
  repositories = new RepositoryService()
  const workspaceManager = new GitWorktreeManager(join(app.getPath('userData'), 'worktrees'))
  const eventSink = (event: import('../shared/contracts').RunEvent) => mainWindow?.webContents.send('runs:event', event)
  memory = new ForemanMemoryModule(database)
  tencentDbSetup = new TencentDbSetupService(join(app.getPath('userData'), 'integrations'))
  orchestrator = new Orchestrator(database, registry, workspaceManager, eventSink, memory, undefined, undefined, modelRuntime)
  conversations = new ConversationRuntime(database, registry, {
    startStored:id=>orchestrator.startStored(id),isExecuting:id=>orchestrator.isExecuting(id),supplement:(id,text)=>orchestrator.supplement(id,text),getRecovery:id=>orchestrator.getRecovery(id),recover:(id,at)=>orchestrator.recover(id,at),
    command:async(id,command)=>{if(command.type==='pause'){await goalRuntime.pauseRun(id);return database.getRun(id)!.run}if(command.type==='resume')return goalRuntime.resumeRun(id,command.instructions);return orchestrator.command(id,command)}
  }, modelRuntime, undefined,
    event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('conversations:stream', event) })
  conversations.connectSources(conversationSources)
  delivery = new DeliveryService(database, workspaceManager, eventSink, memory)
  runLifecycle = new RunLifecycleService(database, orchestrator, delivery)
  goalRuntime = new GoalRuntime(database, orchestrator, delivery)
  githubFollowup = new GitHubFollowupRuntime(database, repositories, orchestrator)
  conversationActivities=new ConversationActivitiesService(database,goalRuntime,githubFollowup,repositories,delivery)
  conversations.connectActivities(conversationActivities)
  scheduler = new DurableScheduler(goalRuntime)
  registerIpc()
  createWindow()
  conversations.startScheduler()
  conversationActivities.start()
  scheduler.start()
  githubFollowup.startScheduler()
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('will-quit', () => database?.close())
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
app.on('before-quit', event => {
  if (connectorMaintenance?.hasPendingUpdates()) {
    event.preventDefault()
    if (!decidingUpdateQuit) {
      decidingUpdateQuit=true
      const options:Electron.MessageBoxOptions={type:'info',buttons:['返回应用','更新完成后退出'],defaultId:0,cancelId:0,message:'客户端正在更新',detail:'保持应用运行可避免中断安装。可以返回查看进度，或等待当前更新队列完成后退出。'}
      const window=mainWindow&&!mainWindow.isDestroyed()?mainWindow:undefined
      const decision=window?dialog.showMessageBox(window,options):dialog.showMessageBox(options)
      void decision.then(async result=>{if(result.response===1){await connectorMaintenance?.whenIdle();app.quit()}else if(!BrowserWindow.getAllWindows().length)createWindow()}).catch(()=>{if(!BrowserWindow.getAllWindows().length)createWindow()}).finally(()=>{decidingUpdateQuit=false})
    }
    return
  }
  scheduler?.stop(); githubFollowup?.stopScheduler(); conversationActivities?.stop(); conversations?.shutdown(); orchestrator?.shutdown()
  if (hasTerminatingProcesses()) {
    event.preventDefault()
    if (!waitingForProcesses) {
      waitingForProcesses = true
      void whenProcessTreesStopped().then(() => { waitingForProcesses = false; app.quit() })
    }
  }
})

function desktopHandoffPrompt(run: import('../shared/contracts').RunSummary): string {
  return [
    '你正在从 Model Foreman 接管一个本地开发任务。请先检查当前仓库状态与已有改动，不要重复已完成的工作。',
    `任务：${run.title}`,
    `目标：${run.objective}`,
    `工作目录：${run.executionWorkspace ?? run.workspace}`,
    `分支：${run.branch ?? '当前分支'}`,
    `Foreman 状态：${run.status}`,
    run.plan ? `已批准计划：\n${run.plan}` : '',
    run.result ? `执行报告：\n${run.result}` : '',
    run.review ? `审核结果：\n${run.review}` : '',
    '继续前请核对 git diff，并在完成后给出修改文件、验证命令和遗留风险。'
  ].filter(Boolean).join('\n\n')
}

async function openWindowsStoreApp(appPath: string): Promise<string> {
  return new Promise((resolveError) => {
    try {
      const child = spawn('explorer.exe', [appPath], { detached: true, stdio: 'ignore', windowsHide: true })
      child.once('error', (error) => resolveError(error.message))
      child.once('spawn', () => { child.unref(); resolveError('') })
    } catch (error) { resolveError(error instanceof Error ? error.message : String(error)) }
  })
}
