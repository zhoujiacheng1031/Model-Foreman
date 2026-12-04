import { z } from 'zod'
import { additionalCliKinds, usesNativeEffort } from '../shared/executors'

export const roleSchema = z.object({
  executor: z.enum(['codex', 'claude', 'zcode', ...additionalCliKinds, 'custom']),
  model: z.string().trim().min(1, '模型 ID 不能为空'),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'default']),
  prompt: z.string().trim().min(1, '角色提示词不能为空').max(30_000, '角色提示词过长'),
  skillMode: z.enum(['auto', 'explicit']),
  skills: z.array(z.string().trim().min(2).max(160)).max(24)
}).superRefine((role, ctx) => {
  if (role.executor === 'zcode') {
    if (role.model !== 'native-default' || role.effort !== 'default') ctx.addIssue({ code: 'custom', message: 'ZCode 使用当前原生模型与默认推理设置', path: ['model'] })
  } else if (usesNativeEffort(role.executor)) {
    if (role.effort !== 'default') ctx.addIssue({ code:'custom',message:'此连接器沿用原生推理设置',path:['effort'] })
  } else if (role.effort === 'default') ctx.addIssue({ code: 'custom', message: '此执行器需要选择明确的推理强度', path: ['effort'] })
})
const modelDefinitionSchema = () => z.object({ id: z.string().trim().min(1).max(160), label: z.string().trim().min(1).max(160),
  efforts: z.array(z.enum(['low', 'medium', 'high', 'xhigh', 'max'])).min(1), source: z.enum(['builtin', 'custom', 'discovered']) })
const nativeModelSchema = () => modelDefinitionSchema().extend({ efforts:z.tuple([z.literal('default')]) })
const rolesSchema = z.object({ planner: roleSchema, implementer: roleSchema, reviewer: roleSchema })
const executionSchema = z.object({ maxParallelAgents: z.number().int().min(1).max(4), agents: z.array(roleSchema).max(4) })
const workflowPresetsSchema = z.array(z.object({ id: z.string().trim().min(1).max(80), name: z.string().trim().min(1).max(80), roles: rolesSchema, execution: executionSchema })).max(32).superRefine((presets, ctx) => {
  if (new Set(presets.map(item => item.id)).size !== presets.length || new Set(presets.map(item => item.name)).size !== presets.length) ctx.addIssue({ code: 'custom', message: '协作组合的标识与名称不能重复' })
})
export const customModelDefinitionSchema = modelDefinitionSchema().extend({
  protocol: z.enum(['openai-responses', 'anthropic-messages']),
  baseUrl: z.string().trim().url('请输入有效的 API URL'),
  apiKey: z.string().trim().min(1, 'API Key 不能为空').max(1000),
  remoteModel: z.string().trim().min(1, '模型名称不能为空').max(200)
})

