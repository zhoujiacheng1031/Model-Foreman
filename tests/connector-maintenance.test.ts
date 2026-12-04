import { mkdtemp, mkdir, readFile, writeFile, chmod, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectorMaintenanceService, compareConnectorVersions, updateScript } from '../src/main/connector-maintenance'
import { maintenanceGuide } from '../src/shared/connector-maintenance'
import { connectorDesktopHelpUrl } from '../src/shared/connector-login'
import { AgentEnvironmentService, desktopVersion } from '../src/main/agent-environment'
import { ExecutorRegistry } from '../src/main/executors/registry'
import type { ExecutorKind } from '../src/shared/contracts'
import type { ExecuteRequest } from '../src/main/executors/types'

const folders:string[]=[]
afterEach(async()=>{await Promise.all(folders.splice(0).map(p=>rm(p,{recursive:true,force:true})))})
async function fixture(executable='/local/bin/claude') {
  const root=await mkdtemp(join(tmpdir(),'foreman-maintenance-'));folders.push(root)
  const probe=vi.fn(async(_kind:ExecutorKind)=>({installed:true,executable,version:'1.2.0'}))
  const busy=vi.fn(()=>false), launch=vi.fn(async()=>{}), run=vi.fn(async(_command:string,_args:string[],_cwd:string,_env:NodeJS.ProcessEnv,_output:(text:string)=>void)=>0)
  const fetcher=vi.fn<typeof fetch>(async()=>new Response(JSON.stringify({tag_name:'v1.3.0',prerelease:false,draft:false})))
  const deps={probe,busy,launch,run,fetch:fetcher,realpath:async(p:string)=>p,findCommand:(name:string)=>'/tools/'+name,env:{PATH:'/tools',API_TOKEN:'PRIVATE_TEST_TOKEN'},platform:'darwin' as NodeJS.Platform}
  return {root,probe,busy,launch,run,fetcher,deps,service:new ConnectorMaintenanceService(join(root,'scripts'),deps)}
}
async function finished(service:ConnectorMaintenanceService,kind:ExecutorKind) {
  const deadline=Date.now()+4000
  while(Date.now()<deadline){const state=await service.inspect(kind);if(['completed','failed'].includes(state.job?.status??''))return state;await new Promise(r=>setTimeout(r,10))}
  throw Error('Update fixture timed out')
}
describe('connector maintenance',()=>{
  it.each([
    ['codex-cli 0.162.1','rust-v0.172.0',-1],['Claude Code 2.1.334','v2.1.334',0],['1.0.0-beta.1','1.0.0',-1],['2.0.0','1.99.99',1],['unknown','1.0.0',undefined],['1.0.0','2.0.0-preview',undefined]
  ] as const)('compares %s with %s without lexicographic or prerelease mistakes',(a,b,result)=>expect(compareConnectorVersions(a,b)).toBe(result))
  it('keeps local probing offline and distinguishes published releases, unknown versions and check failures',async()=>{
    const {service,fetcher,probe}=await fixture()
    const initial=await service.inspect('claude');expect(initial.status).toBe('unchecked');expect(initial.message).toContain('排队');expect(fetcher).not.toHaveBeenCalled()
    expect(await service.inspect('claude',true)).toMatchObject({status:'update_available',latestVersion:'1.3.0',currentVersion:'1.2.0'})
    expect(fetcher.mock.calls[0][0]).toBe(maintenanceGuide('claude').release)
    probe.mockResolvedValue({installed:true,executable:'/local/bin/claude',version:'unknown'})
    expect((await service.inspect('claude',true)).status).toBe('unknown_version')
    fetcher.mockRejectedValueOnce(Error('offline'))
    expect((await service.inspect('claude',true)).status).toBe('check_failed')
  })
  it('does not label draft, preview, malformed or rate-limited feeds as current',async()=>{
    const {service,fetcher}=await fixture()
    for(const body of [{tag_name:'v9.0.0',prerelease:true},{tag_name:'v9.0.0',draft:true},{tag_name:'v9.0.0-beta.1'},{tag_name:'unknown'}]){
      fetcher.mockResolvedValueOnce(new Response(JSON.stringify(body)))
      expect((await service.inspect('codex',true)).status).toBe('check_failed')
    }
    fetcher.mockResolvedValueOnce(new Response('{}',{status:403}));expect((await service.inspect('codex',true)).status).toBe('check_failed')
  })
  it.each([
    ['codex','/opt/homebrew/Caskroom/codex/0.1/codex','brew upgrade --cask codex'],
    ['gemini','/opt/homebrew/Cellar/gemini-cli/1.0/bin/gemini','brew upgrade gemini-cli'],
    ['claude','/opt/homebrew/Caskroom/claude-code@latest/1.0/claude','brew upgrade claude-code@latest'],
    ['codex','/usr/lib/node_modules/@openai/codex/bin/codex','npm install -g @openai/codex@latest'],
    ['gemini','C:\\Users\\user\\AppData\\Roaming\\npm\\gemini.cmd','npm install -g @google/gemini-cli@latest'],
    ['claude','C:\\Users\\user\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode\\claude.exe','winget upgrade --id Anthropic.ClaudeCode --exact'],
    ['claude','/home/user/.local/bin/claude','claude update'],['opencode','/home/user/.opencode/bin/opencode','opencode upgrade'],
    ['antigravity','/home/user/.local/bin/agy','agy update'],['cursor','/home/user/.local/bin/agent','agent update']
  ] as const)('derives the %s update from its actual installation path',async(kind,path,command)=>{
    const {service}=await fixture(path);expect((await service.inspect(kind)).command).toBe(command)
  })
  it('resolves symlinks and never guesses npm for bundled, standalone or alternate-manager binaries',async()=>{
    const f=await fixture('/opt/homebrew/bin/codex');f.deps.realpath=async()=>'/opt/homebrew/Caskroom/codex/1.0/codex'
    expect((await f.service.inspect('codex')).method).toBe('Homebrew')
    for(const executable of ['/Applications/Codex.app/Contents/Resources/codex','/home/user/.bun/node_modules/@openai/codex/bin/codex','/home/user/standalone/codex']){
      const f=await fixture(executable);expect(await f.service.inspect('codex')).toMatchObject({canUpdate:false});expect(f.run).not.toHaveBeenCalled()
    }
    const unknown=await fixture('/opt/homebrew/Cellar/codex/1/bin/codex');unknown.deps.findCommand=name=>name
    expect((await unknown.service.inspect('codex')).canUpdate).toBe(false)
  })
  it('serializes updates, deduplicates rapid clicks, redacts streamed secrets and re-probes actual versions',async()=>{
    const f=await fixture();let release:()=>void=()=>{};let done=false
    f.deps.run=vi.fn(async(_command:string,_args:string[],_cwd:string,_env:NodeJS.ProcessEnv,output:(text:string)=>void)=>{output('PRIVATE_');output('TEST_TOKEN\nworking');if(!done)await new Promise<void>(r=>release=r);done=true;return 0})
    f.probe.mockImplementation(async kind=>({installed:true,executable:'/local/bin/'+kind,version:done?'1.3.0':'1.2.0'}))
    const [a,b]=await Promise.all([f.service.update('claude',f.root),f.service.update('claude',f.root)])
    expect(a.job?.id).toBe(b.job?.id)
    const queued=await f.service.update('cursor',f.root);expect(queued.job?.status).toBe('queued');expect(queued.job?.queuePosition).toBe(1)
    expect((await f.service.inspect('claude')).job?.log).toContain('••••');expect((await f.service.inspect('claude')).job?.log).not.toContain('PRIVATE_TEST_TOKEN')
    expect(f.service.isUpdating('claude')).toBe(true);expect(f.service.hasPendingUpdates()).toBe(true)
    const idle=f.service.whenIdle();release()
    expect(await finished(f.service,'claude')).toMatchObject({currentVersion:'1.3.0',job:{status:'completed',exitCode:0,currentVersion:'1.3.0'}})
    expect((await finished(f.service,'cursor')).job?.status).toBe('completed');expect(f.deps.run).toHaveBeenCalledTimes(2)
    await idle;expect(f.service.hasPendingUpdates()).toBe(false)
  })
  it('exposes failure and retry without claiming success or launching a duplicate terminal',async()=>{
    const f=await fixture();f.run.mockResolvedValueOnce(7)
    await f.service.update('claude',f.root)
    expect((await finished(f.service,'claude')).job).toMatchObject({status:'failed',exitCode:7})
    await f.service.update('claude',f.root);expect((await finished(f.service,'claude')).job?.status).toBe('completed')
    f.busy.mockReturnValue(true)
    await expect(f.service.update('claude',f.root)).rejects.toThrow('正在执行');await expect(f.service.openTerminal('cursor',f.root)).rejects.toThrow('正在执行')
    expect(f.launch).not.toHaveBeenCalled()
  })
  it('distinguishes a zero exit code from a confirmed client version',async()=>{
    const f=await fixture();let updated=false
    f.deps.run=vi.fn(async()=>{updated=true;return 0})
    f.probe.mockImplementation(async()=>({installed:true,executable:'/local/bin/claude',version:updated?'unknown':'1.2.0'}))
    await f.service.update('claude',f.root)
    const state=await finished(f.service,'claude')
    expect(state.job).toMatchObject({status:'completed',exitCode:0,currentVersion:'unknown'})
    expect(state.job?.message).toContain('无法确认')
  })
  it('never executes commands for absent or unsupported clients',async()=>{
    const f=await fixture();f.probe.mockResolvedValue({installed:false,executable:'absent',version:''})
    expect((await f.service.inspect('codex',true)).status).toBe('not_installed');expect(f.fetcher).not.toHaveBeenCalled()
    for(const kind of ['custom','__proto__','constructor','claude; touch x'])await expect(f.service.update(kind as ExecutorKind,f.root)).rejects.toThrow()
    await expect(f.service.update('claude',f.root)).rejects.toThrow('官方更新入口');expect(f.run).not.toHaveBeenCalled()
    expect(()=>connectorDesktopHelpUrl('gemini')).toThrow();expect(()=>connectorDesktopHelpUrl('custom')).toThrow()
  })
  it('uses a quoted terminal fallback and a Windows cmd file without mixing workspace text into a shell command',async()=>{
    const f=await fixture("/cli folder/tool's cli");await f.service.openTerminal('claude',f.root)
    const call=f.launch.mock.calls[0] as unknown as [string,string[],string]
    const script=await readFile(call[1][2],'utf8');expect(script).toContain("'/cli folder/tool'\\''s cli' 'update'");expect(script).toContain('update_status=$?')
    const win=await fixture('C:\\CLI Folder\\claude.cmd');win.deps.platform='win32';await win.service.openTerminal('claude',win.root)
    const args=win.launch.mock.calls[0] as unknown as [string,string[],string]
    expect(args[1].slice(0,3)).toEqual(['/d','/s','/k']);expect(args[1][3]).not.toContain(win.root);expect(args[2]).toBe(win.root)
    expect(updateScript('tool',['update'],f.root,'/bin','Test')).toContain('exit "$update_status"')
  })
  it('runs a real fixture executable with exact argv and preserves nonzero exit codes without installing software',async()=>{
    if(process.platform==='win32')return
    const f=await fixture(),file=join(f.root,"fake cli ' $(literal)"),record=join(f.root,'argv.json')
    await writeFile(file,`#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(record)},JSON.stringify(process.argv.slice(2)));console.log('fixture only');process.exit(4)`);await chmod(file,0o700)
    const service=new ConnectorMaintenanceService(join(f.root,'scripts'),{probe:async()=>({installed:true,executable:file,version:'1.0.0'}),busy:()=>false})
    await service.update('claude',f.root);const state=await finished(service,'claude')
    expect(JSON.parse(await readFile(record,'utf8'))).toEqual(['update']);expect(state.job).toMatchObject({status:'failed',exitCode:4});expect(state.job?.log).toContain('fixture only')
  })
  it('prevents execution and preflight through an updating executor',async()=>{
    const execute=vi.fn(async(_request:ExecuteRequest)=>({output:'',exitCode:0})),preflight=vi.fn(async()=>{})
    const registry=new ExecutorRegistry([{kind:'claude',probe:async()=>({installed:true,executable:'claude',version:'1.0.0',authenticationMessage:''}),execute,cancel:()=>{},preflight}])
    registry.setMaintenanceBlocker(()=>true)
    await expect(registry.get('claude').execute({runId:'fixture',role:'planner',model:'x',effort:'medium',prompt:'fixture',workspace:'/tmp',emit:()=>{}})).rejects.toThrow('正在更新')
    await expect(registry.get('claude').preflight!({model:'x',effort:'medium',workspace:'/tmp'})).rejects.toThrow('正在更新')
    expect(execute).not.toHaveBeenCalled();expect(preflight).not.toHaveBeenCalled()
  })
  it('reads desktop bundle versions and prioritizes Codex over the ChatGPT fallback',async()=>{
    const f=await fixture();for(const [name,version]of [['Codex.app','1.2.3'],['ChatGPT.app','9.0.0']]){await mkdir(join(f.root,name,'Contents'),{recursive:true});await writeFile(join(f.root,name,'Contents','Info.plist'),`<plist><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`)}
    expect(await desktopVersion(join(f.root,'Codex.app'))).toBe('1.2.3')
    expect((await new AgentEnvironmentService({applicationRoots:[f.root],home:f.root}).desktop('codex'))).toMatchObject({appName:'Codex',version:'1.2.3'})
    expect(await desktopVersion('/missing.app')).toBeUndefined()
  })
})
