import { ArrowUpCircle, ChevronRight, ExternalLink, LoaderCircle, LogIn, Plus } from 'lucide-react'
import type { AppSettings, ExecutorCapability, ExecutorKind, ModelCapabilityScan } from '../../shared/contracts'
import type { ConnectorMaintenance } from '../../shared/connector-maintenance'
import { executorLabel } from '../../shared/executors'
import { connectorNeedsLogin } from '../../shared/connector-login'
import { ExecutorLogo } from './executor-picker'
import { executorReadiness } from './runtime-readiness'
import { onboardingConnectors } from './onboarding-state'
import './connector-overview.css'

export function ConnectorOverview({kind,capabilities,settings,scan,maintenance,feedback,onSelect,onAction,busy}:{kind:ExecutorKind;capabilities:ExecutorCapability[];settings:AppSettings;scan:ModelCapabilityScan|null;maintenance:Partial<Record<ExecutorKind,ConnectorMaintenance>>;feedback:Partial<Record<ExecutorKind,{message?:string;error?:string}>>;onSelect:(kind:ExecutorKind)=>void;onAction:(kind:ExecutorKind,action:'login'|'install'|'manage'|'refresh')=>void;busy:boolean}){
  const installed=onboardingConnectors.filter(item=>item!=='custom'&&capabilities.some(cap=>cap.kind===item&&cap.installed))
  const primary=installed.length?installed:['codex','antigravity'] as ExecutorKind[]
  const other=onboardingConnectors.filter(item=>item!=='custom'&&!primary.includes(item))
  const row=(item:ExecutorKind)=>{
    const capability=capabilities.find(cap=>cap.kind===item),readiness=executorReadiness(item,capabilities),state=maintenance[item]
    const login=capability?.installed&&(capability.authenticated===false||capability.authenticated!==true&&connectorNeedsLogin(item,scan))
    const action=!capability?'refresh':!capability.installed?'install':login?'login':capability.connection?.state==='error'?'refresh':'manage'
    const label=action==='refresh'?capability?.connection?.state==='error'?'重新检测':'检测状态':action==='install'?'安装客户端':action==='login'?'去登录':'管理连接'
    const updating=!!state?.job&&['queued','running','verifying'].includes(state.job.status)
    const updateFailed=state?.job?.status==='failed'&&(!state.checkedAt||!state.job.finishedAt||state.checkedAt<=state.job.finishedAt)
    return <div className={`connector-overview-row${kind===item?' selected':''}`} key={item}>
      <label className="connector-overview-choice"><input type="radio" name="connector-overview" aria-label={executorLabel(item)} checked={kind===item} onChange={()=>onSelect(item)}/><ExecutorLogo kind={item}/><span><b>{executorLabel(item)}{capability?.installed&&<small>{state?.job?.status==='completed'?state.currentVersion:capability.version}</small>}</b><span>{capability?.connection?.accountLabel??readiness.detail}</span></span></label>
      <div className="connector-overview-status"><span className={`connection-badge ${updating?'pending':login?'unavailable':readiness.state}`}>{updating?'更新中':login?'需要登录':readiness.label}</span>{updating?<small role="status"><LoaderCircle className="spin" size={12}/>{state.job!.status==='queued'?'更新排队中':'正在更新'}</small>:updateFailed?<button className="connector-update-link error" onClick={()=>onAction(item,'manage')}>更新失败 · 查看日志</button>:state?.status==='update_available'?<button className="connector-update-link" onClick={()=>onAction(item,'manage')}><ArrowUpCircle size={13}/>新版本 {state.latestVersion}</button>:capability?.connection?.models.length?<small>发现 {capability.connection.models.length} 个模型</small>:null}</div>
      <button className={`quiet-button${login||action==='install'?' accent-button':''}`} disabled={busy||updating&&action!=='manage'} onClick={()=>onAction(item,action)}>{action==='login'?<LogIn size={14}/>:action==='install'?<ExternalLink size={14}/>:<ChevronRight size={14}/>} {label}</button>
      {(feedback[item]?.message||feedback[item]?.error)&&<p className={`connector-overview-feedback${feedback[item]?.error?' error':''}`} role={feedback[item]?.error?'alert':'status'}>{feedback[item]?.error||feedback[item]?.message}</p>}
    </div>
  }
  return <section className="connector-overview" aria-label="本机连接器总览">
    <div role="radiogroup" aria-label="查看连接器">
      <header><h3>本机客户端</h3><span>{installed.length} 个已安装</span></header>
      {primary.map(row)}
      {!installed.length&&<p className="connector-overview-empty">安装一个客户端并登录，即可开始配置。原生账号继续由客户端管理。</p>}
      {!!other.length&&<details className="connector-overview-more" open={other.includes(kind)?true:undefined}><summary><Plus size={14}/>添加其他客户端 <small>{other.length}</small></summary>{other.map(row)}</details>}
      <div className={`connector-overview-row connector-api-row${kind==='custom'?' selected':''}`}><label className="connector-overview-choice"><input type="radio" name="connector-overview" aria-label="自定义 API" checked={kind==='custom'} onChange={()=>onSelect('custom')}/><ExecutorLogo kind="custom"/><span><b>自定义 API</b><span>{settings.models.custom.length?`${settings.models.custom.length} 个已保存的 API 模型`:'使用接口地址、API Key 和模型名称连接'}</span></span></label><button className="quiet-button" onClick={()=>onAction('custom','manage')}><Plus size={14}/>{settings.models.custom.length?'管理 API':'添加 API 连接'}</button></div>
    </div>
  </section>
}
