import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpCircle, Check, ChevronRight, Copy, ExternalLink, LoaderCircle, LogIn, Plus, Plug, RefreshCw, RotateCcw, Search, Star, Trash2, X } from 'lucide-react'
import type { AgentEnvironment, AppSettings, ConnectorPreferences, Effort, ExecutorCapability, ExecutorKind, ModelCapabilityScan, ModelDefinition, ModelRuntimeStatus } from '../../shared/contracts'
import { effortLabel, executorLabel, usesNativeEffort } from '../../shared/executors'
import { connectorEnabled } from '../../shared/connector-preferences'
import { connectorLoginGuide, connectorNeedsLogin } from '../../shared/connector-login'
import { ExecutorLogo } from './executor-picker'
import { ConnectorMaintenancePanel } from './connector-maintenance'
import { type ConnectorMaintenance } from '../../shared/connector-maintenance'
import { cycleDialogFocus } from './dialog-focus'
import './connector-center.css'

const kinds:ExecutorKind[]=['codex','antigravity','claude','cursor','opencode','gemini','zcode','custom']
const runtimeValue=(value?:ConnectorPreferences)=>JSON.stringify({binaryPath:value?.binaryPath??'',homePath:value?.homePath??'',launchArgs:value?.launchArgs??[],environment:value?.environment??{}})
const configName=(settings:AppSettings,kind:ExecutorKind)=>settings.connectors?.[kind]?.label||executorLabel(kind)
const currentUsage=(settings:AppSettings,kind:ExecutorKind,model?:string)=>[...Object.values(settings.roles),...(settings.execution?.agents??[]),...(settings.workflowPresets??[]).flatMap(p=>[...Object.values(p.roles),...p.execution.agents])].some(role=>role.executor===kind&&(!model||role.model===model))

function Switch({checked,label,disabled,onChange}:{checked:boolean;label:string;disabled?:boolean;onChange:()=>void}) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`cc-switch${checked?' on':''}`} onClick={onChange}><span/></button>
}

