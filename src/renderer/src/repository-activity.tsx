import { ExternalLink, Github, GitPullRequest, RefreshCw, RotateCcw } from 'lucide-react'
import type { GitHubDeliveryStatus, RepositoryInspection } from '../../shared/contracts'
import { githubRepairDraft } from '../../shared/github-feedback'
import { GitHubFollowupPanel } from './github-followup'

/** Repository monitoring belongs to the changes page, never to project selection. */
export function RepositoryActivity({repository,delivery,busy,onRefresh,onOpenRemote,onRepair,onOpenRun}:{
  repository:RepositoryInspection;delivery:GitHubDeliveryStatus;busy:boolean;onRefresh:()=>void;onOpenRemote:(url:string)=>void;onRepair:()=>void;onOpenRun:(id:string)=>void
}) {
  const pr=delivery.pullRequest
  return <section className="repository-activity" aria-label="GitHub 与检查"><header><span><Github size={16}/><b>GitHub 与检查</b></span><button className="quiet-button" onClick={onRefresh} disabled={busy}><RefreshCw size={13}/>刷新</button></header>
    <div className="repository-remote-line"><span>{repository.remoteUrl||'当前项目尚未配置远程仓库'}</span>{repository.remoteWebUrl&&<button className="quiet-button" onClick={()=>onOpenRemote(repository.remoteWebUrl!)}><ExternalLink size={13}/>打开仓库</button>}</div>
    {repository.provider==='github'&&!delivery.authenticated&&<div className="repository-auth-help"><p>{delivery.message}</p><p>在本机终端运行 <code>gh auth login</code>，完成后刷新。</p><button className="quiet-button" onClick={()=>onOpenRemote('https://cli.github.com/')}><ExternalLink size={13}/>GitHub CLI 安装指南</button></div>}
    {!!delivery.errors?.length&&<div role="alert">{delivery.errors.map(error=><p key={error}>{error}</p>)}</div>}
    {pr?<section className="repository-pr"><header><span><GitPullRequest size={15}/><b>#{pr.number} {pr.title}</b></span><button className="quiet-button" onClick={()=>onOpenRemote(pr.url)}><ExternalLink size={13}/>查看 PR</button></header><p>{pr.headRefName} → {pr.baseRefName} · {pr.isDraft?'草稿':pr.state} · {pr.reviewDecision||'等待评审'}</p><ul>{pr.checks.map(check=><li key={check.name}><span>{check.name}</span><small>{check.conclusion||check.status}</small>{check.url&&<button className="quiet-button" onClick={()=>onOpenRemote(check.url!)}>详情</button>}</li>)}</ul></section>:<p className="repository-no-pr">{delivery.authenticated?'当前分支没有 PR':delivery.message}</p>}
    {!!delivery.workflowRuns.length&&<section><h3>最近检查</h3><ul>{delivery.workflowRuns.map(run=><li key={run.id}><span>{run.workflowName} · {run.title}</span><small>{run.conclusion||run.status}</small><button className="quiet-button" onClick={()=>onOpenRemote(run.url)}>详情</button></li>)}</ul></section>}
    {githubRepairDraft(repository,delivery)&&<button className="quiet-button" disabled={busy} onClick={onRepair}><RotateCcw size={13}/>创建修复任务草稿</button>}
    <GitHubFollowupPanel repository={repository} delivery={delivery} busy={busy} onOpenRun={onOpenRun} onOpenRemote={onOpenRemote} onRefresh={onRefresh}/>
  </section>
}
