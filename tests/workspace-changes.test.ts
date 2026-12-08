import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { readWorkspaceChanges, parseNumstat } from '../src/main/workspace/changes'
const git=(root:string,...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'})
function fixture(){const root=mkdtempSync(join(tmpdir(),'foreman-context-changes-'));git(root,'init','-b','main');git(root,'config','user.name','Foreman');git(root,'config','user.email','fixture@example.com');return root}
describe('workspace change context',()=>{
  it('counts staged, unstaged, untracked, unicode and binary files without modifying the real index',async()=>{
    const root=fixture(), unicodeName=process.platform==='win32'?'新增 文件.md':'新增\t文件.md'
    try{
      writeFileSync(join(root,'first.txt'),'old\n');git(root,'add','.');git(root,'commit','-m','baseline')
      writeFileSync(join(root,'first.txt'),'new\n');git(root,'add','first.txt');writeFileSync(join(root,'first.txt'),'new\nsecond\n')
      writeFileSync(join(root,unicodeName),'reference\n');writeFileSync(join(root,'image.bin'),Buffer.from([0,1,2,3]))
      const before=readFileSync(join(root,'.git/index')),status=git(root,'status','--porcelain=v1','-z')
      const result=await readWorkspaceChanges(root)
      expect(result).toMatchObject({filesChanged:3,additions:3,deletions:1,truncated:false})
      expect(result.files).toContainEqual({path:'image.bin',additions:0,deletions:0,binary:true})
      expect(result.files?.some(file=>file.path===unicodeName)).toBe(true)
      expect(readFileSync(join(root,'.git/index'))).toEqual(before);expect(git(root,'status','--porcelain=v1','-z')).toBe(status)
    }finally{rmSync(root,{recursive:true,force:true})}
  })
  it('handles unborn repositories and makes truncation explicit while keeping the full inventory',async()=>{
    const root=fixture()
    try{
      writeFileSync(join(root,'initial.txt'),'first\nsecond\n')
      const result=await readWorkspaceChanges(root,'HEAD',30)
      expect(result).toMatchObject({filesChanged:1,additions:2,deletions:0,truncated:true})
      expect(result.files?.[0].path).toBe('initial.txt');expect(existsSync(join(root,'.git/index'))).toBe(false)
      expect(parseNumstat('1\t2\t\0old.txt\0new.txt\0-\t-\tbinary.bin\0')).toEqual([{path:'new.txt',oldPath:'old.txt',additions:1,deletions:2,binary:false},{path:'binary.bin',additions:0,deletions:0,binary:true}])
    }finally{rmSync(root,{recursive:true,force:true})}
  })
})
