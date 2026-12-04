import { ModelPicker } from './model-picker'
import { ModelEffortSelect } from './model-effort-select'
import { configForModel } from './model-options'
import { preferredModels, connectorEnabled } from '../../shared/connector-preferences'
import { ForemanCat } from './foreman-cat'
import { useEffect, useState } from 'react'
import { agentActivity, agentDisplayStatus, agentElapsed, formatAgentElapsed } from './agent-activity'
import { ExecutorLogo, ExecutorPicker } from './executor-picker'
import { customModelIsComplete } from './model-capabilities'
import { modelLabel, usesNativeEffort, executorLabel } from '../../shared/executors'
import { Brain, ChevronDown, Check, Circle, CirclePlay, X, FileCode2, GitBranch, Layers3, Plus, Trash2 } from 'lucide-react'
import type { AppSettings, ExecutorKind, RoleConfig, RunEvent, RunSummary } from '../../shared/contracts'

export function ParallelSettings({ settings, onChange }: { settings: AppSettings; onChange: (settings: AppSettings) => void }) {
  const policy = settings.execution ?? { maxParallelAgents: 1, agents: [] }
  const agents = policy.agents
  const update = (index: number, patch: Partial<RoleConfig>) => onChange({ ...settings, execution: { ...policy, agents: agents.map((agent, i) => i === index ? { ...agent, ...patch } : agent) } })
  const modelsFor = (kind: ExecutorKind) => preferredModels(settings,kind,settings.models[kind]).filter((model) => kind !== 'custom' || customModelIsComplete(model))
  return <section className="parallel-agents-settings" aria-labelledby="parallel-settings-title">
    <div className="memory-settings-head parallel-section-head"><Layers3 size={18} /><div><b id="parallel-settings-title">并行执行 Agent</b><span>独立步骤分工执行，汇总后统一验证与审核。</span></div><span className="parallel-count">{policy.maxParallelAgents === 1 ? '串行模式' : `最多 ${policy.maxParallelAgents} 个并行`}</span></div>
    <div className="workflow-policy-strip parallel-policy"><div><GitBranch size={16} /><span><b>按依赖与修改范围调度</b><small>配置对新任务生效；返工由主执行角色处理。</small></span></div><label><span>并行上限</span><select aria-label="最大并行 Agent 数" value={policy.maxParallelAgents} onChange={(event) => {
      const maxParallelAgents = Number(event.target.value)
      if (maxParallelAgents < agents.length) return
      onChange({ ...settings, execution: { ...policy, maxParallelAgents } })
    }}>
      {[1, 2, 3, 4].map((count) => <option key={count} value={count} disabled={count < agents.length}>{count === 1 ? '1 · 串行' : `${count} 个`}</option>)}
    </select></label></div>
    <div className="parallel-members-heading"><div><b>执行成员</b><span>{agents.length ? `${agents.length} / ${policy.maxParallelAgents} 个成员 · 按步骤轮流分配` : `最多配置 ${policy.maxParallelAgents} 个成员；未配置时复用主执行角色`}</span></div><button type="button" className="quiet-button accent-button" aria-label="添加执行成员" disabled={agents.length >= policy.maxParallelAgents} title={agents.length >= policy.maxParallelAgents ? '已达到成员上限，提高并行上限后可继续添加' : '添加一个执行成员'} onClick={() => {
      if (agents.length >= policy.maxParallelAgents) return
      onChange({ ...settings, execution: { ...policy, agents: [...agents, structuredClone(settings.roles.implementer)] } })
    }}><Plus size={14} />添加成员</button></div>
    {agents.length > policy.maxParallelAgents ? <p className="parallel-capacity-note attention" role="status">已配置 {agents.length} 个成员，超出当前上限 {policy.maxParallelAgents}。请移除多余成员或提高并行上限；已有配置已保留。</p> : <p className="parallel-capacity-note">成员数量不超过并行上限；降低上限前，请先移除多余成员。实际并发还取决于任务依赖与文件冲突。</p>}
    {agents.length === 0 && <div className="parallel-empty"><ForemanCat size={20} /><div><b>使用主执行角色</b><p>提高并行上限即可让独立步骤同时执行，也可添加成员分别选择模型。</p></div></div>}
    <div className="parallel-agent-grid">{agents.map((agent, index) => <article className="role-card role-implementer parallel-agent-config" key={index}>
      <div className="role-card-head"><span className="role-number">{String(index + 1).padStart(2, '0')}</span><div><small>EXECUTION AGENT</small><h2>执行成员 {index + 1}</h2></div><button type="button" className="parallel-remove" aria-label={`移除 Agent ${index + 1}`} title={`移除执行成员 ${index + 1}`} onClick={() => onChange({ ...settings, execution: { ...policy, agents: agents.filter((_, i) => i !== index) } })}><Trash2 size={15} /></button></div>
      <ExecutorPicker disabledKinds={Object.keys(settings.models).filter(kind=>!connectorEnabled(settings,kind as ExecutorKind)) as ExecutorKind[]} label={`Agent ${index + 1} 执行器`} value={agent.executor} customAvailable={modelsFor('custom').length > 0} onChange={(executor) => {
        const model = modelsFor(executor)[0]
        update(index, { executor, model: model?.id ?? '', effort: model?.efforts[0] ?? 'medium', skills: [], skillMode: 'auto' })
      }} />
      <div className="parallel-member-fields">
      <label><span>模型</span><ModelPicker label={`Agent ${index+1} 模型`} showConnector={false} value={agent} options={modelsFor(agent.executor).map(definition=>({executor:agent.executor,definition}))} onSelect={choice=>update(index,configForModel(agent,choice))}/></label>
      <label><span>推理强度</span><ModelEffortSelect label={`Agent ${index+1} 推理强度`} executor={agent.executor} definition={modelsFor(agent.executor).find(model=>model.id===agent.model)} value={agent.effort} onChange={effort=>update(index,{effort})}/></label></div>
      {usesNativeEffort(agent.executor) && agent.executor !== 'zcode' && <p className="form-hint">使用 {executorLabel(agent.executor)} 原生推理设置与 Skill。</p>}
      {agent.executor === 'zcode' && <p className="form-hint">使用 ZCode 当前模型与原生默认推理设置，自动执行文件编辑和命令。</p>}
      <div className="parallel-member-foot"><GitBranch size={13} /><span>独立工作区 · {agent.skillMode === 'explicit' ? `${agent.skills.length} 个指定 Skill` : 'Skill 自动匹配'}</span></div>
    </article>)}</div>
    {agents.length > 0 && policy.maxParallelAgents === 1 && <p className="parallel-mode-note">当前为串行模式，使用主执行角色。将并行上限调至 2 或以上可启用这些成员。</p>}
  </section>
}

