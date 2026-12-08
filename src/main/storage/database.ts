import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { AppSettings, ExecutionContract, ExecutorKind, GoalDetail, GoalEvidence, GoalInput, GoalStatus, GoalSummary, GoalTask, GoalTaskStatus, ImplementationReport, MemoryEntry, MemoryKind, MemoryStatus, ReviewDecision, RunEvent, RunStageMetric, RunSummary, RunStatus, TaskInput, VerificationReport } from '../../shared/contracts'
import { zcodeDefaultModel, connectorDefaultModel } from '../../shared/executors'
import type { GitHubFollowup } from '../../shared/contracts'
import type { Conversation, ConversationMessageInput, ConversationTurn, ConversationJob, ConversationCall, ConversationSummary, ConversationBatchTask, ConversationLink, ConversationGitHubSnapshot, ConversationActivityEvent } from '../../shared/conversations'
import { conversationUsage, defaultConversationPolicy, ConversationBudgetError } from '../conversations/policy'
import { fileScope, overlaps } from '../parallel/dependencies'
import type { ConversationListScope, ConversationManagementCommand } from '../../shared/conversations'
import { applyConversationManagement, conversationScope, sortConversations } from '../../shared/conversation-management'

export const defaultSettings = (workspace: string): AppSettings => ({
  workspace,
  onboarding: { version: 1, status: 'pending' },
  maxReviewLoops: 2,
  execution: { maxParallelAgents: 1, agents: [] },
  memory: {
    enabled: true, provider: 'local', maxItems: 6, maxChars: 6000, requireApproval: true,
    tencentdb: { endpoint: 'http://127.0.0.1:8420', serviceId: 'default', teamId: '', agentId: '', userId: '', gatewayTokenEnv: 'TDAI_GATEWAY_TOKEN', userKeyEnv: 'TDAI_USER_KEY' }
  },
  verification: { enabled: true, commands: [], timeoutSeconds: 600, stopOnFailure: true },
  approvals: {
    planner: { autoApprove: false, minConfidence: 0.9 },
    reviewer: { autoApprove: true, minConfidence: 0.9 }
  },
  models: {
    codex: [
      { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], source: 'builtin' },
      { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], source: 'builtin' },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], source: 'builtin' }
    ],
    claude: [
      { id: 'sonnet', label: 'Claude Sonnet（别名）', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], source: 'builtin' },
      { id: 'opus', label: 'Claude Opus（别名）', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], source: 'builtin' },
      { id: 'glm-5.2', label: 'GLM-5.2（Claude Code 兼容）', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], source: 'builtin' }
    ],
    zcode: [structuredClone(zcodeDefaultModel)],
    opencode:[connectorDefaultModel('opencode')], gemini:[connectorDefaultModel('gemini')],
    antigravity:[connectorDefaultModel('antigravity')], cursor:[connectorDefaultModel('cursor')],
    custom: []
  },
  roles: {
    planner: {
      executor: 'codex', model: 'gpt-5.6-sol', effort: 'high',
      skillMode: 'auto', skills: [],
      prompt: '你是技术负责人。分析目标与仓库，只输出清晰、可验证、按顺序执行的实施计划。不要修改文件。'
    },
    implementer: {
      executor: 'codex', model: 'gpt-5.6-terra', effort: 'xhigh',
      skillMode: 'auto', skills: [],
      prompt: '你是实现工程师。严格按计划修改代码，运行相关验证，保留用户已有改动，并在结束时总结文件与测试。'
    },
    reviewer: {
      executor: 'codex', model: 'gpt-5.6-sol', effort: 'high',
      skillMode: 'auto', skills: [],
      prompt: '你是独立审核者。检查当前 git diff、需求符合度、正确性和测试。若可以交付，第一行写 APPROVED；否则第一行写 CHANGES_REQUESTED 并给出具体修改清单。不要修改文件。'
    }
  }
})

export class ForemanDatabase {
  private readonly db: DatabaseSync
  private closed = false

  close(): void {
    if (this.closed) return
    this.db.close()
    this.closed = true
  }

