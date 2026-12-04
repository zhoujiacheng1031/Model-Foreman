import { preferredModels, connectorEnabled } from '../../shared/connector-preferences'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronRight, Clock3, Copy, ExternalLink, LoaderCircle, RefreshCw, ShieldCheck } from 'lucide-react'
import type { AgentEnvironment, AppSettings, ExecutorCapability, ExecutorKind, ModelRuntimeStatus } from '../../shared/contracts'
import { executorLabel, usesNativeEffort } from '../../shared/executors'
import { connectorLoginGuide } from '../../shared/connector-login'
import { ExecutorLogo } from './executor-picker'
import { customModelIsComplete } from './model-capabilities'
import { executorReadiness } from './runtime-readiness'
import { connectionKey, connectionVerified, finishOnboarding, nativeConnectionReady, initialConnection, onboardingConnectors, suggestedConnector } from './onboarding-state'
import { ThemeSwitcher, type Theme } from './theme'
import './onboarding.css'
import { ConnectorMaintenancePanel } from './connector-maintenance'
import { ForemanBrand } from './foreman-brand'

export function Onboarding({ settings, capabilities, environment, scanning, scanError, onRefresh, onFinish, theme, onTheme, themeSaved }: {
  settings: AppSettings; capabilities: ExecutorCapability[]; environment: AgentEnvironment; scanning: boolean; scanError: string
  onRefresh: () => Promise<void>; onFinish: (settings: AppSettings, advanced?: boolean) => Promise<void>
  theme: Theme; onTheme: (theme: Theme) => void; themeSaved: boolean
}) {
  const [kind, setKind] = useState(() => suggestedConnector(settings, capabilities))
  const [modelId, setModelId] = useState('')
  const [effortValue, setEffortValue] = useState('')
  const [step, setStep] = useState(0)
  const [action, setAction] = useState('')
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [checks, setChecks] = useState<Record<string, ModelRuntimeStatus>>({})
  const [applyConnection, setApplyConnection] = useState(settings.onboarding?.status === 'pending')
  const userSelected = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (!userSelected.current) setKind(suggestedConnector(settings, capabilities)) }, [capabilities, settings])
  useEffect(() => { heading.current?.focus() }, [step])

  const initial = initialConnection(settings, kind)
  const models = preferredModels(settings,kind,settings.models[kind] ?? []).filter(model => kind !== 'custom' || customModelIsComplete(model))
  const model = models.find(model => model.id === modelId) ?? models.find(model => model.id === initial.model)
  const effort = usesNativeEffort(kind) ? 'default' : kind === 'custom' ? 'medium'
    : model?.efforts.find(effort => effort === effortValue) ?? model?.efforts.find(effort => effort === initial.effort) ?? model?.efforts[0] ?? 'medium'
  const choice = { executor: kind, model: model?.id ?? '', effort }
  const key = connectionKey(choice), result = checks[key], verified = connectionVerified(choice, result)
  const ready=verified||!result&&nativeConnectionReady(settings,choice,capabilities)
  const capability = capabilities.find(item => item.kind === kind)
  const installed = kind === 'custom' ? models.length > 0 : Boolean(capability?.installed)
  const desktop = environment.desktops.find(item => item.kind === kind)
  const guide = kind === 'custom' ? null : connectorLoginGuide(kind)
  const pending = Boolean(action) || scanning
  const authenticationFailed=!!result&&!result.available&&result.category==='authentication'
  const accountReady=installed&&(capability?.authenticated===true||verified)&&!authenticationFailed
  const choose = (next: ExecutorKind) => { userSelected.current = true; setKind(next); setModelId(''); setEffortValue(''); setError(''); setFeedback('') }
  const run = async (name: string, operation: () => Promise<void>) => {
    setAction(name); setError(''); setFeedback('')
    try { await operation() }
    catch (error) {
      let message = error instanceof Error ? error.message : '操作未完成，请重试。'
      for (const item of settings.models.custom) if (item.apiKey) message = message.replaceAll(item.apiKey, '••••')
      setError(message.replace(/^Error invoking remote method '[^']+': Error:\s*/i, '').slice(0, 600))
    }
    finally { setAction('') }
  }
  const refresh = () => run('refresh', async () => { setChecks({}); await onRefresh() })
  const check = () => run('check', async () => {
    setChecks(current => { const next = { ...current }; delete next[key]; return next })
    await onRefresh()
    const status = kind === 'custom' && model
      ? await window.foreman.probeCustomModel(model, settings.workspace)
      : await window.foreman.probeModel(kind, choice.model, choice.effort, settings.workspace, true)
    setChecks(current => ({ ...current, [key]: status }))
  })
  const finish = (skipped = false, advanced = false) => run('save', () => onFinish(finishOnboarding(settings, choice, result, applyConnection, skipped, capabilities), advanced))
  const primaryClients=onboardingConnectors.filter(item=>item==='codex'||item==='antigravity'||capabilities.some(cap=>cap.kind===item&&cap.installed))
  const moreClients=onboardingConnectors.filter(item=>!primaryClients.includes(item))
  const clientButton=(item:ExecutorKind)=>{
    const readiness=executorReadiness(item,capabilities),passed=Object.values(checks).some(check=>check.kind===item&&check.available)
    return <button key={item} aria-label={`连接 ${executorLabel(item)}`} aria-pressed={kind===item} disabled={pending||!connectorEnabled(settings,item)} onClick={()=>choose(item)}><ExecutorLogo kind={item}/><span><b>{executorLabel(item)}</b><small>{passed?'连接已验证':scanning?'检测中…':readiness.label}</small></span>{passed?<CheckCircle2 size={15} className="onboarding-connected"/>:kind===item?<ChevronRight size={14}/>:null}</button>
  }
  return <div className="onboarding-shell">
    <header className="onboarding-titlebar"><ForemanBrand name="Model Foreman" compact /><ThemeSwitcher theme={theme} onChange={onTheme} saved={themeSaved}/></header>
    <main className="onboarding-main">
      <header className="onboarding-intro"><span className="onboarding-eyebrow">开始使用 Foreman</span><h1 ref={heading} tabIndex={-1}>{step === 0 ? '先连接你的 AI 客户端' : '准备好开始协作了'}</h1><p>{step === 0 ? '检测这台电脑上的客户端，连接原生账号并发现可用模型。连接一个即可开始，其他连接可随时添加。' : '选择是否将当前连接用于主助手和任务分工。'}</p></header>
      <ol className="onboarding-steps" aria-label="初始设置进度">{['连接客户端', '确认默认配置'].map((label, index) => <li key={label} aria-current={step === index ? 'step' : undefined} className={index < step ? 'done' : ''}><i>{index < step ? <Check size={12}/> : index + 1}</i>{label}</li>)}</ol>
      {step === 0 ? <div className="onboarding-connections">
        <aside className="onboarding-client-list" aria-label="可连接的客户端"><div className="onboarding-list-heading"><span>客户端</span><button disabled={pending} aria-label="重新检测客户端" onClick={() => void refresh()}>{action === 'refresh' || scanning ? <LoaderCircle className="spin" size={14}/> : <RefreshCw size={14}/>}</button></div>
          {primaryClients.map(clientButton)}
          {!!moreClients.length&&<details className="onboarding-more-clients" open={moreClients.includes(kind)?true:undefined}><summary>添加其他客户端 <ChevronRight size={14}/></summary>{moreClients.map(clientButton)}</details>}
        </aside>
        <section className="onboarding-connection" aria-label={`${executorLabel(kind)}连接引导`} aria-busy={pending}>
          <header><ExecutorLogo kind={kind}/><div><h2>{executorLabel(kind)}</h2><p>{kind === 'custom' ? '使用你自己的模型 API。' : usesNativeEffort(kind) ? '沿用此客户端当前的模型与原生配置。' : '沿用原生客户端的登录账号，选择要使用的模型。'}</p></div><span className={`onboarding-state${verified||!authenticationFailed&&executorReadiness(kind,capabilities).state==='available' ? ' ready' : ''}`}>{verified ? '连接通过' : result&&!result.available ? '验证未通过' : scanning ? '检测中' : kind === 'custom' ? models.length ? '待验证' : '待配置' : executorReadiness(kind, capabilities).label}</span></header>
          {scanError && <p className="onboarding-feedback error" role="alert">{scanError}</p>}
          {kind !== 'custom' && <>
            {accountReady&&<div className={`onboarding-native-ready${!verified&&capability?.connection?.state==='error'?' pending':''}`}><CheckCircle2 size={20}/><div><b>{verified?'模型连接已验证':capability?.connection?.state==='error'?'账号已识别，连接待重试':'原生账号已连接'}</b><p>{capability?.connection?.accountLabel??executorLabel(kind)} · {capability?.version}{capability?.connection?.models.length?` · 发现 ${capability.connection.models.length} 个模型`:''}</p><small>{verified?'可以继续确认默认分工。':capability?.connection?.state==='error'?capability.connection.message:'账号与模型目录已就绪，可直接继续；实际调用会在任务开始时预检。'}</small></div></div>}
            <details className="onboarding-account-details" open={!accountReady?true:undefined}><summary>账号与安装信息</summary>
            <div className="onboarding-setup-row"><i>{installed ? <Check size={14}/> : '1'}</i><div><h3>{installed ? '已找到客户端' : scanning ? '正在查找客户端…' : '安装客户端'}</h3><p>{installed ? capability?.version || '安装已检测到，可以继续登录。' : '按官方说明安装后，返回这里重新检测。'}</p>{kind === 'antigravity' && <small>需要 Antigravity Agent CLI（agy）；桌面启动命令不能替代它。</small>}{kind === 'cursor' && <small>需要 Cursor Agent CLI（agent 或 cursor-agent）。</small>}</div><button className="quiet-button" disabled={pending} onClick={() => void run('install', () => window.foreman.openConnectorInstallHelp(kind))}><ExternalLink size={13}/>安装说明</button></div>
            <div className="onboarding-setup-row"><i>{accountReady ? <Check size={14}/> : '2'}</i><div><h3>{verified ? '连接认证已验证' : accountReady ? '账号已登录' : '登录账号'}</h3><p>{verified ? '当前账号已通过所选模型的调用验证。' : accountReady ? '可继续配置默认模型，也可按需发送一次调用验证。' : '打开原生登录入口，按终端或浏览器提示完成认证。'}</p>{guide?.route === 'terminal' && !accountReady && <div className="onboarding-command"><code>{guide.command}</code><button className="quiet-button" disabled={pending} aria-label="复制登录命令" onClick={() => void run('copy', async () => { await window.foreman.copyConnectorLoginCommand(kind); setFeedback('登录命令已复制。') })}><Copy size={12}/></button></div>}</div><button className="quiet-button" disabled={pending || !(guide?.route === 'desktop' ? desktop?.installed : installed)} onClick={() => void run('login', async () => { setChecks({}); const value = await window.foreman.loginConnector(kind, settings.workspace); if (!value.opened) throw new Error(value.message); setFeedback(value.message) })}>{action === 'login' ? <LoaderCircle className="spin" size={13}/> : <ExternalLink size={13}/>}{accountReady?'账号设置':'打开登录'}</button></div>
            </details>
          </>}
          {kind === 'custom' && !models.length ? <div className="onboarding-api-empty"><h3>先添加 API 连接</h3><p>在连接器设置中填写接口地址、API Key 和模型名称，并完成检测。</p><button className="quiet-button" disabled={pending} onClick={() => void finish(true, true)}>配置自定义 API<ArrowRight size={14}/></button></div> : <div className="onboarding-model-setup"><div className="onboarding-model-heading"><span>选择默认模型</span><small>调用验证可选，会发送一次请求并产生用量。</small></div><div className="onboarding-model-fields"><label><span>模型</span><select aria-label="引导模型" value={choice.model} disabled={pending} onChange={event => { setModelId(event.target.value); setEffortValue(''); setError(''); setFeedback('') }}>{models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}</select></label>{!usesNativeEffort(kind) && kind !== 'custom' && <label><span>推理强度</span><select aria-label="引导推理强度" value={effort} disabled={pending} onChange={event => { setEffortValue(event.target.value); setError(''); setFeedback('') }}>{model?.efforts.map(effort => <option key={effort} value={effort}>{effort}</option>)}</select></label>}<button className="primary" disabled={pending || !installed || !choice.model} onClick={() => void check()}>{action === 'check' ? <LoaderCircle className="spin" size={14}/> : <ShieldCheck size={14}/>}验证连接</button></div>{result && <p className={`onboarding-feedback ${verified ? 'success' : 'error'}`} role={verified ? 'status' : 'alert'}>{verified ? <CheckCircle2 size={15}/> : null}{result.message}</p>}</div>}
          {feedback && <p className="onboarding-feedback" role="status">{feedback}</p>}
          {error && <p className="onboarding-feedback error" role="alert">{error}</p>}
          {kind !== 'custom' && <details className="onboarding-maintenance"><summary>安装、更新与诊断</summary><ConnectorMaintenancePanel key={kind} kind={kind} workspace={settings.workspace} capability={capability} onRefresh={async()=>{setChecks({});await onRefresh()}} onInvalidate={()=>setChecks({})} compact/></details>}
          <div className="onboarding-connection-footer"><span>{verified ? '连接已验证，可继续确认默认配置。' : capability?.connection?.state==='error' ? '可重新检测客户端，或验证已保存的模型连接。' : ready ? '原生连接已就绪，可直接继续；调用验证为可选操作。' : accountReady ? '请选择客户端发现的模型，或按需验证模型调用。' : '完成登录后，返回点击“验证连接”。'}</span><button className="quiet-button" disabled={pending} onClick={() => void refresh()}><RefreshCw size={13}/>重新检测</button></div>
        </section>
      </div> : <section className="onboarding-confirm" aria-label="确认默认配置"><div className="onboarding-confirm-connection"><span><ExecutorLogo kind={kind}/></span><div><small>{verified?'已验证的连接':'原生账号与模型已就绪'}</small><h2>{executorLabel(kind)}</h2><p>{model?.label} · {effort === 'default' ? '沿用原生配置' : effort}</p></div><CheckCircle2 size={24}/></div><label className="onboarding-default-choice"><input type="checkbox" checked={applyConnection} disabled={pending} onChange={event => setApplyConnection(event.target.checked)}/><span><b>将此连接用于默认分工</b><small>主助手、规划、执行与审核使用此模型，先以串行方式运行。</small></span></label>{!applyConnection && <p className="onboarding-preserve-note">继续使用设置中的现有角色分工。</p>}<div className="onboarding-next-steps"><h3>进入工作区后</h3><p>添加或打开一个项目，在主对话中描述目标。任务将在隔离工作区执行，规划、审核和交付遵循你的批准设置。</p><p>在“设置 → 角色与流程”中，可让不同客户端分工协作。</p></div>{error && <p className="onboarding-feedback error" role="alert">{error}</p>}</section>}
      <footer className="onboarding-footer"><button className="quiet-button onboarding-skip" disabled={Boolean(action)} onClick={() => void finish(true)}><Clock3 size={14}/>稍后配置</button><span>{step === 0 ? '可在“设置 → 连接器”中继续配置。' : '连接和默认配置会保存在这台电脑上。'}</span><div>{step === 1 && <button className="quiet-button" disabled={pending} onClick={() => { setStep(0); setError('') }}><ArrowLeft size={14}/>上一步</button>}<button className="primary" disabled={pending || !ready} onClick={() => step === 0 ? setStep(1) : void finish()}>{action === 'save' ? <LoaderCircle className="spin" size={14}/> : null}{step === 0 ? '下一步' : '进入工作区'}<ArrowRight size={14}/></button></div></footer>
    </main>
  </div>
}