export function AgentTaskPanel({ run, events }: { run: RunSummary; events: RunEvent[] }) {
  const [now, setNow] = useState(Date.now)
  const active = run.status === 'implementing' && Boolean(run.agentTasks?.some(task => task.status === 'running'))
  useEffect(() => { if (!active) return; const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer) }, [active])
  if (!run.agentTasks?.length) return null
  const labels = { pending: '等待执行', running: '正在执行', ready: '等待汇总', integrated: run.resolution === 'merged' ? '已交付' : '已汇总', interrupted: run.status === 'paused' ? '已暂停' : '已中断', failed: '执行失败' }
  const tasks = run.agentTasks.map((task) => ({ ...task, status: agentDisplayStatus(task, run) }))
  const integrated = run.agentTasks.filter((task) => task.status === 'integrated').length
  return <section className="agent-task-panel" aria-label="Agent 工作记忆与执行状态">
    <div className="memory-settings-head parallel-section-head"><Layers3 size={18} /><div><b>执行成员</b><span>{tasks.filter((task) => task.status === 'running').length} 个正在执行</span></div><span className="parallel-count">{integrated} / {run.agentTasks.length} 已汇总</span></div>
    <div className="agent-task-list">{tasks.map((task) => <details className="agent-task-item" key={task.id}><summary><span className="agent-task-icon"><ExecutorLogo kind={task.config.executor} /></span><span className="agent-task-title"><b>{task.title}</b><small>{modelLabel(task.config.model)} · 第 {task.attempt} 次执行</small></span><span className={`agent-task-status status-${task.status}`}><i />{labels[task.status]}</span><span className="agent-task-elapsed">{formatAgentElapsed(agentElapsed(task, run, now))}</span><ChevronDown className="agent-task-chevron" size={15} /><span className="agent-task-preview">{task.error || task.report?.summary || run.contract?.steps.find((step) => step.id === task.stepId)?.description || '展开查看执行记录与上下文。'}</span>{task.files.length > 0 && <span className="agent-task-scopes">{task.files.slice(0, 3).map((file) => <span key={file}><FileCode2 size={16} /><span title={file}>{file.split(/[\\/]/).pop()}</span></span>)}{task.files.length > 3 && <small>另 {task.files.length - 3} 个文件</small>}</span>}<span className="agent-task-activity" role="list" aria-label={`${task.title}的执行记录`}>{agentActivity(task, run, events).map((item, index) => <span key={index} role="listitem" className={item.state} title={item.text}>{item.state === 'recorded' ? <Check size={18} /> : item.state === 'failed' ? <X size={18} /> : item.state === 'active' ? <CirclePlay size={17} /> : <Circle size={16} />}<span>{item.text}</span></span>)}</span></summary>
      <div className="agent-task-body"><dl className="agent-task-metadata"><div><dt>模型与尝试</dt><dd>{modelLabel(task.config.model)} · 第 {task.attempt} 次执行</dd></div><div><dt>依赖步骤</dt><dd>{task.dependencies.join('、') || '无依赖'}</dd></div><div><dt>修改范围</dt><dd>{task.files.join('、') || '工作区独占'}</dd></div><div className="agent-task-workspace"><dt>工作区</dt><dd>{task.workspace ?? '尚未创建'}</dd></div><div><dt>基准提交</dt><dd title={task.baseCommit}>{task.baseCommit?.slice(0, 12) ?? '待确定'}</dd></div><div><dt>产出提交</dt><dd title={task.commit}>{task.commit?.slice(0, 12) ?? '未提交'}</dd></div></dl>
      {task.error && <div className="agent-task-error"><b>执行异常 · 现场已保留</b><pre>{task.error}</pre></div>}
      {task.report && <div className="agent-task-report"><h4><FileCode2 size={14} />执行报告</h4><p>{task.report.summary}</p>{task.report.filesChanged.length > 0 && <div className="agent-file-tags">{task.report.filesChanged.map((file, i) => <span key={`${file}-${i}`}>{file}</span>)}</div>}{task.report.unresolved.length > 0 && <div className="agent-task-error"><b>待解决事项</b><ul>{task.report.unresolved.map((item, i) => <li key={i}>{item}</li>)}</ul></div>}{task.report.commandsRun.length > 0 && <details className="agent-memory-details"><summary>已执行命令 · {task.report.commandsRun.length} 条<ChevronDown size={14} /></summary><pre>{task.report.commandsRun.join('\n')}</pre></details>}</div>}
      {task.memorySnapshot && <details className="agent-memory-details"><summary><span><Brain size={14} />上下文快照</span><small>{task.memorySnapshot.entries.length} 条长期记忆</small><ChevronDown size={14} /></summary><div className="agent-memory-meta"><span>{new Date(task.memorySnapshot.at).toLocaleString('zh-CN')}</span><span>{task.memorySnapshot.id}</span></div><pre>{task.memorySnapshot.text || '本次没有适用记忆'}</pre></details>}
      </div>
    </details>)}</div>
  </section>
}