export const appSettingsSchema = z.object({
  workspace: z.string().trim().min(1, '工作目录不能为空'),
  connectorHealthInterval:z.number().int().min(0).max(3600).optional(),
  connectors:z.partialRecord(z.enum(['codex','claude','zcode',...additionalCliKinds,'custom']),z.object({
    enabled:z.boolean(),added:z.boolean().optional(),label:z.string().trim().max(80).optional(),color:z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    binaryPath:z.string().trim().max(1000).refine(value=>!value||/^(\/|[a-zA-Z]:[\\/])/.test(value),'执行文件必须使用绝对路径').optional(),
    homePath:z.string().trim().max(1000).refine(value=>!value||/^(\/|[a-zA-Z]:[\\/])/.test(value),'配置目录必须使用绝对路径').optional(),
    launchArgs:z.array(z.string().max(2000).refine(value=>!/(--listen|dangerously|sandbox|approval|trust)/i.test(value),'启动参数不能修改连接监听与审批保护')).max(24).optional(),
    environment:z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),z.string().max(8000)).refine(value=>Object.keys(value).length<=40,'最多配置 40 个环境变量').optional(),
    hiddenModels:z.array(z.string().max(160)).max(80).optional(),favoriteModels:z.array(z.string().max(160)).max(80).optional(),modelOrder:z.array(z.string().max(160)).max(80).optional()
  })).optional(),
  onboarding: z.object({ version: z.literal(1), status: z.enum(['pending', 'completed', 'skipped']), completedAt: z.string().datetime().optional(), primaryConnector: z.enum(['codex', 'claude', 'zcode', ...additionalCliKinds, 'custom']).optional() }).optional(),
  workflowPresets: workflowPresetsSchema.optional(),
  activeWorkflowPresetId: z.string().trim().min(1).max(80).optional(),
  execution: executionSchema.optional(),
  maxReviewLoops: z.number().int().min(0).max(8),
  roles: rolesSchema,
  approvals: z.object({
    planner: z.object({ autoApprove: z.boolean(), minConfidence: z.number().min(0).max(1) }),
    reviewer: z.object({ autoApprove: z.boolean(), minConfidence: z.number().min(0).max(1) })
  }),
  models: z.object({ codex: z.array(modelDefinitionSchema()).max(40), claude: z.array(modelDefinitionSchema()).max(40),
    opencode:z.array(nativeModelSchema()).min(1).max(40), gemini:z.array(nativeModelSchema()).min(1).max(40),
    antigravity:z.array(nativeModelSchema()).min(1).max(40), cursor:z.array(nativeModelSchema()).min(1).max(40),
    zcode: z.array(z.object({ id: z.literal('native-default'), label: z.string().trim().min(1).max(160), efforts: z.tuple([z.literal('default')]), source: z.literal('builtin') })).length(1),
    custom: z.array(customModelDefinitionSchema).max(24) }),
  memory: z.object({
    enabled: z.boolean(), provider: z.enum(['local', 'tencentdb']),
    maxItems: z.number().int().min(1).max(20), maxChars: z.number().int().min(500).max(30_000), requireApproval: z.boolean(),
    tencentdb: z.object({ endpoint: z.string().trim().url(), serviceId: z.string().trim().min(1), teamId: z.string(), agentId: z.string(), userId: z.string(),
      gatewayTokenEnv: z.string().trim().min(1), userKeyEnv: z.string().trim().min(1) })
  }),
  verification: z.object({ enabled: z.boolean(), commands: z.array(z.string().trim().min(1)).max(12),
    timeoutSeconds: z.number().int().min(10).max(3600), stopOnFailure: z.boolean() })
})

export const taskInputSchema = z.object({
  title: z.string().trim().min(1, '任务标题不能为空').max(120, '任务标题过长'),
  objective: z.string().trim().min(3, '任务目标至少需要 3 个字符').max(30_000, '任务目标过长'),
  workspace: z.string().trim().min(1, '工作目录不能为空'),
  workflow: z.enum(['quick', 'standard', 'strict']).default('standard')
})

export const branchSwitchSchema = z.object({ workspace: z.string().trim().min(1), branch: z.string().trim().min(1).max(255), expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/), expectedBranch: z.string().min(1).max(255) })

export const goalInputSchema = z.object({
  title: z.string().trim().min(1).max(160), objective: z.string().trim().min(1).max(20000), workspace: z.string().trim().min(1),
  successCriteria: z.array(z.string().trim().min(1).max(2000)).min(1).max(24), constraints: z.array(z.string().trim().min(1).max(2000)).max(24),
  priority: z.number().int().min(0).max(100), timeBudgetSeconds: z.number().int().min(60).max(2_592_000).optional(),
  tokenBudget: z.number().int().min(1000).max(100_000_000).optional(), costBudgetUsd: z.number().min(0.01).max(100_000).optional(),
  maxIterations: z.number().int().min(1).max(100), maxTaskAttempts: z.number().int().min(1).max(8)
})

export const pullRequestInputSchema = z.object({ workspace: z.string().trim().min(1), title: z.string().trim().min(1).max(160), body: z.string().max(20000), baseBranch: z.string().trim().max(200) })

export const memoryCurationSchema = z.object({
  sources: z.array(z.object({ id: z.string().min(1), version: z.number().int().min(1) })).min(1).max(50),
  title: z.string().trim().min(1, '请填写记忆标题').max(160),
  content: z.string().trim().min(1, '请提炼可复用的内容').max(12000),
  applicability: z.string().trim().min(1, '请说明这条记忆适用的条件').max(2000)
})

export function validated<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  throw new Error(result.error.issues[0]?.message ?? '输入无效')
}
