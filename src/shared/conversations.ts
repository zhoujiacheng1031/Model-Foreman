import type { RoleConfig, RunCommand, RunSummary, GoalInput, GoalDetail, GoalCommand, GitHubDeliveryStatus, GitHubFollowup, RepositoryInspection, DeliveryGuide, DeliveryGuideAction } from './contracts'

export type ConversationTurnStatus = 'thinking' | 'delegating' | 'completed' | 'failed' | 'interrupted'
export interface Conversation {
  id: string; workspace: string; title: string; model: RoleConfig; createdAt: string; updatedAt: string
  policy?: ConversationPolicy; policyVersion?: number
  sources?: ConversationSource[]
  sourceVersion?: number
  renamedAt?: string; pinnedAt?: string; archivedAt?: string; deletedAt?: string; managementVersion?: number
  importSource?: {provider:import('./connector-import').HistoryProvider;sessionId:string;importedAt:string}
}
export type ConversationListScope = 'active' | 'archived' | 'deleted'
export type ConversationManagementCommand = { type: 'rename'; title: string } | { type: 'pin'; pinned: boolean } | { type: 'archive'; archived: boolean } | { type: 'delete' } | { type: 'restore' }
export interface ConversationSource { id: string; name: string; path: string; kind: 'text' | 'image' | 'file'; mime?: string; bytes: number; sha256: string; addedAt: string; excerpt?: string; excerptTruncated?: boolean }
export interface ConversationSourcePreview { source: ConversationSource; text?: string; dataUrl?: string; truncated?: boolean }
export interface ConversationPolicy { maxConcurrentRuns: number; maxTasks: number; maxModelCalls: number; tokenBudget?: number; costBudgetUsd?: number }
export interface ConversationUsage { modelCalls: number; activeCalls: number; tokens: number; costUsd: number; unknownTokenCalls: number; unknownCostCalls: number; tasks: number; blockedReason?: string }
export interface ConversationJob { id: string; conversationId: string; turnId: string; runId: string; files: string[]; workerId: string; state: 'waiting' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'; createdAt: string; message?: string }
export interface ConversationWorker { id: string; label: string; config: RoleConfig }
export interface ConversationSummaryEntry { turnId: string; user: string; assistant: string; assistantTruncated: boolean; runIds: string[]; intervention?: ConversationIntervention; clarification?:ConversationTurn['clarification'];instructions?:{state:ConversationInstructionProposal['state'];titles:string[];detailsTruncated:true};sources?: Array<Pick<ConversationSource,'id'|'name'|'path'|'kind'|'sha256'>> }
export interface ConversationSummary { id: string; conversationId: string; sourceHash: string; createdAt: string; entries: ConversationSummaryEntry[]; originalChars: number; summaryChars: number }
export interface ConversationCall { id: string; conversationId: string; runId: string; state: 'running' | 'completed' | 'failed' | 'interrupted'; startedAt: string; usage?: ConversationTurn['usage'] }
export interface ConversationBatchTask { title: string; objective: string; workflow: import('./contracts').TaskWorkflow; files: string[]; workerId?: string }
export interface ConversationInstructionProposal {
  kind:'single'|'batch';state:'pending'|'approved'|'dismissed'|'superseded'|'clarifying';tasks:ConversationBatchTask[]
  roles:Record<import('./contracts').RoleKey,RoleConfig>;execution?:import('./contracts').AppSettings['execution']
  settingsHash:string;sourceVersion:number
}
export type ConversationInstructionCommand = {type:'approve';turnId:string;version:number;tasks:Array<Pick<ConversationBatchTask,'title'|'objective'|'workflow'>>}|{type:'clarify';turnId:string;version:number;tasks:Array<Pick<ConversationBatchTask,'title'|'objective'|'workflow'>>}|{type:'dismiss';turnId:string;version:number}
export interface ConversationTurn {
  id: string; conversationId: string; requestId: string; text: string; mode: 'auto' | 'discuss'
  status: ConversationTurnStatus; response?: string; error?: string; runId?: string
  runIds?: string[]
  goalProposal?: { input: Omit<GoalInput, 'workspace'>; state: 'pending' | 'approved' | 'dismissed'; goalId?: string }
  clarification?:{questions:string[]};instructionProposal?:ConversationInstructionProposal
  suggestedDeliveryRunId?: string
  targetRunId?: string; version?: number; partialResponse?: string; intervention?: ConversationIntervention
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number }
  sources?: ConversationSource[]
  model: RoleConfig; createdAt: string; updatedAt: string
}
export interface ConversationDetail {
  conversation: Conversation; turns: ConversationTurn[]; runs: RunSummary[]; revisions: Record<string, string>
  jobs?: ConversationJob[]; usage?: ConversationUsage; workers?: ConversationWorker[]; summary?: ConversationSummary
  linkedRunIds?: string[]
}
export interface ConversationLink { kind: 'run' | 'goal' | 'followup'; resourceId: string; conversationId: string; createdAt: string }
export interface ConversationGitHubSnapshot { enabled: boolean; repository?: RepositoryInspection; delivery?: GitHubDeliveryStatus; checkedAt?: string; error?: string }
export interface ConversationActivityEvent { id: string; key: string; kind: 'goal' | 'run' | 'github'; message: string; at: string; resourceId?: string }
export interface ConversationActivities { goals: Array<GoalDetail & { revision: string }>; github: ConversationGitHubSnapshot; followup?: GitHubFollowup | null; events: ConversationActivityEvent[]; candidates: { runs: RunSummary[]; goals: GoalDetail[] } }
export type ConversationActivityCommand = { type: 'attach_run'; runId: string } | { type: 'attach_goal'; goalId: string } | { type: 'approve_goal' | 'dismiss_goal'; turnId: string }
  | { type: 'goal_command'; goalId: string; revision: string; command: Extract<GoalCommand, 'pause' | 'resume'> }
  | { type: 'refresh_github' | 'stop_github' | 'stop_followup' } | { type: 'start_followup'; maxAttempts: number }
