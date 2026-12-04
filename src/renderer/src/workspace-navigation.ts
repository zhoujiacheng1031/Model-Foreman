import type { RunSummary } from '../../shared/contracts'
import type { WorkspaceActivity } from './ide-workspace'

export const workspaceNavigation = [
  {id:'conversations',label:'主对话'}, {id:'tasks',label:'任务'},
  {id:'explorer',label:'文件'}, {id:'scm',label:'变更'},
  {id:'goals',label:'目标'}, {id:'memory',label:'记忆'}
] as const

export function primaryActivity(activity: WorkspaceActivity) {
  return activity
}

/** Entering from a task follows its live worktree; mode changes keep the chosen scope. */
export function workspaceEntryScope(current: string, fromTask: boolean, run: RunSummary|undefined, workspace: string) {
  if (!fromTask) return current
  return run?.workspace===workspace&&run.executionWorkspace&&(run.resolution??'open')==='open'?run.id:''
}

export function taskNextAction(run: Pick<RunSummary,'status'|'resolution'>) {
  if(run.resolution==='merged'||run.resolution==='discarded')return '查看记录'
  if(run.status==='awaiting_approval')return '检查计划'
  if(run.status==='awaiting_review_approval')return '检查审核'
  if(run.status==='completed')return '检查并交付'
  if(run.status==='failed')return '检查并恢复'
  if(run.status==='paused')return '检查并继续'
  return '查看进度'
}
