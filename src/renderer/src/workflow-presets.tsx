import { useEffect, useState } from 'react'
import { Save, Trash2 } from 'lucide-react'
import type { AppSettings } from '../../shared/contracts'
import { applyWorkflowPreset, deleteWorkflowPreset, saveWorkflowPreset, workflowPresetState } from '../../shared/workflow-presets'

export function WorkflowPresetPicker({ settings, disabled, onSelect }: { settings: AppSettings; disabled?: boolean; onSelect: (id: string) => void }) {
  const { preset, modified } = workflowPresetState(settings)
  return <select aria-label="协作组合" title="用于接下来创建的任务；主助手模型单独选择" value={preset?.id ?? ''} disabled={disabled} onChange={event => onSelect(event.target.value)}>
    <option value="" disabled>自定义组合</option>
    {(settings.workflowPresets ?? []).map(item => <option key={item.id} value={item.id}>{item.name}{item.id === preset?.id && modified ? ' · 有修改' : ''}</option>)}
  </select>
}

export function WorkflowPresetManager({ settings, onChange, notice }: { settings: AppSettings; onChange: (settings: AppSettings) => void; notice: string }) {
  const { preset, modified } = workflowPresetState(settings)
  const [name, setName] = useState(preset?.name ?? '')
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  useEffect(() => { setName(preset?.name ?? ''); setError(''); setFeedback('') }, [preset?.id])
  const save = (asNew: boolean) => {
    try {
      onChange(saveWorkflowPreset(settings, asNew || !preset ? crypto.randomUUID() : preset.id, name))
      setError(''); setFeedback('组合已更新，正在保存到本机…')
    } catch (value) { setError(value instanceof Error ? value.message : String(value)); setFeedback('') }
  }
  return <section className="workflow-presets" aria-label="协作组合管理">
    <header><div><h3>协作组合</h3><p>按任务保存不同的规划、执行、审核和并行成员配置，每个角色都可选择不同的客户端与模型。</p></div><span className="auto-save-status" role="status">{notice || (modified ? '当前组合有修改' : preset ? '已载入组合' : '当前为自定义组合')}</span></header>
    <div className="workflow-preset-controls">
      <label><span>切换已保存组合</span><WorkflowPresetPicker settings={settings} onSelect={id => { onChange(applyWorkflowPreset(settings, id)); setError(''); setFeedback('') }} /></label>
      <label><span>组合名称</span><input aria-label="组合名称" maxLength={80} placeholder="为这套分工命名" value={name} onChange={event => { setName(event.target.value); setFeedback('') }} /></label>
      <div className="workflow-preset-actions"><button className="quiet-button accent-button" disabled={!name.trim()} onClick={() => save(false)}><Save size={14} />{preset ? '更新组合' : '保存组合'}</button>{preset && <><button className="quiet-button" disabled={!name.trim()} onClick={() => save(true)}>另存组合</button><button className="danger-button" aria-label="删除此协作组合" onClick={() => { onChange(deleteWorkflowPreset(settings, preset.id)); setFeedback('已删除保存的组合，当前角色配置保留') }}><Trash2 size={14} /></button></>}</div>
    </div>
    {error && <p role="alert">{error}</p>}{feedback && <p role="status">{notice === '已自动保存' ? '协作组合已保存到本机' : notice || feedback}</p>}
    <p className="workflow-preset-scope">切换对后续新建任务生效；已启动任务保留原角色配置。主助手模型单独选择，验证命令与审批规则在对应设置中管理。</p>
    <details><summary>账号与订阅如何使用</summary><p>CLI 连接沿用对应原生客户端当前登录的账号与订阅；此处保存客户端和模型分工，不保存或切换 CLI 登录账号。自定义 API 可分别配置多个连接。保存组合不会验证额度与模型权限，任务开始前会实际预检。</p></details>
  </section>
}
