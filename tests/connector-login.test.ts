import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectorLoginService, loginScript } from '../src/main/connector-login'
import { connectorLoginGuide, connectorNeedsLogin } from '../src/shared/connector-login'
import type { ExecutorKind, ModelCapabilityScan } from '../src/shared/contracts'

const folders:string[]=[]
afterEach(async()=>{await Promise.all(folders.splice(0).map(path=>rm(path,{recursive:true,force:true})))})
async function setup(platform:NodeJS.Platform='darwin') {
  const root=await mkdtemp(join(tmpdir(),'foreman-login-'));folders.push(root)
  const launch=vi.fn(async()=>{})
  const openDesktop=vi.fn(async()=> '')
  const deps={ platform,env:{HOME:root,PATH:'/usr/bin:/bin'},launch,openDesktop,
    probe:vi.fn(async()=>({installed:true,executable:"/vendor/CLI folder/tool's cli"})),
    desktop:vi.fn(async()=>({kind:'zcode' as const,installed:true,appName:'ZCode',appPath:'/Applications/ZCode.app',handoff:'launcher' as const,message:''})) }
  return {root,launch,openDesktop,deps,service:new ConnectorLoginService(join(root,'launchers'),deps)}
}

describe('connector login routes',()=>{
  it.each(['codex','claude','opencode','gemini','antigravity','cursor'] as const)('prepares %s official interactive login and waits for a fresh check',async kind=>{
    const {root,launch,service}=await setup()
    const result=await service.start(kind,root)
    expect(result).toMatchObject({opened:true,route:'terminal'})
    expect(result.message).toContain('重新检测')
    expect(result.message).not.toContain('已登录')
    const [command,args,cwd]=launch.mock.calls[0] as unknown as [string,string[],string]
    expect(command).toBe('/usr/bin/open')
    expect(args.slice(0,2)).toEqual(['-a','Terminal'])
    expect(cwd).toBe(root)
    const script=await readFile(args[2],'utf8')
    expect(script).toContain("'/vendor/CLI folder/tool'\\''s cli'")
    for(const arg of connectorLoginGuide(kind).args)expect(script).toContain(`'${arg}'`)
    if(process.platform!=='win32')expect((await stat(args[2])).mode & 0o777).toBe(0o700)
    expect(service.command(kind)).toBe(connectorLoginGuide(kind).command)
    expect(new URL(service.helpUrl(kind)).protocol).toBe('https:')
    expect(new URL(service.installHelpUrl(kind)).protocol).toBe('https:')
  })

  it('opens ZCode directly without starting a CLI or copying a task prompt',async()=>{
    const {service,root,deps,openDesktop,launch}=await setup()
    expect(await service.start('zcode',root)).toMatchObject({opened:true,route:'desktop'})
    expect(openDesktop).toHaveBeenCalledWith('/Applications/ZCode.app')
    expect(deps.probe).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  })

  it('does not claim an opened login when installation or terminal launch fails',async()=>{
    const {service,root,deps,launch}=await setup()
    deps.probe.mockResolvedValueOnce({installed:false,executable:'absent'})
    await expect(service.start('cursor',root)).rejects.toThrow('未检测到')
    expect(launch).not.toHaveBeenCalled()
    launch.mockRejectedValueOnce(new Error('Terminal unavailable'))
    await expect(service.start('cursor',root)).rejects.toThrow('Terminal unavailable')
  })

  it('rejects unsupported connector names and arbitrary URLs before launching anything',async()=>{
    const {service,root,launch,deps}=await setup()
    for(const kind of ['custom','__proto__','constructor','cursor; echo injected','https://example.invalid']){
      await expect(service.start(kind as ExecutorKind,root)).rejects.toThrow('不支持')
      expect(()=>service.helpUrl(kind as ExecutorKind)).toThrow('不支持')
      expect(()=>service.installHelpUrl(kind as ExecutorKind)).toThrow('不支持')
    }
    expect(launch).not.toHaveBeenCalled();expect(deps.probe).not.toHaveBeenCalled()
  })

  it('passes the workspace separately from the Windows login command',async()=>{
    const {service,root,deps,launch}=await setup('win32')
    deps.probe.mockResolvedValue({installed:true,executable:'C:\\CLI Tools\\cursor-agent.cmd'})
    await service.start('cursor',root)
    const [command,args,cwd]=launch.mock.calls[0] as unknown as [string,string[],string]
    expect(command).toBe('cmd.exe')
    expect(args.slice(0,3)).toEqual(['/d','/s','/k'])
    expect(args[3]).toContain('"C:\\CLI Tools\\cursor-agent.cmd" "login"')
    expect(args[3]).not.toContain(root);expect(cwd).toBe(root)
  })

  it('executes a generated login script without evaluating special characters in executable paths or workspaces',async()=>{
    if(process.platform==='win32')return
    const {root}=await setup()
    const workspace=join(root,"space ' $(touch NOT_ALLOWED) `literal`")
    const bin=join(root,"cli ' $literal")
    await mkdir(workspace)
    const record=join(root,'received.json')
    await writeFile(bin,`#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(record)},JSON.stringify({args:process.argv.slice(2),cwd:process.cwd()}))`)
    await chmod(bin,0o700)
    const file=join(root,'login.command')
    await writeFile(file,loginScript(bin,['auth','login'],workspace,process.env.PATH??'','Test CLI'))
    await new Promise<void>((done,reject)=>{const child=spawn('/bin/bash',[file],{stdio:'ignore'});child.once('error',reject);child.once('close',code=>code===0?done():reject(new Error(String(code))))})
    expect(JSON.parse(await readFile(record,'utf8'))).toEqual({args:['auth','login'],cwd:await realpath(workspace)})
    await expect(stat(join(workspace,'NOT_ALLOWED'))).rejects.toThrow()
  })

  it('offers login only for authentication failures, not quota and network failures or successful old checks',()=>{
    const scan:ModelCapabilityScan={checkedAt:'',models:[{kind:'cursor',model:'connector-default',roles:[],availability:'unavailable',supportedEfforts:[],message:'',checks:[{kind:'cursor',model:'connector-default',effort:'default',available:false,category:'authentication',message:'authentication required',checkedAt:'',cached:false}]}]}
    expect(connectorNeedsLogin('cursor',scan)).toBe(true)
    expect(connectorNeedsLogin('gemini',scan)).toBe(false)
    scan.models[0].checks[0].category='api';expect(connectorNeedsLogin('cursor',scan)).toBe(false)
    scan.models[0].checks[0].category='quota';expect(connectorNeedsLogin('cursor',scan)).toBe(false)
    scan.models[0].availability='available';scan.models[0].checks[0].category='authentication';expect(connectorNeedsLogin('cursor',scan)).toBe(false)
  })
})