export function ConnectorsView({kind,onSelect,settings,onChange,capabilities,environment,scan,onRefresh,onDesktop,onWorkflow,customEditor,notice,onStartOnboarding,onCheck,onInvalidate,onPersist,onDirtyChange}: {
  onDirtyChange?:(dirty:boolean)=>void
  onPersist?:(settings:AppSettings)=>Promise<void>
  onStartOnboarding?:()=>void
  kind:ExecutorKind;onSelect:(kind:ExecutorKind)=>void;settings:AppSettings;onChange:(settings:AppSettings)=>void;capabilities:ExecutorCapability[];environment:AgentEnvironment
  scan:ModelCapabilityScan|null;onCheck?:(result:ModelRuntimeStatus)=>void;onInvalidate?:(kind:ExecutorKind)=>void
  onRefresh:()=>void|Promise<void>;onDesktop:(kind:ExecutorKind)=>void;onWorkflow:()=>void;customEditor:ReactNode;notice?:string
}) {
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[busy,setBusy]=useState(''),[feedback,setFeedback]=useState(''),[error,setError]=useState('')
  const [adding,setAdding]=useState(false),[addKind,setAddKind]=useState<ExecutorKind>('codex'),[addStep,setAddStep]=useState(0),[addLabel,setAddLabel]=useState('')
  const [confirm,setConfirm]=useState<{title:string;description:string;run:()=>void}|null>(null)
  const [maintenance,setMaintenance]=useState<Partial<Record<ExecutorKind,ConnectorMaintenance>>>({}),[revision,setRevision]=useState(0)
  const [selected,setSelected]=useState(false),[runtimeDirty,setRuntimeDirty]=useState(false)
  useEffect(()=>{onDirtyChange?.(runtimeDirty);return()=>onDirtyChange?.(false)},[runtimeDirty,onDirtyChange])
  const listRef=useRef<HTMLDivElement>(null),detailRef=useRef<HTMLElement>(null),dialogRef=useRef<HTMLDivElement>(null),returnFocus=useRef<HTMLElement|null>(null)
  const remember=useCallback((value:ConnectorMaintenance)=>setMaintenance(previous=>({...previous,[value.kind]:value})),[])
  const capability=capabilities.find(item=>item.kind===kind),preferences=settings.connectors?.[kind],desktop=environment.desktops.find(item=>item.kind===kind)
  const enabled=connectorEnabled(settings,kind)
  const installed=kinds.filter(item=>item==='custom'?!!scan?.models.some(model=>model.kind==='custom'&&model.checks.some(check=>check.available)):capabilities.some(cap=>cap.kind===item&&cap.installed))
  const registered=kinds.filter(item=>settings.connectors?.[item]?.added!==false&&(installed.includes(item)||settings.connectors?.[item]?.added||item===kind||item==='codex'&&!installed.length||item==='antigravity'&&!installed.length))
  useEffect(()=>{if(registered.length&&!registered.includes(kind))onSelect(registered[0])},[kind,registered.join(',')])
  const connected=(item:ExecutorKind)=>connectorEnabled(settings,item)&&(item==='custom'?!!scan?.models.some(model=>model.kind==='custom'&&model.checks.some(check=>check.available)):capabilities.some(cap=>cap.kind===item&&cap.connection?.state==='connected'))
  const visible=registered.filter(item=>(filter==='all'||filter==='ready'&&connected(item)||filter==='attention'&&!connected(item))&&`${executorLabel(item)} ${settings.connectors?.[item]?.label??''}`.toLowerCase().includes(query.toLowerCase()))
  const activeJobs=Object.values(maintenance).filter(item=>item.job&&['queued','running','verifying'].includes(item.job.status)).map(item=>item.kind).join(',')
  useEffect(()=>{
    if(!activeJobs)return
    let alive=true,reading=false
    const timer=setInterval(async()=>{if(reading)return;reading=true;try{await Promise.allSettled(activeJobs.split(',').map(async value=>{const result=await window.foreman.inspectConnectorMaintenance(value as ExecutorKind);if(alive)remember(result)}))}finally{reading=false}},1500)
    return()=>{alive=false;clearInterval(timer)}
  },[activeJobs,remember])
  useEffect(()=>{if(selected){detailRef.current?.focus({preventScroll:true});detailRef.current?.scrollIntoView({block:'start',behavior:'auto'});setSelected(false)}},[kind,selected])
  useEffect(()=>{
    if(!adding&&!confirm)return
    returnFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null
    dialogRef.current?.querySelector<HTMLElement>('input,button')?.focus()
    return()=>{returnFocus.current?.focus()}
  },[adding,confirm])
  const perform=async(action:string,operation:()=>Promise<void>)=>{
    setBusy(action);setError('');setFeedback('')
    try{await operation()}catch{setError('操作未完成，配置已保留。请检查客户端、系统凭据存储与网络后重试。')}finally{setBusy('')}
  }
  const save=async(next:AppSettings)=>{if(onPersist)await onPersist(next);else{await window.foreman.saveSettings(next);onChange(next)}}
  const patch=(item:ExecutorKind,value:Partial<ConnectorPreferences>)=>onChange({...settings,connectors:{...settings.connectors,[item]:{enabled:true,...settings.connectors?.[item],...value}}})
  const refresh=()=>perform('refresh',async()=>{await onRefresh();setFeedback('已刷新客户端、账号与原生模型目录。')})
  const select=(item:ExecutorKind)=>{const change=()=>{setRuntimeDirty(false);setFeedback('');setError('');onSelect(item);setSelected(true)};if(runtimeDirty&&item!==kind)setConfirm({title:'放弃尚未保存的运行配置？',description:'当前编辑的路径和环境变量还未应用。返回保存，或放弃这些编辑后切换连接器。',run:change});else change()}
  const toggle=(item:ExecutorKind)=>{
    const change=()=>void perform('toggle',async()=>{const next={...settings,connectors:{...settings.connectors,[item]:{...settings.connectors?.[item],enabled:!connectorEnabled(settings,item)}}};await save(next);setFeedback(`${configName(settings,item)}已${connectorEnabled(next,item)?'启用':'停用'}。`)})
    if(connectorEnabled(settings,item)&&currentUsage(settings,item))setConfirm({title:`停用 ${configName(settings,item)}？`,description:'当前默认分工或保存的协作组合正在使用此连接器。停用后不能启动新调用，已开始的调用会继续；原有分工保留，可随时重新启用。',run:change})
    else change()
  }
  const login=()=>perform('login',async()=>{const result=await window.foreman.loginConnector(kind,settings.workspace);setFeedback(result.message)})
  const checkUpdates=()=>perform('updates',async()=>{const results=await Promise.allSettled(installed.filter(item=>item!=='custom').map(async item=>{const value=await window.foreman.inspectConnectorMaintenance(item,true);remember(value);return value}));setRevision(value=>value+1);setFeedback(results.some(value=>value.status==='rejected'||value.value.status==='check_failed')?'部分更新检查未完成，请在对应客户端中重试。':'更新检查完成。')})
  const updateAll=()=>perform('update-all',async()=>{for(const item of Object.values(maintenance).filter(value=>value.status==='update_available'&&value.canUpdate))remember(await window.foreman.updateConnector(item.kind,settings.workspace));setRevision(value=>value+1);setFeedback('已加入更新队列，可在客户端的“安装与更新”中查看进度。')})
  const add=()=>perform('add',async()=>{await save({...settings,connectors:{...settings.connectors,[addKind]:{...settings.connectors?.[addKind],enabled:true,added:true,label:addLabel.trim()||settings.connectors?.[addKind]?.label||executorLabel(addKind)}}});setAdding(false);select(addKind);setFeedback('连接器已添加。请确认运行配置，再连接账号。')})
  const reset=()=>setConfirm({title:'恢复此连接器的默认配置？',description:'将清除在本应用中设置的路径、环境变量与模型偏好，改用客户端默认配置。原生客户端账号、安装文件和已有对话会保留。',run:()=>void perform('reset',async()=>{const next={...settings,connectors:{...settings.connectors,[kind]:{enabled:true,added:true}}};await save(next);onInvalidate?.(kind);await onRefresh();setFeedback('已恢复默认配置并重新检测。')})})
  const remove=()=>setConfirm({title:'将此连接器移出列表？',description:'将停用此连接器并保留配置，可通过“添加连接器”恢复。不会卸载客户端、退出原生账号或删除对话。当前分工中的新调用将无法使用此连接器。',run:()=>void perform('remove',async()=>{await save({...settings,connectors:{...settings.connectors,[kind]:{...preferences,enabled:false,added:false}}});setRuntimeDirty(false);onSelect(registered.find(item=>item!==kind)??'custom');setFeedback('已停用并移出列表，可随时重新添加。')})})
  const status=(item:ExecutorKind)=>{
    const cap=capabilities.find(value=>value.kind===item)
    if(!connectorEnabled(settings,item))return {label:'已停用',tone:'muted',detail:'保留配置，暂停新调用'}
    if(item==='custom')return {label:connected(item)?'API 已验证':settings.models.custom.length?'API 已配置':'待配置',tone:connected(item)?'ready':'muted',detail:'每个 API 模型单独验证'}
    if(!cap)return {label:'待检测',tone:'muted',detail:'尚未读取客户端状态'}
    if(!cap.installed)return {label:'未安装',tone:'attention',detail:'先安装官方客户端'}
    if(cap.authenticated===false||cap.authenticated!==true&&connectorNeedsLogin(item,scan))return {label:'需要登录',tone:'attention',detail:'在客户端完成认证后重新检测'}
    if(cap.connection?.state==='connected'&&cap.authenticated===true)return {label:'已连接',tone:'ready',detail:cap.connection.accountLabel||'原生账号已认证'}
    return {label:cap.connection?.state==='error'?'连接异常':'待验证',tone:'attention',detail:cap.connection?.message||cap.authenticationMessage||'客户端已安装，连接状态待确认'}
  }
  const state=status(kind),updates=Object.values(maintenance).filter(item=>item.status==='update_available'&&item.canUpdate).length
  return <section id="settings-connectors" className="connector-center" aria-label="连接器管理" aria-busy={!!busy}>
    <header className="cc-heading"><div><span className="cc-kicker"><Plug size={14}/>本机连接</span><h2>连接器</h2><p>连接原生账号，管理运行环境与可选模型。</p></div><div className="cc-actions">{onStartOnboarding&&<button className="quiet-button" disabled={runtimeDirty} onClick={onStartOnboarding}>连接引导<ChevronRight size={14}/></button>}<button className="primary" onClick={()=>{setAddKind(kinds.find(item=>!registered.includes(item))??kind);setAddStep(0);setAddLabel('');setAdding(true)}}><Plus size={15}/>添加连接器</button></div></header>
    <div className="cc-toolbar"><label className="cc-search"><Search size={16}/><input type="search" aria-label="搜索连接器" placeholder="搜索客户端…" value={query} onChange={event=>setQuery(event.target.value)}/></label><div className="cc-filters" aria-label="连接器筛选">{[['all','全部'],['ready','已连接'],['attention','待处理']].map(([value,label])=><button key={value} aria-pressed={filter===value} onClick={()=>setFilter(value)}>{label}</button>)}</div><div className="cc-actions">{!!updates&&<button className="quiet-button accent-button" disabled={!!busy} onClick={()=>void updateAll()}><ArrowUpCircle size={14}/>更新 {updates} 项</button>}<button className="quiet-button" disabled={!!busy||!installed.length} onClick={()=>void checkUpdates()}><ArrowUpCircle size={14}/>检查更新</button><button className="quiet-button" disabled={!!busy} onClick={()=>void refresh()}><RefreshCw size={14} className={busy==='refresh'?'spin':''}/>{busy==='refresh'?'检测中…':'刷新状态'}</button></div></div>
    <div ref={listRef} className="cc-provider-list" aria-label="已添加的连接器">{visible.map(item=>{
      const cap=capabilities.find(value=>value.kind===item),row=status(item),job=maintenance[item]?.job,updating=job&&['queued','running','verifying'].includes(job.status)
      return <div className={`cc-provider${kind===item?' selected':''}`} key={item} style={{'--connector-accent':settings.connectors?.[item]?.color} as React.CSSProperties}><button className="cc-provider-select" aria-label={`管理 ${executorLabel(item)}`} aria-pressed={kind===item} disabled={busy==='runtime'||busy==='reset'||busy==='toggle'||busy==='remove'} onClick={()=>select(item)}><ExecutorLogo kind={item}/><span><b>{configName(settings,item)}<small>{cap?.installed?cap.version:item==='custom'?`${settings.models.custom.length} 个 API 模型`:''}</small></b><small className="cc-provider-description">{row.detail}</small></span></button><div className="cc-provider-status"><span className={`cc-badge ${updating?'attention':row.tone}`}>{updating?'更新中':row.label}</span>{maintenance[item]?.status==='update_available'&&!updating&&<button className="cc-update-hint" onClick={()=>{select(item);requestAnimationFrame(()=>document.getElementById('cc-maintenance')?.scrollIntoView({block:'start'}))}}>新版本 {maintenance[item]?.latestVersion}</button>}{maintenance[item]?.status==='check_failed'&&<button className="cc-update-hint cc-error" onClick={()=>select(item)}>更新检查未完成</button>}{job?.status==='failed'&&<span className="cc-error">上次更新失败 · 查看详情</span>}</div><Switch checked={connectorEnabled(settings,item)} label={`启用 ${executorLabel(item)}`} disabled={!!busy} onChange={()=>toggle(item)}/></div>
    })}{!visible.length&&<p className="cc-empty">没有匹配的连接器。调整筛选，或添加其他客户端。</p>}</div>
    {(error||feedback)&&<p className={`cc-feedback${error?' error':''}`} role={error?'alert':'status'}>{error||feedback}</p>}
    <section ref={detailRef} tabIndex={-1} className="cc-detail" aria-label={`${executorLabel(kind)}连接器详情`}>
      <header className="cc-detail-heading"><span><ExecutorLogo kind={kind}/><span><h3>{configName(settings,kind)}</h3><small>{kind==='custom'?'模型 API':capability?.connection?.transport??(kind==='codex'?'app-server':kind==='antigravity'?'ACP':'原生客户端')} · 本机 · 所有项目</small></span></span><div className="cc-actions"><button className="quiet-button" disabled={!!busy} onClick={reset}><RotateCcw size={14}/>恢复默认</button><button className="quiet-button icon-button" aria-label="移出此连接器" title="移出列表（保留配置）" disabled={!!busy} onClick={remove}><Trash2 size={15}/></button></div></header>
      {!enabled&&<p className="cc-notice">此连接器已停用。模型选择器中已隐藏，新调用会被阻止。<button className="quiet-button accent-button" onClick={()=>toggle(kind)}>启用连接器</button></p>}
      {kind==='custom'?customEditor:<>
        <section className="cc-section" aria-label="连接与账号"><header><div><h4>连接与账号</h4><p>{state.detail}</p></div><span className={`cc-badge ${state.tone}`}>{state.label}</span></header><div className="cc-account-actions">{capability?.installed&&capability.authenticated!==false&&!connectorNeedsLogin(kind,scan)?<button className="primary" disabled={!!busy||runtimeDirty||!enabled} onClick={()=>{const section=document.getElementById('cc-models');section?.focus({preventScroll:true});section?.scrollIntoView({block:'start'})}}>选择模型并验证<ChevronRight size={14}/></button>:null}<button className={capability?.authenticated===false||connectorNeedsLogin(kind,scan)?'primary':'quiet-button'} disabled={!!busy||runtimeDirty||!enabled||!capability?.installed} onClick={()=>void login()}><LogIn size={14}/>{capability?.authenticated?'账号设置 / 重新登录':'连接账号'}</button><button className="quiet-button" disabled={!!busy} onClick={()=>void refresh()}><RefreshCw size={14}/>登录后重新检测</button>{desktop?.installed&&<button className="quiet-button" onClick={()=>onDesktop(kind)}>打开桌面客户端</button>}<button className="quiet-button" onClick={()=>void perform('help',()=>window.foreman.openConnectorLoginHelp(kind))}><ExternalLink size={14}/>官方帮助</button></div>{runtimeDirty&&<p className="cc-notice">先保存运行配置，再连接账号或验证模型。</p>}<details className="cc-subtle-details"><summary>认证方式与登录命令</summary><p>账号凭据由原生客户端管理。需要更换账号时，在官方登录流程中选择账号；自定义 CODEX_HOME 可隔离 Codex 的配置与账号。</p>{capability?.connection?.authMethods.length?<p>{capability.connection.authMethods.join(' · ')}</p>:null}<code>{connectorLoginGuide(kind).command}</code><button className="quiet-button" onClick={()=>void perform('copy',async()=>{await window.foreman.copyConnectorLoginCommand(kind);setFeedback('登录命令已复制。')})}><Copy size={13}/>复制默认登录命令</button></details></section>
        <NativeModels scan={scan} onCheck={onCheck} key={`${kind}:${runtimeValue(preferences)}`} kind={kind} settings={settings} onChange={onChange} capability={capability} onRefresh={()=>void refresh()} disabled={!!busy||runtimeDirty||!enabled}/>
        <details className="cc-subtle-details cc-runtime-details"><summary>运行环境与高级配置 <small>{runtimeDirty?'有未保存修改':'执行路径、参数与环境变量'}</small></summary><RuntimeSettings onDirty={setRuntimeDirty} key={kind} kind={kind} preferences={preferences} executable={capability?.executable} busy={!!busy} onApply={value=>perform('runtime',async()=>{await save({...settings,connectors:{...settings.connectors,[kind]:{enabled:true,...settings.connectors?.[kind],...value}}});onInvalidate?.(kind);await onRefresh();setFeedback('运行配置已保存，账号与模型目录已重新检测。')})}/></details>
        <div id="cc-maintenance"><ConnectorMaintenancePanel key={kind} kind={kind} workspace={settings.workspace} capability={capability} onRefresh={onRefresh} onStateChange={remember} refreshKey={revision}/></div>
        <details className="cc-subtle-details"><summary>连接诊断与 Skill</summary><dl><dt>执行文件</dt><dd>{preferences?.binaryPath||capability?.executable||'自动查找'}</dd><dt>桌面客户端</dt><dd>{desktop?.appPath||'未检测到'}</dd><dt>最后检测</dt><dd>{capability?.connection?.checkedAt?new Date(capability.connection.checkedAt).toLocaleString('zh-CN'):'尚未检测'}</dd></dl><p>{capability?.connection?.message||capability?.authenticationMessage||'刷新状态以读取连接信息。'}</p><p>{usesNativeEffort(kind)?'Skill 沿用原生客户端设置。':`发现 ${environment.skills.filter(item=>item.provider===kind&&item.enabled).length} 个可用 Skill。`}</p><button className="quiet-button" disabled={runtimeDirty} onClick={onWorkflow}>配置角色与流程<ChevronRight size={14}/></button></details>
      </>}
      <details className="cc-subtle-details"><summary>显示名称与强调色</summary><div className="cc-identity"><label><span>显示名称</span><input aria-label="连接器显示名称" disabled={!!busy} value={preferences?.label??''} placeholder={executorLabel(kind)} onChange={event=>patch(kind,{label:event.target.value})}/></label><label className="cc-color"><span>强调色</span><input type="color" aria-label="连接器强调色" disabled={!!busy} value={preferences?.color??'#26734d'} onChange={event=>patch(kind,{color:event.target.value})}/></label><span className={`cc-badge ${state.tone}`}>{state.label}</span></div></details>
    </section>
    <section className="cc-health"><div><b>后台健康检查</b><p>刷新账号状态、版本和模型目录，不发送模型提示词。设为 0 关闭。</p></div><label><input type="number" aria-label="后台健康检查间隔" disabled={!!busy} min={0} max={3600} value={settings.connectorHealthInterval??300} onChange={event=>onChange({...settings,connectorHealthInterval:Math.max(0,Math.min(3600,Number(event.target.value)||0))})}/>秒</label><small>{notice||'偏好修改后自动保存'}</small></section>
    {(adding||confirm)&&<div className="cc-modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget&&!busy){setAdding(false);setConfirm(null)}}}><div ref={dialogRef} className="cc-modal" role="dialog" aria-modal="true" aria-labelledby="cc-dialog-title" onKeyDown={event=>{cycleDialogFocus(event);if(event.key==='Escape'&&!busy){setAdding(false);setConfirm(null)}}}>
      <header><h3 id="cc-dialog-title">{confirm?.title??'添加连接器'}</h3><button className="quiet-button icon-button" aria-label="关闭连接器对话框" disabled={!!busy} onClick={()=>{setAdding(false);setConfirm(null)}}><X size={18}/></button></header>
      {confirm?<><p>{confirm.description}</p><footer><button className="quiet-button" onClick={()=>setConfirm(null)}>取消</button><button className="primary" onClick={()=>{const run=confirm.run;setConfirm(null);run()}}>确认</button></footer></>:<><ol className="cc-steps"><li aria-current={addStep===0?'step':undefined}>1 选择客户端</li><li aria-current={addStep===1?'step':undefined}>2 连接配置</li></ol>{addStep===0?<div className="cc-add-choices">{kinds.map(item=><label key={item}><input type="radio" name="add-provider" checked={addKind===item} onChange={()=>setAddKind(item)}/><ExecutorLogo kind={item}/><span><b>{executorLabel(item)}</b><small>{registered.includes(item)?'已添加 · 管理现有连接':capabilities.some(cap=>cap.kind===item&&cap.installed)?'本机已安装':'添加后完成安装与登录'}</small></span></label>)}</div>:<div className="cc-add-config"><ExecutorLogo kind={addKind}/><h4>{executorLabel(addKind)}</h4><label><span>显示名称</span><input autoFocus value={addLabel} aria-label="新连接器显示名称" placeholder={executorLabel(addKind)} onChange={event=>setAddLabel(event.target.value)} maxLength={80}/></label><p>{addKind==='custom'?'添加后填写 API 地址、密钥与模型名称。':'使用本机已安装的原生客户端。添加后可设置执行路径、独立配置目录和环境变量，再连接账号并发现模型。'}</p>{registered.includes(addKind)&&<p className="cc-notice">此客户端已存在，将打开现有配置。每种客户端使用一套运行配置。</p>}</div>}{error&&<p role="alert" className="cc-error">{error}</p>}<footer><button className="quiet-button" disabled={!!busy} onClick={()=>addStep?setAddStep(0):setAdding(false)}>{addStep?'上一步':'取消'}</button><button className="primary" disabled={!!busy} onClick={()=>addStep?void add():setAddStep(1)}>{busy==='add'?<LoaderCircle size={14} className="spin"/>:null}{addStep?'添加并配置':'下一步'}</button></footer></>}
    </div></div>}
  </section>
}

