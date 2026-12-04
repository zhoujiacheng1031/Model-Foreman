import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { WorkspaceFiles, workspaceFileRoot } from '../src/main/workspace/files'

describe('workspace file access',()=>{
  it('lists real project directories and reads bounded text without exposing Git/internal worktrees',async()=>{
    const root=await mkdtemp(join(tmpdir(),'foreman-files-'))
    try{
      await mkdir(join(root,'src'));await mkdir(join(root,'.git'));await mkdir(join(root,'.foreman'))
      await writeFile(join(root,'src','hello.ts'),'export const text = "你好"\n')
      const files=new WorkspaceFiles(async()=>root),input={workspace:root,path:''}
      expect((await files.list(input)).entries.map(entry=>entry.name)).toEqual(['src'])
      const child=(await files.list({...input,path:'src'})).entries[0]
      expect(child.path).toBe('src/hello.ts')
      expect((await files.read({...input,path:child.path})).text).toContain('你好')
      await writeFile(join(root,'big.txt'),'a'.repeat(300_000));const large=await files.read({...input,path:'big.txt'})
      expect(large.bytes).toBe(300_000);expect(large.truncated).toBe(true);expect(large.text.length).toBe(262144)
      await writeFile(join(root,'binary'),Buffer.from([1,0,2]));expect((await files.read({...input,path:'binary'})).binary).toBe(true)
    }finally{await rm(root,{recursive:true,force:true})}
  })
  it('authorizes only the active source root and its still-managed open task worktree',async()=>{
    const run={id:'task',workspace:'/project',executionWorkspace:'/worktree',resolution:'open'} as import('../src/shared/contracts').RunSummary
    const validated:string[]=[]
    const get=(id:string)=>id==='task'?run:undefined,inspect=async(id:string)=>{validated.push(id)}
    expect(await workspaceFileRoot({workspace:'/project',path:''},'/project',get,inspect)).toBe('/project')
    expect(await workspaceFileRoot({workspace:'/project',runId:'task',path:''},'/project',get,inspect)).toBe('/worktree')
    expect(validated).toEqual(['task'])
    for(const input of [{workspace:'/foreign',runId:'task',path:''},{workspace:'/project',runId:'unknown',path:''}])await expect(workspaceFileRoot(input,'/project',get,inspect)).rejects.toThrow()
    run.resolution='merged';await expect(workspaceFileRoot({workspace:'/project',runId:'task',path:''},'/project',get,inspect)).rejects.toThrow('不可用')
    run.resolution='open';await expect(workspaceFileRoot({workspace:'/project',runId:'task',path:''},'/project',get,async()=>{throw Error('worktree replaced')})).rejects.toThrow('worktree replaced')
  })
  it('rejects traversal, links and unauthorized roots before file access',async()=>{
    const root=await mkdtemp(join(tmpdir(),'foreman-file-boundary-'))
    try{
      const files=new WorkspaceFiles(async request=>{if(request.workspace!==root||request.runId==='foreign')throw Error('unauthorized');return root})
      await writeFile(join(root,'inside'),'safe');await symlink(join(root,'inside'),join(root,'linked'));await symlink(tmpdir(),join(root,'outside'))
      for(const path of ['../secret','/etc/passwd','.git/config','.foreman/worktrees/x','outside/secret','linked'])await expect(files.read({workspace:root,path})).rejects.toThrow()
      await expect(files.list({workspace:root,runId:'foreign',path:''})).rejects.toThrow('unauthorized')
      await expect(files.list({workspace:'foreign',path:''})).rejects.toThrow('unauthorized')
      expect((await files.list({workspace:root,path:''})).entries.find(entry=>entry.name==='linked')?.kind).toBe('symlink')
    }finally{await rm(root,{recursive:true,force:true})}
  })
})