export interface ConversationDeliveryPreview { id: string; runId: string; guide: DeliveryGuide; expiresAt: string; confirmationPhrase: string }
export interface ConversationIntervention {
  type: 'pause_task' | 'resume_task' | 'update_task'; runId: string; instructions?: string
  status: 'received' | 'waiting' | 'applied' | 'blocked'; message: string; appliedAt?: string
}
export interface ConversationStreamEvent { conversationId: string; turnId: string; text: string; version: number }
export interface ConversationMessageInput { conversationId: string; requestId: string; text: string; mode: 'auto' | 'discuss'; targetRunId?: string }
export interface ConversationRunAction { conversationId: string; runId: string; revision: string; command: RunCommand }
export interface ConversationBridge {
  chooseConversationSources(id: string): Promise<ConversationDetail>
  removeConversationSource(id: string, sourceId: string): Promise<ConversationDetail>
  previewConversationSource(id: string, sourceId: string): Promise<ConversationSourcePreview>
  listConversations(workspace: string, scope?: ConversationListScope): Promise<Conversation[]>
  manageConversation(id: string, command: ConversationManagementCommand): Promise<Conversation>
  createConversation(workspace: string): Promise<ConversationDetail>
  getConversation(id: string): Promise<ConversationDetail>
  setConversationModel(id: string, model: RoleConfig): Promise<ConversationDetail>
  sendConversationMessage(input: ConversationMessageInput): Promise<ConversationDetail>
  stopConversationReply(id: string): Promise<ConversationDetail>
  commandConversationRun(input: ConversationRunAction): Promise<ConversationDetail>
  commandConversationInstructions(id:string,command:ConversationInstructionCommand):Promise<ConversationDetail>
  onConversationStream?(listener: (event: ConversationStreamEvent) => void): () => void
  setConversationPolicy?(id: string, policy: ConversationPolicy, expectedVersion: number): Promise<ConversationDetail>
  getConversationActivities?(id: string): Promise<ConversationActivities>
  commandConversationActivity?(id: string, command: ConversationActivityCommand): Promise<ConversationActivities>
  previewConversationDelivery?(id: string, runId: string): Promise<ConversationDeliveryPreview>
  executeConversationDelivery?(id: string, previewId: string, action: DeliveryGuideAction, confirmation: string): Promise<ConversationDeliveryPreview | null>
  continueRunConversation?(runId:string):Promise<ConversationDetail>
}