function RuntimeSettings({kind,preferences,executable,busy,onApply,onDirty}:{onDirty:(value:boolean)=>void;kind:ExecutorKind;preferences?:ConnectorPreferences;executable?:string;busy:boolean;onApply:(value:Partial<ConnectorPreferences>)=>Promise<void>}){
  const fingerprint=runtimeValue(preferences)
  const [binaryPath,setBinary]=useState(preferences?.binaryPath??''),[homePath,setHome]=useState(preferences?.homePath??''),[args,setArgs]=useState(JSON.stringify(preferences?.launchArgs??[]))
  const [variables,setVariables]=useState(()=>Object.entries(preferences?.environment??{}).map(([name,value])=>({name,value}))),[error,setError]=useState('')
  const [dirty,setDirty]=useState(false)
  useEffect(()=>{onDirty(dirty)},[dirty,onDirty])
  useEffect(()=>{setBinary(preferences?.binaryPath??'');setHome(preferences?.homePath??'');setArgs(JSON.stringify(preferences?.launchArgs??[]));setVariables(Object.entries(preferences?.environment??{}).map(([name,value])=>({name,value})));setDirty(false)},[fingerprint])
  const edit=(action:()=>void)=>{action();setDirty(true);setError('')}
  const apply=async()=>{
    try{
      if(binaryPath&&!/^(\/|[A-Za-z]:[\\/])/.test(binaryPath)||homePath&&!/^(\/|[A-Za-z]:[\\/])/.test(homePath))throw new Error('执行文件与配置目录必须使用绝对路径。')
      const launchArgs=JSON.parse(args) as unknown
      if(!Array.isArray(launchArgs)||launchArgs.some(value=>typeof value!=='string'))throw new Error('启动参数请填写 JSON 字符串数组，例如 ["--config", "model_provider=\"openai\""]。')
      if(variables.some(item=>!/^[A-Za-z_][A-Za-z0-9_]*$/.test(item.name))||new Set(variables.map(item=>item.name)).size!==variables.length)throw new Error('环境变量名必须有效且不能重复。')
      await onApply({binaryPath:binaryPath.trim(),homePath:homePath.trim(),launchArgs,environment:Object.fromEntries(variables.map(item=>[item.name,item.value]))})
    }catch(value){setError(value instanceof SyntaxError?'启动参数不是有效的 JSON 数组。':value instanceof Error?value.message:'运行配置未保存。')}
  }
  return <section className="cc-section cc-runtime" aria-label="运行环境"><header><div><h4>运行环境</h4><p>检测、登录与新调用共用此配置，已开始的调用保留启动时的配置。</p></div><span className="cc-badge muted">{dirty?'有未保存修改':'已保存'}</span></header>
    <label><span>执行文件路径</span><input value={binaryPath} placeholder={executable||'自动查找'} aria-label="执行文件路径" onChange={event=>edit(()=>setBinary(event.target.value))}/><small>留空使用自动检测。填写完整的 CLI / ACP 可执行文件路径。</small></label>
    {kind==='codex'&&<><label><span>CODEX_HOME 配置与账号目录</span><input aria-label="CODEX_HOME 配置与账号目录" value={homePath} placeholder="留空沿用原生 ~/.codex" onChange={event=>edit(()=>setHome(event.target.value))}/><small>不同目录可使用不同原生账号。此应用不会复制账号凭据。</small></label><label><span>app-server 启动参数</span><input aria-label="app-server 启动参数" value={args} onChange={event=>edit(()=>setArgs(event.target.value))}/><small>JSON 字符串数组。连接监听、沙箱与审批保护参数由应用管理。</small></label></>}
    <div className="cc-env-heading"><span><b>环境变量</b><small>API Key、Base URL 等原生客户端设置，使用系统凭据存储加密保存。</small></span><button className="quiet-button" disabled={busy||variables.length>=40} onClick={()=>edit(()=>setVariables(current=>[...current,{name:'',value:''}]))}><Plus size={14}/>添加变量</button></div>
    {!variables.length&&<p className="cc-empty compact">沿用系统环境；尚未添加专用变量。</p>}{variables.map((item,index)=><div className="cc-env-row" key={index}><input aria-label={`环境变量 ${index+1} 名称`} placeholder="VARIABLE_NAME" value={item.name} onChange={event=>edit(()=>setVariables(current=>current.map((value,i)=>i===index?{...value,name:event.target.value}:value)))}/><input type="password" autoComplete="off" aria-label={`环境变量 ${index+1} 值`} placeholder="变量值" value={item.value} onChange={event=>edit(()=>setVariables(current=>current.map((value,i)=>i===index?{...value,value:event.target.value}:value)))}/><button className="quiet-button icon-button" aria-label={`移除环境变量 ${index+1}`} onClick={()=>edit(()=>setVariables(current=>current.filter((_,i)=>i!==index)))}><Trash2 size={15}/></button></div>)}
    {error&&<p className="cc-error" role="alert">{error}</p>}<footer><span>{dirty?'修改尚未应用到客户端。':'账号与模型目录以最后一次检测结果为准。'}</span><button className="primary" disabled={busy||!dirty} onClick={()=>void apply()}>{busy?<LoaderCircle className="spin" size={14}/>:<Check size={14}/>}保存并重新检测</button></footer>
  </section>
}