  constructor(path: string, workspace: string, private readonly connectorSecrets?: {encrypt:(text:string)=>string;decrypt:(text:string)=>string}) {
    this.db = new DatabaseSync(path)
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS github_followups (workspace TEXT PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_turns (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, request_id TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(conversation_id,request_id));
      CREATE UNIQUE INDEX IF NOT EXISTS conversation_active_turn ON conversation_turns(conversation_id) WHERE status IN ('thinking','delegating');
      CREATE INDEX IF NOT EXISTS conversation_workspace ON conversations(workspace,updated_at);
      CREATE TABLE IF NOT EXISTS conversation_jobs (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, run_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_calls (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_summaries (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS conversation_calls_owner ON conversation_calls(conversation_id);
      CREATE TABLE IF NOT EXISTS conversation_links (kind TEXT NOT NULL, resource_id TEXT NOT NULL, conversation_id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,resource_id));
      CREATE TABLE IF NOT EXISTS conversation_activity_state (conversation_id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_activity_events (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, event_key TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(conversation_id,event_key));
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, objective TEXT NOT NULL, workspace TEXT NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        plan TEXT, result TEXT, review TEXT, error TEXT
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, at TEXT NOT NULL,
        phase TEXT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY, workspace TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
        content TEXT NOT NULL, status TEXT NOT NULL, confidence REAL NOT NULL,
        source_run_id TEXT, source_commit TEXT, source_ref TEXT, supersedes_id TEXT,
        source_files TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, valid_until TEXT, usage_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, objective TEXT NOT NULL, workspace TEXT NOT NULL,
        success_criteria TEXT NOT NULL, constraints_json TEXT NOT NULL, status TEXT NOT NULL, priority INTEGER NOT NULL,
        time_budget_seconds INTEGER, token_budget INTEGER, cost_budget_usd REAL, max_iterations INTEGER NOT NULL, iteration INTEGER NOT NULL DEFAULT 0,
        current_task_id TEXT, workspace_fingerprint TEXT, terminal_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS goal_tasks (
        id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, title TEXT NOT NULL, objective TEXT NOT NULL, status TEXT NOT NULL,
        dependencies TEXT NOT NULL, order_index INTEGER NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL,
        run_id TEXT, run_history TEXT NOT NULL DEFAULT '[]', evidence TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(id UNINDEXED, title, content, tokenize='unicode61');
      CREATE TRIGGER IF NOT EXISTS memory_fts_insert AFTER INSERT ON memories BEGIN
        INSERT INTO memory_fts(id,title,content) VALUES (new.id,new.title,new.content);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_fts_update AFTER UPDATE OF title,content ON memories BEGIN
        DELETE FROM memory_fts WHERE id=old.id;
        INSERT INTO memory_fts(id,title,content) VALUES (new.id,new.title,new.content);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_fts_delete AFTER DELETE ON memories BEGIN
        DELETE FROM memory_fts WHERE id=old.id;
      END;
    `)
    this.ensureColumn('execution_workspace', 'TEXT')
    this.ensureColumn('branch', 'TEXT')
    this.ensureColumn('base_commit', 'TEXT')
    this.ensureColumn('isolated', 'INTEGER')
    this.ensureColumn('resolution', 'TEXT')
    this.ensureColumn('contract', 'TEXT')
    this.ensureColumn('implementation_report', 'TEXT')
    this.ensureColumn('review_decision', 'TEXT')
    this.ensureColumn('verification', 'TEXT')
    this.ensureColumn('checkpoint_phase', 'TEXT')
    this.ensureColumn('additional_instructions', 'TEXT')
    this.ensureColumn('review_attempt', 'INTEGER')
    this.ensureColumn('usage_tokens', 'INTEGER')
    this.ensureColumn('cost_usd', 'REAL')
    this.ensureColumn('stage_metrics', "TEXT NOT NULL DEFAULT '[]'")
    this.ensureColumn('pause_reason', 'TEXT')
    this.ensureColumn('agent_tasks', "TEXT NOT NULL DEFAULT '[]'")
    this.ensureColumn('execution_policy', 'TEXT')
    this.ensureColumn('execution_models', 'TEXT')
    this.ensureColumn('file_scope', 'TEXT')
    this.ensureColumn('delivery_evidence', 'TEXT')
    this.ensureColumn('failure', 'TEXT')
    this.ensureColumn('workflow', "TEXT NOT NULL DEFAULT 'standard'")
    this.ensureColumn('review_history', "TEXT NOT NULL DEFAULT '[]'")
    this.ensureColumn('review_approval', 'TEXT')
    this.ensureGoalColumn('token_budget', 'INTEGER')
    this.ensureGoalColumn('cost_budget_usd', 'REAL')
    this.ensureGoalTaskColumn('run_history', "TEXT NOT NULL DEFAULT '[]'")
    this.ensureMemoryColumn('source_files', "TEXT NOT NULL DEFAULT '[]'")
    this.ensureMemoryColumn('version', 'INTEGER NOT NULL DEFAULT 1')
    this.db.exec('CREATE TABLE IF NOT EXISTS memory_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, memory_id TEXT NOT NULL, from_status TEXT NOT NULL, to_status TEXT NOT NULL, version INTEGER NOT NULL, at TEXT NOT NULL)')
    this.db.exec(`UPDATE runs SET resolution = 'open' WHERE resolution IS NULL`)
    this.db.exec("UPDATE runs SET pause_reason = NULL WHERE pause_reason = 'null'")
    if (!this.db.prepare('SELECT 1 FROM settings WHERE key = ?').get('app')) {
      this.saveSettings(defaultSettings(workspace))
    }
  }

  getSettings(): AppSettings {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('app') as { value: string }
    const saved = JSON.parse(row.value) as Partial<AppSettings>
    const secrets=this.db.prepare('SELECT value FROM settings WHERE key = ?').get('connector-environment') as {value:string}|undefined
    if(secrets){
      if(!this.connectorSecrets)throw new Error('系统凭据存储暂不可用，无法读取连接器环境变量。')
      const environments=JSON.parse(this.connectorSecrets.decrypt(secrets.value)) as Record<ExecutorKind,Record<string,string>>
      for(const [kind,environment] of Object.entries(environments))if(saved.connectors?.[kind as ExecutorKind])saved.connectors[kind as ExecutorKind]!.environment=environment
    }
    const defaults = defaultSettings(saved.workspace ?? process.cwd())
    return { ...defaults, ...saved, onboarding: saved.onboarding ?? { version: 1, status: 'skipped' }, roles: {
      planner: { ...defaults.roles.planner, ...saved.roles?.planner },
      implementer: { ...defaults.roles.implementer, ...saved.roles?.implementer },
      reviewer: { ...defaults.roles.reviewer, ...saved.roles?.reviewer }
    }, memory: { ...defaults.memory, ...saved.memory, tencentdb: { ...defaults.memory.tencentdb, ...saved.memory?.tencentdb } },
      verification: { ...defaults.verification, ...saved.verification },
      approvals: {
        planner: { ...defaults.approvals.planner, ...saved.approvals?.planner },
        reviewer: { ...defaults.approvals.reviewer, ...saved.approvals?.reviewer }
      },
      models: {
        codex: mergeModelCatalog(defaults.models.codex, saved.models?.codex),
        claude: mergeModelCatalog(defaults.models.claude, saved.models?.claude),
        zcode: defaults.models.zcode,
        opencode:mergeModelCatalog(defaults.models.opencode,saved.models?.opencode),
        gemini:mergeModelCatalog(defaults.models.gemini,saved.models?.gemini),
        antigravity:mergeModelCatalog(defaults.models.antigravity,saved.models?.antigravity),
        cursor:mergeModelCatalog(defaults.models.cursor,saved.models?.cursor),
        custom: mergeModelCatalog(defaults.models.custom, saved.models?.custom)
      } } as AppSettings
  }

  saveSettings(settings: AppSettings): AppSettings {
    const stored=structuredClone(settings),environments:Partial<Record<ExecutorKind,Record<string,string>>>={}
    for(const [kind,preferences] of Object.entries(stored.connectors??{})){
      if(preferences.environment&&Object.keys(preferences.environment).length){environments[kind as ExecutorKind]=preferences.environment;preferences.environment={}}
    }
    const protectedEnvironment=Object.keys(environments).length?this.connectorSecrets?.encrypt(JSON.stringify(environments)):undefined
    if(Object.keys(environments).length&&!protectedEnvironment)throw new Error('系统凭据存储暂不可用，环境变量未保存。')
    this.db.exec('BEGIN')
    try {
    this.db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('app', JSON.stringify(stored))
    if(protectedEnvironment)this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('connector-environment',protectedEnvironment)
    else this.db.prepare('DELETE FROM settings WHERE key = ?').run('connector-environment')
    this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
    return settings
  }

  createConversation(workspace: string): Conversation {
    const now = new Date().toISOString()
    const conversation: Conversation = { id: randomUUID(), workspace, title: '新对话', model: this.getSettings().roles.planner, policy: { ...defaultConversationPolicy }, policyVersion: 1, createdAt: now, updatedAt: now }
    this.db.prepare('INSERT INTO conversations(id,workspace,updated_at,data) VALUES (?,?,?,?)').run(conversation.id, workspace, now, JSON.stringify(conversation))
    return conversation
  }

  importConversationHistory(conversation:Conversation,turns:ConversationTurn[]):boolean {
    if(this.getConversation(conversation.id))return false
    if(turns.some(turn=>turn.conversationId!==conversation.id||turn.status!=='completed'||turn.runId||turn.runIds?.length))throw new Error('导入记录必须是完整的历史消息。')
    this.db.exec('BEGIN IMMEDIATE')
    try{
      this.db.prepare('INSERT INTO conversations(id,workspace,updated_at,data) VALUES (?,?,?,?)').run(conversation.id,conversation.workspace,conversation.updatedAt,JSON.stringify(conversation))
      const insert=this.db.prepare('INSERT INTO conversation_turns(id,conversation_id,request_id,status,data) VALUES (?,?,?,?,?)')
      for(const turn of turns)insert.run(turn.id,conversation.id,turn.requestId,turn.status,JSON.stringify(turn))
      this.db.exec('COMMIT');return true
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }

  listConversations(workspace: string, scope: ConversationListScope = 'active'): Conversation[] {
    if (!['active','archived','deleted'].includes(scope)) throw new Error('无效的对话列表范围')
    return sortConversations((this.db.prepare('SELECT data FROM conversations WHERE workspace=?').all(workspace) as Array<{ data: string }>).map(row => JSON.parse(row.data) as Conversation).filter(value => conversationScope(value) === scope))
  }

  getConversation(id: string): Conversation | null {
    const row = this.db.prepare('SELECT data FROM conversations WHERE id=?').get(id) as { data: string } | undefined
    return row ? JSON.parse(row.data) : null
  }

  saveConversation(conversation: Conversation): void {
    const current = this.getConversation(conversation.id)
    if (!current) throw new Error('对话不存在')
    // Source/model operations may finish after a rename or archive. Management owns these fields.
    const value = { ...conversation, pinnedAt: current.pinnedAt, archivedAt: current.archivedAt, deletedAt: current.deletedAt, renamedAt: current.renamedAt, managementVersion: current.managementVersion,
      ...(current.renamedAt ? { title: current.title } : {}), updatedAt: current.updatedAt > conversation.updatedAt ? current.updatedAt : conversation.updatedAt }
    this.db.prepare('UPDATE conversations SET data=?,updated_at=? WHERE id=?').run(JSON.stringify(value), value.updatedAt, value.id)
  }

  manageConversation(id: string, command: ConversationManagementCommand): Conversation {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.getConversation(id)
      if (!current) throw new Error('对话不存在')
      if (command.type === 'delete' || command.type === 'archive' && command.archived) {
        if (this.conversationTurns(id).some(turn => ['thinking','delegating'].includes(turn.status))) throw new Error('主助手正在回复，请先停止或等待回复结束')
        if (this.conversationRuns(id).some(run => ['queued','planning','implementing','verifying','reviewing'].includes(run.status))) throw new Error('关联任务仍在执行或排队，请先暂停或完成任务')
        if (this.conversationLinks(id).some(link => link.kind === 'goal' && this.getGoal(link.resourceId)?.goal.status === 'active')) throw new Error('关联长期目标正在推进，请先暂停目标')
        if (this.conversationResourceOwner('followup',current.workspace) === id && this.getGitHubFollowup(current.workspace)?.enabled) throw new Error('请先停止对话中的 GitHub 自动跟进')
      }
      const next = applyConversationManagement(current,command,new Date().toISOString())
      this.db.prepare('UPDATE conversations SET data=?,updated_at=? WHERE id=?').run(JSON.stringify(next),next.updatedAt,id)
      if (conversationScope(next) !== 'active') this.saveConversationGitHub(id,{...this.conversationGitHub(id),enabled:false})
      this.db.exec('COMMIT')
      return next
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  conversationTurns(id: string): ConversationTurn[] {
    return (this.db.prepare('SELECT data FROM conversation_turns WHERE conversation_id=? ORDER BY rowid').all(id) as Array<{ data: string }>).map(row => JSON.parse(row.data))
  }

  getConversationTurn(id: string): ConversationTurn | null {
    const row = this.db.prepare('SELECT data FROM conversation_turns WHERE id=?').get(id) as { data: string } | undefined
    return row ? JSON.parse(row.data) : null
  }

  beginConversationTurn(input: ConversationMessageInput): { turn: ConversationTurn; created: boolean } {
    const conversation = this.getConversation(input.conversationId)
    if (!conversation) throw new Error('对话不存在')
    if (conversationScope(conversation) !== 'active') throw new Error('请先从归档或回收站恢复对话，再发送消息')
    const existing = this.conversationTurns(conversation.id).find(turn => turn.requestId === input.requestId)
    if (existing) {
      if (existing.text !== input.text || existing.mode !== input.mode || existing.targetRunId !== input.targetRunId) throw new Error('消息标识已用于其他内容，请重新发送')
      return { turn: existing, created: false }
    }
    if (this.conversationTurns(conversation.id).some(turn => ['thinking','delegating'].includes(turn.status))) throw new Error('主助手正在回复，请等待或停止本次回复')
    const now = new Date().toISOString()
    const turn: ConversationTurn = { ...input, id: randomUUID(), version: 1, status: 'thinking', model: conversation.model, ...(conversation.sources?.length ? { sources: conversation.sources } : {}), createdAt: now, updatedAt: now }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO conversation_turns(id,conversation_id,request_id,status,data) VALUES (?,?,?,?,?)').run(turn.id, conversation.id, turn.requestId, turn.status, JSON.stringify(turn))
      this.saveConversation({ ...conversation, title: conversation.title === '新对话' ? input.text.slice(0,36) : conversation.title, updatedAt: now })
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
    return { turn, created: true }
  }

  updateConversationTurn(id: string, patch: Partial<Pick<ConversationTurn, 'status' | 'response' | 'error' | 'usage' | 'partialResponse' | 'intervention' | 'goalProposal' | 'suggestedDeliveryRunId' | 'clarification' | 'instructionProposal'>>, expected: ConversationTurn['status'][]): boolean {
    const current = this.getConversationTurn(id)
    if (!current || !expected.includes(current.status)) return false
    const turn = { ...current, ...patch, version: (current.version ?? 0) + 1, updatedAt: new Date().toISOString() }
    return Boolean(this.db.prepare('UPDATE conversation_turns SET status=?,data=? WHERE id=? AND status=?').run(turn.status, JSON.stringify(turn), id, current.status).changes)
  }

  delegateConversationTurn(turnId: string, input: TaskInput, response: string, confirmVersion?:number): RunSummary {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const turn = this.getConversationTurn(turnId)
      if (!turn || turn.mode !== 'auto'||(confirmVersion===undefined?turn.status!=='thinking':turn.status!=='completed'||turn.version!==confirmVersion||turn.instructionProposal?.state!=='pending'||turn.instructionProposal.kind!=='single')) throw new Error('消息状态已变化，未创建任务')
      const conversation = this.getConversation(turn.conversationId)
      if (!conversation || conversation.workspace !== input.workspace) throw new Error('委派项目不匹配')
      const busy = this.conversationRuns(conversation.id).some(run=>(run.resolution??'open')==='open')
      if (busy) throw new Error('当前对话已有未交付任务，请先处理该任务或在新对话委派独立工作')
      const usage = this.conversationUsage(conversation.id)
      if (usage.blockedReason) throw new ConversationBudgetError(usage.blockedReason)
      if (usage.tasks >= (conversation.policy ?? defaultConversationPolicy).maxTasks) throw new ConversationBudgetError('对话任务总数已达上限，请调整预算后重试')
      const run = this.createRun(input)
      if(confirmVersion!==undefined){const settings=this.getSettings(),policy=settings.execution??{maxParallelAgents:1,agents:[]};this.updateRun(run.id,{executionModels:settings.roles,executionPolicy:{...policy,maxParallelAgents:input.workflow==='quick'?1:policy.maxParallelAgents,agents:policy.agents.length?policy.agents:[settings.roles.implementer]}})}
      const next: ConversationTurn = { ...turn,...(confirmVersion!==undefined?{instructionProposal:{...turn.instructionProposal!,state:'approved' as const,tasks:[{...turn.instructionProposal!.tasks[0],title:input.title,objective:input.objective,workflow:input.workflow??'standard'}]}}:{}), version: (turn.version ?? 0) + 1, status: 'delegating', response, runId: run.id, updatedAt: new Date().toISOString() }
      this.db.prepare('UPDATE conversation_turns SET status=?,data=? WHERE id=?').run(next.status, JSON.stringify(next), turn.id)
      this.db.exec('COMMIT')
      return run
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  recoverConversationTurns(): void {
    const rows = this.db.prepare("SELECT id FROM conversation_turns WHERE status IN ('thinking','delegating')").all() as Array<{ id: string }>
    for (const row of rows) {
      const turn = this.getConversationTurn(row.id)!
      this.updateConversationTurn(row.id, { status: 'interrupted', error: '应用退出时回复中断。已发送内容和委派记录保留，不会自动重复执行；请查看关联任务后继续。',
        ...(turn.instructionProposal?.state==='pending'?{instructionProposal:{...turn.instructionProposal,state:'superseded' as const}}:{}),
        ...(turn.intervention && turn.intervention.status !== 'applied' ? { intervention: { ...turn.intervention, status: 'waiting', message: '应用退出，操作状态需要核对；补充要求已保留，请明确恢复后继续。' } } : {}) }, ['thinking','delegating'])
    }
  }

  conversationRunIds(id: string): string[] {
    const ids = this.conversationTurns(id).flatMap(turn => [...(turn.runId ? [turn.runId] : []), ...(turn.runIds ?? [])])
    for (const link of this.conversationLinks(id)) {
      if (link.kind === 'run') ids.push(link.resourceId)
      if (link.kind === 'goal') for (const task of this.getGoal(link.resourceId)?.tasks ?? []) ids.push(...task.runHistoryIds,...(task.runId ? [task.runId] : []))
      if (link.kind === 'followup') { const watch=this.getGitHubFollowup(link.resourceId); ids.push(...(watch?.runHistory ?? []),...(watch?.runId ? [watch.runId] : [])) }
    }
    return [...new Set(ids)]
  }
  conversationRuns(id: string): RunSummary[] {
    const ids = this.conversationRunIds(id)
    return ids.flatMap(id => { const run = this.getRunSummary(id); return run ? [run] : [] })
  }

  conversationForRun(runId: string): string | undefined {
    if (runId.startsWith('conversation:')) return this.getConversationTurn(runId.slice('conversation:'.length))?.conversationId
    const job = this.db.prepare('SELECT conversation_id FROM conversation_jobs WHERE run_id=?').get(runId) as { conversation_id: string } | undefined
    if (job) return job.conversation_id
    const row = this.db.prepare("SELECT conversation_id FROM conversation_turns WHERE json_extract(data,'$.runId')=? LIMIT 1").get(runId) as { conversation_id: string } | undefined
    if (row) return row.conversation_id
    const direct=this.conversationResourceOwner('run',runId)
    if (direct) return direct
    const goal=this.getGoalForRun(runId)
    if (goal) return this.conversationResourceOwner('goal',goal.goal.id)
    const watch=this.listGitHubFollowups().find(watch=>watch.runId===runId||watch.runHistory.includes(runId))
    return watch ? this.conversationResourceOwner('followup',watch.workspace) : undefined
  }

  conversationLinks(id: string): ConversationLink[] { return (this.db.prepare('SELECT data FROM conversation_links WHERE conversation_id=? ORDER BY rowid').all(id) as Array<{data:string}>).map(row=>JSON.parse(row.data)) }
  createConversationForResource(kind:'run'|'goal',resourceId:string):string {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const resource=kind==='run'?this.getRunSummary(resourceId):this.getGoal(resourceId)?.goal
      if(!resource)throw new Error('原记录不存在')
      const conversation=this.createConversation(resource.workspace)
      this.saveConversation({...conversation,title:resource.title})
      this.linkConversationResource(conversation.id,kind,resourceId)
      this.db.exec('COMMIT');return conversation.id
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  conversationResourceOwner(kind: ConversationLink['kind'], resourceId: string): string | undefined { return (this.db.prepare('SELECT conversation_id FROM conversation_links WHERE kind=? AND resource_id=?').get(kind,resourceId) as {conversation_id:string}|undefined)?.conversation_id }
  linkConversationResource(id: string, kind: ConversationLink['kind'], resourceId: string) {
    const conversation=this.getConversation(id); if(!conversation)throw new Error('对话不存在')
    const owner=this.conversationResourceOwner(kind,resourceId)
    if(owner&&owner!==id)throw new Error('此记录已关联其他对话，请返回原对话处理')
    const resource=kind==='run'?this.getRunSummary(resourceId):kind==='goal'?this.getGoal(resourceId)?.goal:{workspace:resourceId}
    if(!resource||resource.workspace!==conversation.workspace)throw new Error('只能关联同一项目的记录')
    const runIds=kind==='run'?[resourceId]:kind==='goal'?(this.getGoal(resourceId)?.tasks.flatMap(task=>[...task.runHistoryIds,...(task.runId?[task.runId]:[])])??[]):[]
    if(runIds.some(runId=>{const current=this.conversationForRun(runId);return current&&current!==id}))throw new Error('关联任务已属于其他对话')
    const link:ConversationLink={kind,resourceId,conversationId:id,createdAt:new Date().toISOString()}
    this.db.prepare('INSERT OR IGNORE INTO conversation_links(kind,resource_id,conversation_id,data) VALUES (?,?,?,?)').run(kind,resourceId,id,JSON.stringify(link))
  }
  conversationGitHub(id:string):ConversationGitHubSnapshot { const row=this.db.prepare('SELECT data FROM conversation_activity_state WHERE conversation_id=?').get(id) as {data:string}|undefined;return row?JSON.parse(row.data):{enabled:false} }
  saveConversationGitHub(id:string,value:ConversationGitHubSnapshot) { const conversation=this.getConversation(id);const next=conversation&&conversationScope(conversation)!=='active'?{...value,enabled:false}:value;this.db.prepare('INSERT INTO conversation_activity_state(conversation_id,data) VALUES (?,?) ON CONFLICT(conversation_id) DO UPDATE SET data=excluded.data').run(id,JSON.stringify(next)) }
  monitoredConversations():string[] { return (this.db.prepare("SELECT conversation_id FROM conversation_activity_state WHERE json_extract(data,'$.enabled')=1").all() as Array<{conversation_id:string}>).map(row=>row.conversation_id).filter(id=>{const conversation=this.getConversation(id);return !!conversation&&conversationScope(conversation)==='active'}) }
  conversationActivityEvents(id:string):ConversationActivityEvent[] { return (this.db.prepare('SELECT data FROM conversation_activity_events WHERE conversation_id=? ORDER BY rowid DESC LIMIT 100').all(id) as Array<{data:string}>).map(row=>JSON.parse(row.data)) }
  addConversationActivityEvent(id:string,event:Omit<ConversationActivityEvent,'id'|'at'>) { const value={...event,id:randomUUID(),at:new Date().toISOString()};this.db.prepare('INSERT OR IGNORE INTO conversation_activity_events(id,conversation_id,event_key,data) VALUES (?,?,?,?)').run(value.id,id,event.key,JSON.stringify(value)) }
  approveConversationGoal(turnId:string,fingerprint:string):GoalDetail {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const turn=this.getConversationTurn(turnId),proposal=turn?.goalProposal
      if(!turn||turn.mode!=='auto'||turn.status!=='completed'||!proposal||proposal.state!=='pending')throw new Error('目标提案状态已变化，请重新检查')
      const conversation=this.getConversation(turn.conversationId)!,usage=this.conversationUsage(conversation.id)
      if(this.conversationRuns(conversation.id).some(run=>(run.resolution??'open')==='open')||this.conversationLinks(conversation.id).some(link=>link.kind==='goal'&&!['completed','cancelled'].includes(this.getGoal(link.resourceId)?.goal.status??'cancelled')))throw new Error('对话已有未完成任务或目标，请先接续原工作后再确认提案')
      if(usage.blockedReason)throw new ConversationBudgetError(usage.blockedReason)
      if(usage.tasks+proposal.input.successCriteria.length>(conversation.policy??defaultConversationPolicy).maxTasks)throw new ConversationBudgetError('目标验收任务将超过对话任务上限，请先调整预算')
      const goal=this.createGoal({...proposal.input,workspace:conversation.workspace},fingerprint)
      this.linkConversationResource(conversation.id,'goal',goal.goal.id)
      this.updateConversationTurn(turnId,{goalProposal:{...proposal,state:'approved',goalId:goal.goal.id}},['completed'])
      this.db.exec('COMMIT');return goal
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }

  conversationJobs(id?: string): ConversationJob[] {
    const rows = (id ? this.db.prepare('SELECT data FROM conversation_jobs WHERE conversation_id=? ORDER BY rowid').all(id) : this.db.prepare('SELECT data FROM conversation_jobs ORDER BY rowid').all()) as Array<{ data: string }>
    return rows.map(row => JSON.parse(row.data))
  }

  saveConversationJob(job: ConversationJob) { this.db.prepare('UPDATE conversation_jobs SET state=?,data=? WHERE id=?').run(job.state, JSON.stringify(job), job.id) }

  conversationCalls(id: string): ConversationCall[] { return (this.db.prepare('SELECT data FROM conversation_calls WHERE conversation_id=? ORDER BY rowid').all(id) as Array<{ data: string }>).map(row => JSON.parse(row.data)) }
  conversationUsage(id: string) { const conversation = this.getConversation(id); if (!conversation) throw new Error('对话不存在'); return conversationUsage(this.conversationCalls(id), this.conversationRunIds(id).length, conversation.policy ?? defaultConversationPolicy) }

  reserveConversationCall(runId: string): ConversationCall | undefined {
    const conversationId = this.conversationForRun(runId)
    if (!conversationId) return
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const usage = this.conversationUsage(conversationId)
      if (usage.blockedReason) throw new ConversationBudgetError(usage.blockedReason)
      const call: ConversationCall = { id: randomUUID(), conversationId, runId, state: 'running', startedAt: new Date().toISOString() }
      this.db.prepare('INSERT INTO conversation_calls(id,conversation_id,state,data) VALUES (?,?,?,?)').run(call.id,conversationId,call.state,JSON.stringify(call))
      this.db.exec('COMMIT'); return call
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  finishConversationCall(call: ConversationCall, usage?: ConversationTurn['usage'], failed = false) {
    const current = this.db.prepare('SELECT state FROM conversation_calls WHERE id=?').get(call.id) as { state: string } | undefined
    if (current?.state !== 'running') return
    const next: ConversationCall = { ...call, usage, state: failed ? 'failed' : 'completed' }
    this.db.prepare('UPDATE conversation_calls SET state=?,data=? WHERE id=? AND state=?').run(next.state,JSON.stringify(next),call.id,'running')
  }

  recoverConversationCalls() {
    const rows = this.db.prepare("SELECT data FROM conversation_calls WHERE state='running'").all() as Array<{ data: string }>
    for (const row of rows) { const call: ConversationCall = { ...JSON.parse(row.data), state: 'interrupted' }; this.db.prepare('UPDATE conversation_calls SET state=?,data=? WHERE id=?').run(call.state,JSON.stringify(call),call.id) }
  }

  getConversationSummary(id: string): ConversationSummary | undefined {
    const row = this.db.prepare('SELECT data FROM conversation_summaries WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1').get(id) as { data: string } | undefined
    return row ? JSON.parse(row.data) : undefined
  }
  saveConversationSummary(summary: ConversationSummary) { this.db.prepare('INSERT INTO conversation_summaries(id,conversation_id,data) VALUES (?,?,?)').run(summary.id,summary.conversationId,JSON.stringify(summary)) }

  delegateConversationBatch(turnId: string, tasks: ConversationBatchTask[], response: string,confirmVersion?:number): ConversationJob[] {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const turn = this.getConversationTurn(turnId)
      if (!turn || turn.mode !== 'auto'||(confirmVersion===undefined?turn.status!=='thinking':turn.status!=='completed'||turn.version!==confirmVersion||turn.instructionProposal?.state!=='pending'||turn.instructionProposal.kind!=='batch')) throw new Error('消息状态已变化，未委派任务')
      const conversation = this.getConversation(turn.conversationId)!, policy = conversation.policy ?? defaultConversationPolicy
      const usage = this.conversationUsage(conversation.id)
      if (usage.blockedReason) throw new ConversationBudgetError(usage.blockedReason)
      if (usage.tasks + tasks.length > policy.maxTasks) throw new ConversationBudgetError('本批任务将超过对话任务总数上限，请调整预算后重试')
      const settings = this.getSettings(), agents = settings.execution?.agents ?? []
      const scopes = tasks.map(task => task.files.map(fileScope))
      const existing = this.conversationRuns(conversation.id).filter(run => (run.resolution ?? 'open') === 'open')
      for (let i=0; i<tasks.length; i++) {
        if (!scopes[i].length || existing.some(run => overlaps(run.fileScope ?? [], scopes[i])) || scopes.slice(0,i).some(scope => overlaps(scope,scopes[i]))) throw new Error('任务文件范围重叠或现有任务未声明范围，请先处理原任务或拆分为不重叠的文件范围')
        if (tasks[i].workerId && tasks[i].workerId !== 'default' && !/^agent-[1-4]$/.test(tasks[i].workerId!)) throw new Error('执行者配置不存在')
        if (tasks[i].workerId && tasks[i].workerId !== 'default' && !agents[Number(tasks[i].workerId!.slice(6))-1]) throw new Error('执行者配置已变化，请重新检查任务分工')
      }
      const jobs = tasks.map((task,index) => {
        const workerId = task.workerId ?? 'default', worker = workerId === 'default' ? settings.roles.implementer : agents[Number(workerId.slice(6))-1]
        const run = this.createRun({ title: task.title, objective: task.objective, workflow: task.workflow, workspace: conversation.workspace })
        this.updateRun(run.id, { fileScope: scopes[index], executionModels: { ...settings.roles, implementer: worker }, executionPolicy: { maxParallelAgents: 1, agents: [worker] } })
        const job: ConversationJob = { id: randomUUID(), conversationId: conversation.id, turnId, runId: run.id, files: scopes[index], workerId, state: 'waiting', createdAt: new Date().toISOString(), message: '等待可用并发名额与对话预算' }
        this.db.prepare('INSERT INTO conversation_jobs(id,conversation_id,run_id,state,data) VALUES (?,?,?,?,?)').run(job.id,job.conversationId,job.runId,job.state,JSON.stringify(job))
        return job
      })
      const next: ConversationTurn = { ...turn,...(confirmVersion!==undefined?{instructionProposal:{...turn.instructionProposal!,state:'approved' as const,tasks}}:{}), runIds: jobs.map(job => job.runId), response, status: 'delegating', version: (turn.version ?? 0)+1, updatedAt: new Date().toISOString() }
      this.db.prepare('UPDATE conversation_turns SET status=?,data=? WHERE id=?').run(next.status,JSON.stringify(next),turnId)
      this.db.exec('COMMIT'); return jobs
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  createRun(input: TaskInput): RunSummary {
    const now = new Date().toISOString()
    const run: RunSummary = { id: randomUUID(), ...input, workflow: input.workflow ?? 'standard', status: 'queued', createdAt: now, updatedAt: now }
    this.db.prepare(`INSERT INTO runs(id,title,objective,workspace,workflow,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(run.id, run.title, run.objective, run.workspace, run.workflow!, run.status, now, now)
    return run
  }

  updateRun(id: string, fields: Partial<Pick<RunSummary, 'status' | 'plan' | 'result' | 'review' | 'error' | 'executionWorkspace' | 'branch' | 'baseCommit' | 'isolated' | 'resolution' | 'deliveryEvidence' | 'contract' | 'implementationReport' | 'reviewDecision' | 'verification' | 'checkpointPhase' | 'pauseReason' | 'additionalInstructions' | 'reviewAttempt' | 'usageTokens' | 'costUsd' | 'stageMetrics' | 'agentTasks' | 'executionPolicy' | 'failure' | 'reviewHistory' | 'reviewApproval' | 'executionModels' | 'fileScope'>>): void {
    const entries = Object.entries(fields).filter(([, value]) => value !== undefined)
    if (!entries.length) return
    const columns: Record<string, string> = {
      executionModels: 'execution_models', fileScope: 'file_scope', reviewHistory: 'review_history', reviewApproval: 'review_approval',
      failure: 'failure', agentTasks: 'agent_tasks', executionPolicy: 'execution_policy', deliveryEvidence: 'delivery_evidence', status: 'status', plan: 'plan', result: 'result', review: 'review', error: 'error',
      executionWorkspace: 'execution_workspace', branch: 'branch', baseCommit: 'base_commit',
      isolated: 'isolated', resolution: 'resolution', contract: 'contract', implementationReport: 'implementation_report',
      reviewDecision: 'review_decision', verification: 'verification', checkpointPhase: 'checkpoint_phase', pauseReason: 'pause_reason', additionalInstructions: 'additional_instructions', reviewAttempt: 'review_attempt', usageTokens:'usage_tokens',costUsd:'cost_usd',stageMetrics:'stage_metrics'
    }
    const set = entries.map(([key]) => `${columns[key]} = ?`).join(', ')
    this.db.prepare(`UPDATE runs SET ${set}, updated_at = ? WHERE id = ?`)
      .run(...entries.map(([, value]) => value === null ? null : typeof value === 'boolean' ? Number(value) : typeof value === 'object' ? JSON.stringify(value) : value), new Date().toISOString(), id)
  }

  invalidateRunEvidence(id: string, implementation: boolean): void {
    this.db.prepare(`UPDATE runs SET verification = NULL, review_decision = NULL, review = NULL, review_approval = NULL${implementation ? ', implementation_report = NULL, result = NULL' : ''} WHERE id = ?`).run(id)
  }

  beginRecovery(id: string, failureAt: string, phase: 'implementing' | 'verifying', agentTasks: RunSummary['agentTasks']): void {
    const implementation = phase === 'implementing'
    const result = this.db.prepare(`UPDATE runs SET status = 'queued', checkpoint_phase = ?, error = '', pause_reason = NULL,
      agent_tasks = ?, verification = NULL, review_decision = NULL, review = NULL, review_approval = NULL,
      implementation_report = CASE WHEN ? THEN NULL ELSE implementation_report END,
      result = CASE WHEN ? THEN NULL ELSE result END, updated_at = ?
      WHERE id = ? AND status = 'failed' AND json_extract(failure, '$.at') = ?`)
      .run(phase, JSON.stringify(agentTasks ?? []), Number(implementation), Number(implementation), new Date().toISOString(), id, failureAt)
    if (Number(result.changes) !== 1) throw new Error('失败检查点已变化，请重新检查恢复条件')
  }

  addStageMetric(runId: string, metric: RunStageMetric): void {
    const current = this.getRun(runId)?.run.stageMetrics ?? []
    this.updateRun(runId, { stageMetrics: [...current, metric] })
  }

  addEvent(event: RunEvent): RunEvent {
    const result = this.db.prepare('INSERT INTO events(run_id,at,phase,kind,message) VALUES (?,?,?,?,?)')
      .run(event.runId, event.at, event.phase, event.kind, event.message)
    return { ...event, id: Number(result.lastInsertRowid) }
  }

  listRuns(): RunSummary[] {
    const rows = this.db.prepare('SELECT * FROM runs ORDER BY created_at DESC').all() as unknown as RunRow[]
    return rows.map(mapRun)
  }

  getRunSummary(id: string): RunSummary | undefined {
    const row = this.db.prepare('SELECT * FROM runs WHERE id=?').get(id) as RunRow | undefined
    return row ? mapRun(row) : undefined
  }

  getRun(id: string): { run: RunSummary; events: RunEvent[] } | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | undefined
    if (!row) return null
    const events = this.db.prepare('SELECT id, run_id, at, phase, kind, message FROM events WHERE run_id = ? ORDER BY id')
      .all(id) as unknown as EventRow[]
    return { run: mapRun(row), events: events.map((event) => ({
      id: event.id, runId: event.run_id, at: event.at, phase: event.phase,
      kind: event.kind, message: event.message
    })) }
  }

  isRunReferencedByGoal(id: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM goal_tasks
      WHERE run_id = ? OR EXISTS (SELECT 1 FROM json_each(goal_tasks.run_history) WHERE value = ?)
      LIMIT 1`).get(id, id))
  }

  getGitHubFollowup(workspace: string): GitHubFollowup | null {
    const row = this.db.prepare('SELECT state FROM github_followups WHERE workspace=?').get(workspace) as { state: string } | undefined
    return row ? { version: 0, ...JSON.parse(row.state) } : null
  }

  listGitHubFollowups(): GitHubFollowup[] {
    return (this.db.prepare('SELECT state FROM github_followups').all() as Array<{ state: string }>).map(row => JSON.parse(row.state))
  }

  saveGitHubFollowup(value: GitHubFollowup): GitHubFollowup {
    const next = { ...value, version: value.version + 1 }
    const result = this.db.prepare(`INSERT INTO github_followups(workspace,state) VALUES (?,?) ON CONFLICT(workspace) DO UPDATE SET state=excluded.state
      WHERE COALESCE(json_extract(github_followups.state,'$.version'),0)=?`).run(value.workspace, JSON.stringify(next), value.version)
    if (!result.changes) throw new Error('自动跟进状态已变化，请刷新后重试')
    return next
  }

  createGitHubRepair(watch: GitHubFollowup, input: TaskInput, keys: string[]): RunSummary {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.getGitHubFollowup(watch.workspace)
      if (!current?.enabled || current.version !== watch.version || current.attempts >= current.maxAttempts) throw new Error('自动跟进状态或预算已变化')
      const owner=this.conversationResourceOwner('followup',watch.workspace)
      if(owner){const usage=this.conversationUsage(owner);if(usage.blockedReason)throw new ConversationBudgetError(usage.blockedReason);if(usage.tasks>=(this.getConversation(owner)?.policy??defaultConversationPolicy).maxTasks)throw new ConversationBudgetError('对话任务总数已达上限，请调整预算后继续 PR／CI 跟进。')}
      const run = this.createRun(input)
      this.saveGitHubFollowup({ ...watch, status: 'repairing', attempts: watch.attempts + 1, runId: run.id, runHistory: [...watch.runHistory, run.id],
        consumed: [...new Set([...watch.consumed, ...keys])], message: `已创建第 ${watch.attempts + 1} 轮修复任务，遵守当前审批设置。`, updatedAt: new Date().toISOString() })
      this.db.exec('COMMIT')
      return run
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  isRunReferencedByGitHubFollowup(id: string): boolean {
    return this.listGitHubFollowups().some(watch => watch.enabled && watch.runId === id)
  }

  getGoalForRun(id: string): GoalDetail | null {
    const row = this.db.prepare(`SELECT goal_id FROM goal_tasks
      WHERE run_id = ? OR EXISTS (SELECT 1 FROM json_each(goal_tasks.run_history) WHERE value = ?)
      LIMIT 1`).get(id, id) as { goal_id: string } | undefined
    return row ? this.getGoal(row.goal_id) : null
  }

  deleteRun(id: string): boolean {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM events WHERE run_id = ?').run(id)
      const result = this.db.prepare('DELETE FROM runs WHERE id = ?').run(id)
      this.db.exec('COMMIT')
      return Number(result.changes) > 0
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  recoverInterruptedRuns(): number {
    const result = this.db.prepare(`
      UPDATE runs SET checkpoint_phase = CASE WHEN status = 'queued' THEN COALESCE(checkpoint_phase, status) ELSE status END, status = 'paused', pause_reason = 'interrupted', error = ?, updated_at = ?
      WHERE status IN ('queued', 'planning', 'implementing', 'verifying', 'reviewing')
        AND NOT EXISTS (SELECT 1 FROM conversation_jobs WHERE run_id=runs.id AND state='waiting')
    `).run('应用在任务运行期间退出。worktree 与检查点已保留，可恢复任务。', new Date().toISOString())
    return Number(result.changes)
  }

  createGoal(input: GoalInput, workspaceFingerprint: string): GoalDetail {
    const id = randomUUID(); const now = new Date().toISOString()
    this.db.prepare(`INSERT INTO goals(id,title,objective,workspace,success_criteria,constraints_json,status,priority,time_budget_seconds,token_budget,cost_budget_usd,max_iterations,workspace_fingerprint,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.title, input.objective, input.workspace, JSON.stringify(input.successCriteria), JSON.stringify(input.constraints), 'active', input.priority, input.timeBudgetSeconds ?? null, input.tokenBudget ?? null, input.costBudgetUsd ?? null, input.maxIterations, workspaceFingerprint, now, now)
    let previous: string | undefined
    input.successCriteria.forEach((criterion, index) => {
      const taskId = randomUUID(); const dependencies = previous ? [previous] : []
      this.db.prepare(`INSERT INTO goal_tasks(id,goal_id,title,objective,status,dependencies,order_index,max_attempts,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(taskId, id, `验收 ${index + 1}`, `${input.objective}\n\n本任务成功标准：${criterion}\n约束：${input.constraints.join('；') || '无'}`, index === 0 ? 'ready' : 'pending', JSON.stringify(dependencies), index, input.maxTaskAttempts, now, now)
      previous = taskId
    })
    return this.getGoal(id)!
  }

  listGoals(): GoalSummary[] { return (this.db.prepare('SELECT id FROM goals ORDER BY priority DESC, created_at ASC').all() as unknown as Array<{id:string}>).map((row)=>this.getGoal(row.id)!.goal) }
  getGoal(id: string): GoalDetail | null {
    const row = this.db.prepare('SELECT * FROM goals WHERE id=?').get(id) as GoalRow | undefined
    if (!row) return null
    const tasks = this.db.prepare('SELECT * FROM goal_tasks WHERE goal_id=? ORDER BY order_index').all(id) as unknown as GoalTaskRow[]
    const mappedTasks=tasks.map(mapGoalTask); const runIds=[...new Set(mappedTasks.flatMap((task)=>[...task.runHistoryIds,...(task.runId?[task.runId]:[])]))]; const runs=runIds.map((runId)=>this.getRun(runId)?.run)
    return { goal: { ...mapGoal(row), tokensUsed:runs.reduce((sum,run)=>sum+(run?.usageTokens??0),0), costUsedUsd:runs.reduce((sum,run)=>sum+(run?.costUsd??0),0) }, tasks: mappedTasks }
  }
  updateGoal(id: string, fields: Partial<Pick<GoalSummary, 'status' | 'iteration' | 'currentTaskId' | 'workspaceFingerprint' | 'terminalReason'>>): void {
    const columns: Record<string, string> = { status: 'status', iteration: 'iteration', currentTaskId: 'current_task_id', workspaceFingerprint: 'workspace_fingerprint', terminalReason: 'terminal_reason' }
    const entries = Object.entries(fields); if (!entries.length) return
    this.db.prepare(`UPDATE goals SET ${entries.map(([key]) => `${columns[key]}=?`).join(',')}, updated_at=? WHERE id=?`)
      .run(...entries.map(([, value]) => value ?? null), new Date().toISOString(), id)
  }
  updateGoalTask(id: string, fields: Partial<Pick<GoalTask, 'status' | 'attempt' | 'runId' | 'runHistoryIds' | 'evidence'>>): void {
    const columns: Record<string, string> = { status: 'status', attempt: 'attempt', runId: 'run_id', runHistoryIds:'run_history', evidence: 'evidence' }
    const entries = Object.entries(fields); if (!entries.length) return
    this.db.prepare(`UPDATE goal_tasks SET ${entries.map(([key]) => `${columns[key]}=?`).join(',')}, updated_at=? WHERE id=?`)
      .run(...entries.map(([, value]) => typeof value === 'object' ? JSON.stringify(value) : value ?? null), new Date().toISOString(), id)
  }

  createMemory(input: Omit<MemoryEntry, 'id' | 'createdAt' | 'updatedAt' | 'usageCount' | 'sourceFiles'> & { sourceFiles?: string[] }): MemoryEntry {
    const id = randomUUID(); const now = new Date().toISOString()
    this.db.prepare(`INSERT INTO memories(id,workspace,kind,title,content,status,confidence,source_run_id,source_commit,source_ref,supersedes_id,source_files,created_at,updated_at,valid_until)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.workspace, input.kind, input.title, input.content, input.status, input.confidence,
        input.sourceRunId ?? null, input.sourceCommit ?? null, input.sourceRef ?? null, input.supersedesId ?? null, JSON.stringify(input.sourceFiles ?? []), now, now, input.validUntil ?? null)
    return this.getMemory(id)!
  }

  getMemory(id: string): MemoryEntry | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as MemoryRow | undefined
    return row ? mapMemory(row) : null
  }

  listMemories(workspace?: string): MemoryEntry[] {
    const rows = (workspace
      ? this.db.prepare('SELECT * FROM memories WHERE workspace = ? ORDER BY updated_at DESC').all(workspace)
      : this.db.prepare('SELECT * FROM memories ORDER BY updated_at DESC').all()) as unknown as MemoryRow[]
    return rows.map(mapMemory)
  }

  searchMemories(workspace: string, kinds: MemoryKind[], query: string, limit: number): MemoryEntry[] {
    const expired = this.db.prepare("SELECT id FROM memories WHERE status='approved' AND valid_until IS NOT NULL AND valid_until <= ?").all(new Date().toISOString()) as Array<{ id: string }>
    for (const row of expired) this.updateMemoryStatus(row.id, 'expired')
    const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? [])].slice(0, 12)
    let rows: MemoryRow[]
    if (terms.length) {
      const match = terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' OR ')
      rows = this.db.prepare(`SELECT m.* FROM memory_fts f JOIN memories m ON m.id=f.id
        WHERE memory_fts MATCH ? AND m.workspace=? AND m.status='approved'
        ORDER BY bm25(memory_fts), m.updated_at DESC LIMIT ?`).all(match, workspace, limit * 3) as unknown as MemoryRow[]
    } else {
      rows = this.db.prepare(`SELECT * FROM memories WHERE workspace=? AND status='approved' ORDER BY updated_at DESC LIMIT ?`)
        .all(workspace, limit * 3) as unknown as MemoryRow[]
    }
    let matching = rows.filter((row) => kinds.includes(row.kind))
    if (!matching.length) matching = (this.db.prepare(`SELECT * FROM memories WHERE workspace=? AND status='approved' ORDER BY updated_at DESC LIMIT ?`)
      .all(workspace, limit * 3) as unknown as MemoryRow[]).filter((row) => kinds.includes(row.kind))
    return matching.slice(0, limit).map(mapMemory)
  }

  latestApprovedMemory(workspace: string, kind: MemoryKind, title: string): MemoryEntry | null {
    const row = this.db.prepare(`SELECT * FROM memories WHERE workspace=? AND kind=? AND title=? AND status IN ('approved','needs_revalidation') ORDER BY updated_at DESC LIMIT 1`)
      .get(workspace, kind, title) as MemoryRow | undefined
    return row ? mapMemory(row) : null
  }

  updateMemoryStatus(id: string, status: MemoryStatus, expectedVersion?: number): MemoryEntry {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const memory = this.getMemory(id)
      if (!memory) throw new Error('记忆不存在')
      if (expectedVersion !== undefined && memory.version !== expectedVersion) throw new Error('记忆已被更新，请刷新后再决定')
      if (status === 'approved' && !['candidate', 'needs_revalidation', 'approved'].includes(memory.status)) throw new Error('当前记忆状态不能直接批准')
      if (memory.status !== status) {
        const change = (entry: MemoryEntry, next: MemoryStatus) => {
          const now = new Date().toISOString()
          this.db.prepare('UPDATE memories SET status=?, version=version+1, updated_at=? WHERE id=?').run(next, now, entry.id)
          this.db.prepare('INSERT INTO memory_audit(memory_id,from_status,to_status,version,at) VALUES (?,?,?,?,?)').run(entry.id, entry.status, next, (entry.version ?? 1) + 1, now)
        }
        if (status === 'approved' && memory.supersedesId) {
          const previous = this.getMemory(memory.supersedesId)
          if (!previous || previous.workspace !== memory.workspace || previous.id === id || !['approved', 'needs_revalidation'].includes(previous.status)) throw new Error('被替代的记忆已变更，请重新评估候选')
          change(previous, 'superseded')
        }
        change(memory, status)
      }
      const updated = this.getMemory(id)!
      this.db.exec('COMMIT')
      return updated
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  curateMemories(input: import('../../shared/contracts').MemoryCurationInput): MemoryEntry {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (!input.sources.length || new Set(input.sources.map((source) => source.id)).size !== input.sources.length) throw new Error('请选择不同的待审核候选')
      const entries = input.sources.map((source) => {
        const entry = this.getMemory(source.id)
        if (!entry || entry.status !== 'candidate' || entry.version !== source.version) throw new Error('候选已变更，请刷新后重新整理')
        return entry
      })
      const first = entries[0]
      if (entries.some((entry) => entry.workspace !== first.workspace || entry.sourceRunId !== first.sourceRunId || entry.sourceCommit !== first.sourceCommit)) throw new Error('只能整理同一项目、任务与提交的候选')
      const kind = entries.every((entry) => entry.kind === first.kind) ? first.kind : 'lesson'
      const previous = this.latestApprovedMemory(first.workspace, kind, input.title)
      const created = this.createMemory({ workspace: first.workspace, kind, title: input.title,
        content: `适用范围：${input.applicability}\n\n${input.content}`, status: 'candidate', confidence: Math.min(...entries.map((entry) => entry.confidence)),
        sourceRunId: first.sourceRunId, sourceCommit: first.sourceCommit, sourceRef: `curated:${entries.map((entry) => entry.id).join(',')}`,
        sourceFiles: [...new Set(entries.flatMap((entry) => entry.sourceFiles))], supersedesId: previous?.id })
      const now = new Date().toISOString()
      for (const entry of entries) {
        this.db.prepare("UPDATE memories SET status='superseded', version=version+1, updated_at=? WHERE id=?").run(now, entry.id)
        this.db.prepare('INSERT INTO memory_audit(memory_id,from_status,to_status,version,at) VALUES (?,?,?,?,?)').run(entry.id, entry.status, 'superseded', (entry.version ?? 1) + 1, now)
      }
      this.db.exec('COMMIT')
      return created
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  incrementMemoryUsage(ids: string[]): void {
    const statement = this.db.prepare('UPDATE memories SET usage_count=usage_count+1 WHERE id=?')
    for (const id of ids) statement.run(id)
  }

  invalidateMemories(workspace: string, changedFiles: string[], newCommit: string): number {
    if (!changedFiles.length) return 0
    const rows = this.listMemories(workspace).filter((entry) => entry.status === 'approved' && entry.sourceCommit !== newCommit && entry.sourceFiles.some((file) => changedFiles.some((changed) => file === changed || changed.startsWith(`${file.replace(/\/$/, '')}/`) || file.startsWith(`${changed}/`))))
    for (const row of rows) this.updateMemoryStatus(row.id, 'needs_revalidation')
    return rows.length
  }

  deleteMemory(id: string): void { this.db.prepare('DELETE FROM memories WHERE id=?').run(id) }

  private ensureColumn(name: string, type: string): void {
    const columns = this.db.prepare('PRAGMA table_info(runs)').all() as Array<Record<string, unknown>>
    if (!columns.some((column) => column.name === name)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${name} ${type}`)
  }

  private ensureMemoryColumn(name: string, type: string): void {
    const columns = this.db.prepare('PRAGMA table_info(memories)').all() as Array<Record<string, unknown>>
    if (!columns.some((column) => column.name === name)) this.db.exec(`ALTER TABLE memories ADD COLUMN ${name} ${type}`)
  }
  private ensureGoalColumn(name: string, type: string): void {
    const columns = this.db.prepare('PRAGMA table_info(goals)').all() as Array<Record<string, unknown>>
    if (!columns.some((column) => column.name === name)) this.db.exec(`ALTER TABLE goals ADD COLUMN ${name} ${type}`)
  }
  private ensureGoalTaskColumn(name: string, type: string): void {
    const columns = this.db.prepare('PRAGMA table_info(goal_tasks)').all() as Array<Record<string, unknown>>
    if (!columns.some((column) => column.name === name)) this.db.exec(`ALTER TABLE goal_tasks ADD COLUMN ${name} ${type}`)
  }
}

function mergeModelCatalog(defaults: AppSettings['models'][ExecutorKind], saved?: AppSettings['models'][ExecutorKind]): AppSettings['models'][ExecutorKind] {
  if (!saved) return defaults
  if(saved.some(model=>model.source==='discovered'))return saved
  const savedById = new Map(saved.map((model) => [model.id, model]))
  return [
    ...defaults.map((model) => savedById.get(model.id) ?? model),
    ...saved.filter((model) => !defaults.some((candidate) => candidate.id === model.id))
  ]
}

interface RunRow {
  execution_models?: string; file_scope?: string
  workflow?: RunSummary['workflow']; review_history?: string; review_approval?: string
  id: string; title: string; objective: string; workspace: string; status: RunStatus
  created_at: string; updated_at: string; plan?: string; result?: string; review?: string; error?: string
  agent_tasks?: string; execution_policy?: string; delivery_evidence?: string; failure?: string
  execution_workspace?: string; branch?: string; isolated?: number
  base_commit?: string; resolution?: RunSummary['resolution']
  contract?: string; implementation_report?: string; review_decision?: string; verification?: string
  checkpoint_phase?: RunStatus; pause_reason?: RunSummary['pauseReason']; additional_instructions?: string; review_attempt?: number; usage_tokens?:number; cost_usd?:number; stage_metrics?:string
}
interface GoalRow { id:string; title:string; objective:string; workspace:string; success_criteria:string; constraints_json:string; status:GoalStatus; priority:number; time_budget_seconds?:number; token_budget?:number; cost_budget_usd?:number; max_iterations:number; iteration:number; current_task_id?:string; workspace_fingerprint?:string; terminal_reason?:string; created_at:string; updated_at:string }
interface GoalTaskRow { id:string; goal_id:string; title:string; objective:string; status:GoalTaskStatus; dependencies:string; order_index:number; attempt:number; max_attempts:number; run_id?:string; run_history:string; evidence?:string; created_at:string; updated_at:string }
interface EventRow { id: number; run_id: string; at: string; phase: RunStatus; kind: RunEvent['kind']; message: string }
interface MemoryRow {
  version?: number
  id: string; workspace: string; kind: MemoryKind; title: string; content: string; status: MemoryStatus; confidence: number
  source_run_id?: string; source_commit?: string; source_ref?: string; supersedes_id?: string
  created_at: string; updated_at: string; valid_until?: string; usage_count: number
  source_files: string
}

function mapRun(row: RunRow): RunSummary {
  return {
    executionModels: parseJson<RunSummary['executionModels']>(row.execution_models), fileScope: parseJson<string[]>(row.file_scope),
    workflow: row.workflow ?? 'standard', reviewHistory: parseJson<RunSummary['reviewHistory']>(row.review_history) ?? [], reviewApproval: parseJson<RunSummary['reviewApproval']>(row.review_approval),
    agentTasks: parseJson<RunSummary['agentTasks']>(row.agent_tasks) ?? [], executionPolicy: parseJson<RunSummary['executionPolicy']>(row.execution_policy),
    id: row.id, title: row.title, objective: row.objective, workspace: row.workspace,
    status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
    executionWorkspace: row.execution_workspace ?? undefined,
    branch: row.branch ?? undefined, baseCommit: row.base_commit ?? undefined,
    isolated: Boolean(row.isolated), resolution: row.resolution ?? 'open', deliveryEvidence: parseJson<RunSummary['deliveryEvidence']>(row.delivery_evidence),
    plan: row.plan ?? undefined, result: row.result ?? undefined,
    review: row.review ?? undefined, error: row.error ?? undefined, failure: parseJson<RunSummary['failure']>(row.failure)
    , contract: parseJson<ExecutionContract>(row.contract), implementationReport: parseJson<ImplementationReport>(row.implementation_report),
    reviewDecision: parseJson<ReviewDecision>(row.review_decision), verification: parseJson<VerificationReport>(row.verification),
    checkpointPhase: row.checkpoint_phase ?? undefined, pauseReason: row.pause_reason ?? undefined, additionalInstructions: row.additional_instructions ?? undefined, reviewAttempt: row.review_attempt ?? 0, usageTokens:row.usage_tokens??0,costUsd:row.cost_usd??0,stageMetrics:parseJson<RunStageMetric[]>(row.stage_metrics) ?? []
  }
}

function mapGoal(row: GoalRow): GoalSummary { return { id:row.id,title:row.title,objective:row.objective,workspace:row.workspace,successCriteria:parseJson<string[]>(row.success_criteria) ?? [],constraints:parseJson<string[]>(row.constraints_json) ?? [],status:row.status,priority:row.priority,timeBudgetSeconds:row.time_budget_seconds ?? undefined,tokenBudget:row.token_budget??undefined,costBudgetUsd:row.cost_budget_usd??undefined,tokensUsed:0,costUsedUsd:0,maxIterations:row.max_iterations,iteration:row.iteration,currentTaskId:row.current_task_id ?? undefined,workspaceFingerprint:row.workspace_fingerprint ?? undefined,terminalReason:row.terminal_reason ?? undefined,createdAt:row.created_at,updatedAt:row.updated_at } }
function mapGoalTask(row: GoalTaskRow): GoalTask { return { id:row.id,goalId:row.goal_id,title:row.title,objective:row.objective,status:row.status,dependencies:parseJson<string[]>(row.dependencies) ?? [],order:row.order_index,attempt:row.attempt,maxAttempts:row.max_attempts,runId:row.run_id ?? undefined,runHistoryIds:parseJson<string[]>(row.run_history)??[],evidence:parseJson<GoalEvidence>(row.evidence),createdAt:row.created_at,updatedAt:row.updated_at } }

function parseJson<T>(value?: string): T | undefined { if (!value) return undefined; try { return JSON.parse(value) as T } catch { return undefined } }

function mapMemory(row: MemoryRow): MemoryEntry {
  return { version: row.version ?? 1, id: row.id, workspace: row.workspace, kind: row.kind, title: row.title, content: row.content,
    status: row.status, confidence: row.confidence, sourceRunId: row.source_run_id ?? undefined,
    sourceCommit: row.source_commit ?? undefined, sourceRef: row.source_ref ?? undefined,
    supersedesId: row.supersedes_id ?? undefined, sourceFiles: parseJson<string[]>(row.source_files) ?? [], createdAt: row.created_at, updatedAt: row.updated_at,
    validUntil: row.valid_until ?? undefined, usageCount: row.usage_count }
}
