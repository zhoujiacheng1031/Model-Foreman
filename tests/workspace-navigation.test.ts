import { describe, expect, it } from 'vitest'
import { primaryActivity, taskNextAction, workspaceEntryScope, workspaceNavigation } from '../src/renderer/src/workspace-navigation'
import { curatedSourceIds, knowledgeMatches, sameCurationSource } from '../src/renderer/src/project-knowledge'
import type { MemoryEntry, RunSummary } from '../src/shared/contracts'

const run:RunSummary={id:'task',workspace:'/project',title:'Fix',objective:'Fix',status:'awaiting_approval',createdAt:'',updatedAt:'',executionWorkspace:'/worktree',resolution:'open'}
const entry:MemoryEntry={id:'source',workspace:'/project',kind:'lesson',title:'Lesson',content:'Reusable',status:'candidate',sourceRunId:'task',sourceCommit:'abc',sourceFiles:[],confidence:.9,usageCount:0,createdAt:'',updatedAt:''}

describe('project navigation and state ownership',()=>{
  it('keeps the original six destinations independently reachable',()=>{
    expect(workspaceNavigation.map(item=>item.label)).toEqual(['主对话','任务','文件','变更','目标','记忆'])
    expect(primaryActivity('goals')).toBe('goals')
    expect(primaryActivity('scm')).toBe('scm')
    expect(primaryActivity('settings')).toBe('settings')
  })
  it('follows a live task when entering inspection and preserves an explicit source scope between modes',()=>{
    expect(workspaceEntryScope('',true,run,'/project')).toBe('task')
    expect(workspaceEntryScope('',false,run,'/project')).toBe('')
    expect(workspaceEntryScope('other',false,run,'/project')).toBe('other')
    expect(workspaceEntryScope('old',true,{...run,resolution:'merged'},'/project')).toBe('')
    expect(workspaceEntryScope('old',true,run,'/another-project')).toBe('')
    expect(workspaceEntryScope('old',true,{...run,executionWorkspace:undefined},'/project')).toBe('')
  })
  it('never offers approval or delivery for resolved tasks and distinguishes both approval gates',()=>{
    expect(taskNextAction(run)).toBe('检查计划')
    expect(taskNextAction({...run,status:'awaiting_review_approval'})).toBe('检查审核')
    expect(taskNextAction({...run,status:'completed'})).toBe('检查并交付')
    expect(taskNextAction({...run,status:'completed',resolution:'merged'})).toBe('查看记录')
    expect(taskNextAction({...run,resolution:'discarded'})).toBe('查看记录')
  })
})
describe('project knowledge archive and curation',()=>{
  it('keeps superseded/merged sources in archive instead of the revalidation queue',()=>{
    expect(knowledgeMatches({...entry,status:'superseded'},'archived')).toBe(true)
    expect(knowledgeMatches({...entry,status:'superseded'},'stale')).toBe(false)
    expect(knowledgeMatches({...entry,status:'expired'},'stale')).toBe(true)
    expect(curatedSourceIds([entry,{...entry,id:'merged',sourceRef:'curated:source,other'}])).toEqual(new Set(['source','other']))
  })
  it('allows batch curation only for the same project, task and commit',()=>{
    expect(sameCurationSource(entry,{...entry,id:'other'})).toBe(true)
    expect(sameCurationSource(entry,{...entry,sourceRunId:'different'})).toBe(false)
    expect(sameCurationSource(entry,{...entry,sourceCommit:'new'})).toBe(false)
    expect(sameCurationSource(entry,{...entry,workspace:'/another'})).toBe(false)
  })
})