function NativeModels({kind,settings,onChange,capability,onRefresh,disabled,scan,onCheck}:{scan:ModelCapabilityScan|null;onCheck?:(result:ModelRuntimeStatus)=>void;kind:ExecutorKind;settings:AppSettings;onChange:(value:AppSettings)=>void;capability?:ExecutorCapability;onRefresh:()=>void;disabled:boolean}){
  const [query,setQuery]=useState(''),[adding,setAdding]=useState(false),[id,setId]=useState(''),[label,setLabel]=useState(''),[error,setError]=useState('')
  const [checking,setChecking]=useState(''),[results,setResults]=useState<Record<string,ModelRuntimeStatus>>({}),[verify,setVerify]=useState<ModelDefinition|null>(null),[effort,setEffort]=useState<Effort>('medium')
  const token=useRef(0)
  useEffect(()=>()=>{token.current++},[])
  const preferences=settings.connectors?.[kind],hidden=new Set(preferences?.hiddenModels),favorite=new Set(preferences?.favoriteModels),order=preferences?.modelOrder??[]
  const models=settings.models[kind].map((model,index)=>({model,index})).sort((a,b)=>(order.includes(a.model.id)?order.indexOf(a.model.id):order.length+a.index)-(order.includes(b.model.id)?order.indexOf(b.model.id):order.length+b.index)).map(item=>item.model)
  const patch=(value:Partial<ConnectorPreferences>)=>onChange({...settings,connectors:{...settings.connectors,[kind]:{enabled:true,...preferences,...value}}})
  const flip=(values:Set<string>,value:string)=>values.has(value)?[...values].filter(item=>item!==value):[...values,value]
  const move=(index:number,delta:number)=>{const ids=models.map(model=>model.id);[ids[index],ids[index+delta]]=[ids[index+delta],ids[index]];patch({modelOrder:ids})}
  const add=()=>{
    const modelId=id.trim()
    if(!modelId||modelId.length>160||models.some(model=>model.id===modelId)){setError('请输入不重复的模型 ID（最多 160 字符）。');return}
    if(models.length>=40){setError('此连接器最多保存 40 个模型。');return}
    onChange({...settings,models:{...settings.models,[kind]:[...settings.models[kind],{id:modelId,label:label.trim()||modelId,efforts:usesNativeEffort(kind)?['default']:['low','medium','high'],source:'custom'}]}});setAdding(false);setId('');setLabel('');setError('')
  }
  const probe=async()=>{
    if(!verify)return
    const model=verify,request=++token.current;setVerify(null);setChecking(model.id);setError('')
    try{const result=await window.foreman.probeModel(kind,model.id,effort,settings.workspace,true);if(request===token.current){setResults(current=>({...current,[model.id]:result}));onCheck?.(result)}}catch{if(request===token.current)setError('模型验证未完成，请检查账号、模型权限与网络后重试。')}finally{if(request===token.current)setChecking('')}
  }
  return <section id="cc-models" tabIndex={-1} className="cc-section cc-models" aria-label="模型偏好"><header><div><h4>模型</h4><p>收藏优先显示；隐藏只影响选择器，已有对话和分工保留。</p></div><button className="quiet-button" disabled={disabled} onClick={onRefresh}><RefreshCw size={14}/>发现模型</button></header>
    <div className="cc-model-toolbar"><label className="cc-search"><Search size={15}/><input type="search" aria-label="搜索模型" placeholder="搜索名称或模型 ID…" value={query} onChange={event=>setQuery(event.target.value)}/></label><span>{models.filter(model=>!hidden.has(model.id)).length} / {models.length} 个显示</span><button className="quiet-button" disabled={disabled} onClick={()=>patch({hiddenModels:hidden.size?[]:models.map(model=>model.id)})}>{hidden.size?'全部显示':'全部隐藏'}</button>{kind!=='zcode'&&<button className="quiet-button accent-button" disabled={disabled} onClick={()=>{setAdding(!adding);setError('')}}><Plus size={14}/>添加模型</button>}</div>
    {adding&&<div className="cc-add-model"><label><span>模型 ID</span><input aria-label="新模型 ID" value={id} onChange={event=>setId(event.target.value)} maxLength={160}/></label><label><span>显示名称</span><input aria-label="新模型显示名称" value={label} onChange={event=>setLabel(event.target.value)} maxLength={160}/></label><button className="primary" onClick={add}>添加</button><button className="quiet-button" onClick={()=>setAdding(false)}>取消</button></div>}
    <div className="cc-model-list">{models.map((model,index)=>`${model.id} ${model.label}`.toLowerCase().includes(query.toLowerCase())?<div className={`cc-model-row${hidden.has(model.id)?' hidden-model':''}`} key={model.id}>
      <button className={`quiet-button icon-button cc-favorite${favorite.has(model.id)?' active':''}`} aria-pressed={favorite.has(model.id)} aria-label={`收藏 ${model.label}`} disabled={disabled} onClick={()=>patch({favoriteModels:flip(favorite,model.id)})}><Star size={17} fill={favorite.has(model.id)?'currentColor':'none'}/></button><span className="cc-model-name"><b>{model.label}</b><code>{model.id}</code><small>{capability?.connection?.models.some(value=>value.id===model.id)?'客户端发现':model.source==='custom'?'手动添加':'内置候选'}{currentUsage(settings,kind,model.id)?' · 分工使用中':''}</small>{(results[model.id]??scan?.models.find(value=>value.kind===kind&&value.model===model.id)?.checks.at(-1))&&<em className={(results[model.id]??scan?.models.find(value=>value.kind===kind&&value.model===model.id)?.checks.at(-1))?.available?'cc-ready':'cc-error'} role="status">{(results[model.id]??scan?.models.find(value=>value.kind===kind&&value.model===model.id)?.checks.at(-1))?.message}</em>}</span>
      <div className="cc-model-tools"><button className="quiet-button icon-button" aria-label={`上移 ${model.label}`} disabled={disabled||!index||!!query} onClick={()=>move(index,-1)}><ArrowUp size={13}/></button><button className="quiet-button icon-button" aria-label={`下移 ${model.label}`} disabled={disabled||index===models.length-1||!!query} onClick={()=>move(index,1)}><ArrowDown size={13}/></button><button className="quiet-button cc-verify" disabled={disabled||!!checking||!capability?.installed} onClick={()=>{setEffort(model.efforts[0]);setVerify(model)}}>{checking===model.id?<LoaderCircle size={13} className="spin"/>:null}验证</button>{model.source==='custom'&&!currentUsage(settings,kind,model.id)&&<button className="quiet-button icon-button" aria-label={`移除模型 ${model.label}`} onClick={()=>onChange({...settings,models:{...settings.models,[kind]:settings.models[kind].filter(value=>value.id!==model.id)}})}><Trash2 size={13}/></button>}<Switch checked={!hidden.has(model.id)} label={`显示模型 ${model.label}`} disabled={disabled} onChange={()=>patch({hiddenModels:flip(hidden,model.id)})}/></div>
    </div>:null)}</div>
    {!models.some(model=>`${model.id} ${model.label}`.toLowerCase().includes(query.toLowerCase()))&&<p className="cc-empty">{query?'没有匹配的模型。':'客户端尚未返回模型，连接账号后刷新，或手动添加模型。'}</p>}
    {error&&<p className="cc-error" role="alert">{error}</p>}
    {verify&&<div className="cc-probe-review" role="group" aria-label="确认模型验证"><div><b>验证 {verify.label}</b><p>向当前账号发送一次最小模型请求，可能产生用量。不会修改项目文件。</p></div><label><span>推理强度</span><select aria-label="验证推理强度" value={effort} onChange={event=>setEffort(event.target.value as Effort)}>{verify.efforts.map(value=><option key={value} value={value}>{effortLabel(value)}</option>)}</select></label><button className="quiet-button" onClick={()=>setVerify(null)}>取消</button><button className="primary" disabled={disabled} onClick={()=>void probe()}>发送一次验证</button></div>}
  </section>
}
