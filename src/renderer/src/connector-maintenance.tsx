import { useEffect, useRef, useState } from 'react'
import { ArrowUpCircle, CheckCircle2, ChevronDown, Copy, Download, ExternalLink, LoaderCircle, RefreshCw, TerminalSquare } from 'lucide-react'
import type { ExecutorCapability } from '../../shared/contracts'
import { maintenanceGuide, type ConnectorMaintenance, type NativeConnectorKind } from '../../shared/connector-maintenance'
import './connector-maintenance.css'

export function ConnectorMaintenancePanel({ kind, workspace, capability, onRefresh, onInvalidate, onStateChange, refreshKey, compact = false }: {
  kind: NativeConnectorKind; workspace: string; capability?: ExecutorCapability; onRefresh: () => void | Promise<void>; onInvalidate?: () => void; onStateChange?:(state:ConnectorMaintenance)=>void; refreshKey?:number; compact?: boolean
}) {
  const [data,setData] = useState<ConnectorMaintenance>()
  const [action,setAction] = useState('')
  const [error,setError] = useState('')
  const [feedback,setFeedback] = useState('')
  const sequence = useRef(0)
  const refreshedJob = useRef('')
  const active = Boolean(data?.job && ['queued','running','verifying'].includes(data.job.status))
  const busy = Boolean(action)
  useEffect(()=>{if(data)onStateChange?.(data)},[data,onStateChange])
  const load = async (latest = false) => {
    const id = ++sequence.current
    setAction(latest ? 'check' : 'load'); setError('')
    try { const state = await window.foreman.inspectConnectorMaintenance(kind,latest); if (id === sequence.current) setData(state) }
    catch { if (id === sequence.current) setError('无法读取客户端更新信息，请重试或查看官方说明。') }
    finally { if (id === sequence.current) setAction('') }
  }
  useEffect(() => { setFeedback(''); void load(); return () => { sequence.current++ } }, [kind,capability?.installed,capability?.version,refreshKey])
  useEffect(() => {
    if (!active) return
    let stopped = false
    const timer = window.setInterval(() => { void window.foreman.inspectConnectorMaintenance(kind).then(state => { if (!stopped) { setData(state); setError('') } }).catch(() => { if (!stopped) setError('暂时无法读取更新进度，可重试刷新；已启动的更新不会因此停止。') }) },1000)
    return () => { stopped=true; window.clearInterval(timer) }
  }, [kind,active])
  useEffect(() => {
    if (data?.job?.status !== 'completed' || refreshedJob.current === data.job.id) return
    refreshedJob.current = data.job.id; onInvalidate?.()
    void Promise.resolve(onRefresh()).catch(()=>setError('更新已完成，但状态刷新未完成，请重新检测客户端。'))
  }, [data?.job?.status,data?.job?.id])
  const perform = async (name:string,operation:()=>Promise<void>) => {
    setAction(name);setError('');setFeedback('')
    try { await operation() } catch { setError(name === 'update' ? '无法启动更新，请重新检测，或查看官方说明后在终端中更新。' : '操作未完成，请重试或查看官方说明。') }
    finally { setAction('') }
  }
  const refresh = () => perform('refresh',async()=>{await onRefresh();setData(await window.foreman.inspectConnectorMaintenance(kind));setFeedback('已重新检测本机客户端。')})
  const guide = maintenanceGuide(kind), job = data?.job
  const installed = data?.installed ?? Boolean(capability?.installed)
  const jobIsLatest = Boolean(job && (active || !data?.checkedAt || !job.finishedAt || data.checkedAt <= job.finishedAt))
  const status = jobIsLatest ? job?.status : data?.status
  const elapsed = job?.startedAt ? Math.max(0,Math.round((Date.parse(job.finishedAt ?? new Date().toISOString())-Date.parse(job.startedAt))/1000)) : 0
  if (compact && !installed && !job) return null
  return <section className={`connector-maintenance${compact ? ' compact' : ''}`} aria-label="客户端安装与更新" aria-busy={busy}>
    <header><h3><Download size={15}/>安装与更新</h3>{installed && guide.release && <button className="quiet-button" disabled={busy || active} onClick={()=>void load(true)}>{action === 'check' ? <LoaderCircle className="spin" size={13}/> : <RefreshCw size={13}/>}检查更新</button>}</header>
    <dl><div><dt>当前版本</dt><dd>{data?.currentVersion || capability?.version || (installed ? '版本未知' : '未安装')}</dd></div><div><dt>{guide.release ? '官方公开发布' : '更新渠道'}</dt><dd>{data?.latestVersion ?? (guide.release ? data?.status === 'check_failed' ? '检查未完成' : '尚未检查' : '原生更新器 / 官方下载')}</dd></div></dl>
    <div className={`connector-update-state ${status ?? ''}`} role={status === 'check_failed' || status === 'failed' ? 'alert' : 'status'}>
      {active ? <LoaderCircle className="spin" size={14}/> : status === 'completed' || status === 'current' ? <CheckCircle2 size={14}/> : status === 'update_available' ? <ArrowUpCircle size={14}/> : null}
      <span>{(jobIsLatest ? job?.message : data?.message) || '正在读取客户端安装信息…'}{job?.status === 'queued' && job.queuePosition ? ` · 队列第 ${job.queuePosition} 位` : active && job?.startedAt ? ` · 已用 ${elapsed} 秒` : ''}</span>
    </div>
    {data?.blockedReason && !active && <p className="maintenance-note">{data.blockedReason}</p>}
    <div className="maintenance-actions">
      {installed && data?.command ? <button className="quiet-button accent-button" disabled={busy || active || !data.canUpdate} onClick={()=>void perform('update',async()=>{onInvalidate?.();setData(await window.foreman.updateConnector(kind,workspace))})}>{active || action === 'update' ? <LoaderCircle className="spin" size={13}/> : <ArrowUpCircle size={13}/>} {job?.status === 'failed' ? '重试更新' : active ? '更新处理中' : '更新客户端'}</button> : <button className="quiet-button accent-button" disabled={busy || active} onClick={()=>void perform('help',()=>installed ? window.foreman.openConnectorUpdateHelp(kind) : window.foreman.openConnectorInstallHelp(kind))}><ExternalLink size={13}/>{installed ? '官方更新入口' : '安装说明'}</button>}
      <button className="quiet-button" disabled={busy || active} onClick={()=>void refresh()}><RefreshCw size={13}/>重新检测客户端</button>
    </div>
    <details className="maintenance-details"><summary>安装来源与更新方式<ChevronDown size={13}/></summary><p>{data?.method || '正在检测安装方式'}。更新遵循此客户端的原生渠道，不改变账号与模型配置。</p>
      {data?.command && <><code>{data.command}</code><div className="maintenance-actions"><button className="quiet-button" disabled={busy} onClick={()=>void perform('copy',async()=>{await window.foreman.copyConnectorUpdateCommand(kind);setFeedback('更新命令已复制。')})}><Copy size={12}/>复制更新命令</button><button className="quiet-button" disabled={busy || active || !data.canUpdate} onClick={()=>void perform('terminal',async()=>{onInvalidate?.();const value=await window.foreman.openConnectorUpdateTerminal(kind,workspace);setFeedback(value.message)})}><TerminalSquare size={12}/>在终端中更新</button></div></>}
      <div className="maintenance-actions"><button className="quiet-button" disabled={busy} onClick={()=>void perform('help',()=>window.foreman.openConnectorUpdateHelp(kind))}><ExternalLink size={12}/>官方更新说明</button>{installed && <button className="quiet-button" disabled={busy} onClick={()=>void perform('install',()=>window.foreman.openConnectorInstallHelp(kind))}><Download size={12}/>安装 / 修复说明</button>}</div>
      {data?.checkedAt && <p className="maintenance-note">检查时间：{new Date(data.checkedAt).toLocaleString('zh-CN')}</p>}
    </details>
    {job && <details className="maintenance-log" open={job.status === 'failed' ? true : undefined}><summary>更新日志{job.exitCode !== undefined ? ` · 退出码 ${job.exitCode}` : ''}<ChevronDown size={13}/></summary><pre tabIndex={0} aria-label="客户端更新日志">{job.log || '等待更新器输出…'}</pre></details>}
    {feedback && <p className="maintenance-note" role="status">{feedback}</p>}
    {error && <p className="maintenance-error" role="alert">{error}<button className="quiet-button" disabled={busy} onClick={()=>void load()}>重试读取</button></p>}
  </section>
}
