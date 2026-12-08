import { rmSync } from './helpers/database'
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ForemanDatabase, defaultSettings } from './helpers/database'
import { ProcessExecutor } from '../src/main/executors/process-executor'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { buildCliEnvironment } from '../src/main/executors/cli-environment'
import { resolveExecutable } from '../src/main/executors/executable-locator'
import { connectorProtocolArguments } from '../src/main/executors/connector-context'
import { connectorEnabled, preferredModels } from '../src/shared/connector-preferences'
import { appSettingsSchema } from '../src/main/validation'
import { ModelRuntimeGate } from '../src/main/model-runtime'
import { nativeConnectionReady, finishOnboarding } from '../src/renderer/src/onboarding-state'
import type { AgentExecutor } from '../src/main/executors/types'
import type { ConnectorPreferences, ExecutorCapability } from '../src/shared/contracts'

const models=[{id:'a',label:'A',efforts:['high'] as const,source:'discovered' as const},{id:'b',label:'B',efforts:['high'] as const,source:'discovered' as const},{id:'c',label:'C',efforts:['high'] as const,source:'discovered' as const}].map(value=>({...value,efforts:[...value.efforts]}))

describe('connector preferences affect real consumers',()=>{
  it('hides disabled clients, applies favorite priority and respects a saved order without rewriting roles',()=>{
    const settings=defaultSettings('/repo'),roles=structuredClone(settings.roles)
    settings.connectors={codex:{enabled:true,hiddenModels:['a'],favoriteModels:['c'],modelOrder:['b','c','a']}}
    expect(preferredModels(settings,'codex',models).map(model=>model.id)).toEqual(['c','b'])
    settings.connectors.codex!.enabled=false
    expect(connectorEnabled(settings,'codex')).toBe(false)
    expect(preferredModels(settings,'codex',models)).toEqual([])
    expect(settings.roles).toEqual(roles)
  })
  it('validates runtime paths, variable names and arguments at the main-process boundary',()=>{
    const settings=defaultSettings('/repo')
    expect(appSettingsSchema.safeParse({...settings,connectors:{codex:{enabled:true,binaryPath:'relative/codex'}}}).success).toBe(false)
    expect(appSettingsSchema.safeParse({...settings,connectors:{codex:{enabled:true,environment:{'INVALID-NAME':'value'}}}}).success).toBe(false)
    for(const argument of ['--listen','--dangerously-bypass-approvals-and-sandbox','sandbox_mode="danger-full-access"'])expect(appSettingsSchema.safeParse({...settings,connectors:{codex:{enabled:true,launchArgs:[argument]}}}).success).toBe(false)
    expect(appSettingsSchema.safeParse({...settings,connectors:{codex:{enabled:true,binaryPath:'/bin/codex',homePath:'/tmp/account',environment:{BASE_URL:'https://example.test'}}}}).success).toBe(true)
  })
})

describe('native runtime configuration ownership',()=>{
  const executor=(kind:'codex'|'claude',observe:()=>void):AgentExecutor=>({kind,async probe(){await Promise.resolve();observe();return {installed:true,executable:resolveExecutable(kind),version:'fixture'}},async preflight(){observe()},async execute(){await Promise.resolve();observe();return {output:'ok',exitCode:0}},cancel(){}})
  it('keeps concurrent clients isolated across awaits, including native discovery and protocol arguments',async()=>{
    const observations:{kind:string;binary:string;value:string|undefined;home:string|undefined;args:string[]}[]=[]
    const observe=(kind:'codex'|'claude')=>()=>observations.push({kind,binary:resolveExecutable(kind),value:buildCliEnvironment({}).FOREMAN_TEST_VALUE,home:buildCliEnvironment({}).CODEX_HOME,args:connectorProtocolArguments(['app-server'])})
    const registry=new ExecutorRegistry([executor('codex',observe('codex')),executor('claude',observe('claude'))])
    registry.setConnectorPreferences(kind=>({enabled:true,binaryPath:`/fixture/${kind}`,homePath:kind==='codex'?'/fixture/codex-home':undefined,environment:{FOREMAN_TEST_VALUE:kind},launchArgs:['-c','model_provider="fixture"']}))
    await Promise.all([registry.get('codex').probe(),registry.get('claude').probe()])
    expect(observations).toEqual(expect.arrayContaining([{kind:'codex',binary:'/fixture/codex',value:'codex',home:'/fixture/codex-home',args:['app-server','-c','model_provider="fixture"']},{kind:'claude',binary:'/fixture/claude',value:'claude',home:undefined,args:['app-server']}]))
    expect(buildCliEnvironment({}).FOREMAN_TEST_VALUE).toBeUndefined()
  })
  it('blocks both preflight and execution when disabled, while retaining read-only physical discovery',async()=>{
    let calls=0
    const registry=new ExecutorRegistry([executor('codex',()=>calls++)])
    registry.setConnectorPreferences(()=>({enabled:false}))
    await expect(registry.get('codex').preflight!({model:'a',effort:'high',workspace:'/repo'})).rejects.toThrow('已停用')
    await expect(registry.get('codex').execute({runId:'fixture',role:'planner',model:'a',effort:'high',workspace:'/repo',prompt:'test',emit(){}})).rejects.toThrow('已停用')
    expect(calls).toBe(0)
    await registry.get('codex').probe();expect(calls).toBe(1)
  })
  it('rejects a successful check if the account changed while it was pending',async()=>{
    let preferences:ConnectorPreferences={enabled:true,homePath:'/account-a'}
    let release!:()=>void,started!:()=>void
    const entered=new Promise<void>(resolve=>{started=resolve}),pending=new Promise<void>(resolve=>{release=resolve})
    const native:AgentExecutor={kind:'codex',async probe(){return {installed:true,executable:'codex',version:'fixture'}},async preflight(){started();await pending},async execute(){return {output:'ok',exitCode:0}},cancel(){}}
    const registry=new ExecutorRegistry([native]);registry.setConnectorPreferences(()=>preferences)
    const gate=new ModelRuntimeGate(registry),check=gate.check({executor:'codex',model:'a',effort:'high'},'/repo'),second=gate.check({executor:'codex',model:'a',effort:'high'},'/repo')
    await entered;preferences={...preferences,homePath:'/account-b'};release()
    for(const status of await Promise.all([check,second]))expect(status).toMatchObject({available:false,message:'连接器运行配置已变化，请重新验证当前连接。'})
  })
  it('does not reuse successful capability evidence after changing an account directory',async()=>{
    let preferences:ConnectorPreferences={enabled:true,homePath:'/account-a'},probes=0
    const registry=new ExecutorRegistry([executor('codex',()=>probes++)]);registry.setConnectorPreferences(()=>preferences)
    const gate=new ModelRuntimeGate(registry),config={executor:'codex' as const,model:'a',effort:'high' as const}
    expect((await gate.check(config,'/repo')).available).toBe(true)
    const previous=probes
    expect((await gate.check(config,'/repo')).cached).toBe(true)
    preferences={...preferences,homePath:'/account-b'}
    expect((await gate.check(config,'/repo')).cached).toBe(false)
    expect(probes).toBeGreaterThan(previous)
  })
})

describe('encrypted connector environment persistence',()=>{
  it('keeps secrets out of the public settings row and atomically restores them on reopen',()=>{
    const folder=mkdtempSync(join(tmpdir(),'foreman-connector-config-')),file=join(folder,'test.db')
    let encrypted=''
    const codec={encrypt:(value:string)=>{encrypted=value;return 'fixture-os-protected'},decrypt:(value:string)=>{expect(value).toBe('fixture-os-protected');return encrypted}}
    try{
      const db=new ForemanDatabase(file,'/repo',codec),settings=db.getSettings()
      settings.connectors={codex:{enabled:true,environment:{OPENAI_API_KEY:'fixture-secret-never-in-public-row'}}}
      db.saveSettings(settings)
      const sql=new DatabaseSync(file),publicRow=sql.prepare('SELECT value FROM settings WHERE key=?').get('app') as {value:string},secretRow=sql.prepare('SELECT value FROM settings WHERE key=?').get('connector-environment') as {value:string}
      expect(publicRow.value).not.toContain('fixture-secret-never-in-public-row');expect(secretRow.value).toBe('fixture-os-protected');sql.close()
      expect(new ForemanDatabase(file,'/repo',codec).getSettings().connectors?.codex?.environment).toEqual(settings.connectors.codex!.environment)
      expect(()=>new ForemanDatabase(':memory:','/repo').saveSettings(settings)).toThrow('系统凭据存储')
      settings.connectors.codex!.environment={};db.saveSettings(settings)
      expect(db.getSettings().connectors?.codex?.environment).toEqual({})
    }finally{rmSync(folder,{recursive:true,force:true})}
  })
})

describe('configured credentials stay out of execution logs',()=>{
  it('redacts even when a CLI splits a credential across output chunks',async()=>{
    const folder=mkdtempSync(join(tmpdir(),'foreman-private-output-')),script=join(folder,'fixture.cjs'),secret='test-sensitive-connector-value',events:string[]=[]
    writeFileSync(script,`const value=process.env.FOREMAN_TEST_SECRET;process.stdout.write(value.slice(0,9));setTimeout(()=>{process.stdout.write(value.slice(9));process.stderr.write(value)},10)`)
    class Fixture extends ProcessExecutor implements AgentExecutor {
      readonly kind='claude' as const
      async probe(){return {installed:true,executable:process.execPath,version:'fixture'}}
      execute(request:Parameters<AgentExecutor['execute']>[0]){return this.runProcess(process.execPath,[script],request)}
      protected extractOutput(text:string){return text}
    }
    try{
      const registry=new ExecutorRegistry([new Fixture()]);registry.setConnectorPreferences(()=>({enabled:true,environment:{FOREMAN_TEST_SECRET:secret}}))
      const result=await registry.get('claude').execute({runId:'private-fixture',role:'planner',model:'fixture',effort:'high',workspace:folder,prompt:'',emit:event=>events.push(event.message)})
      expect(result.output).toBe('••••');expect(events.join('')).not.toContain(secret);expect(events.join('')).not.toContain(secret.slice(0,9))
    }finally{rmSync(folder,{recursive:true,force:true})}
  })
})

describe('setup without mandatory paid prompts',()=>{
  it('accepts only an authenticated native catalog entry with the exact effort; errors and hidden clients stay blocked',()=>{
    const settings=defaultSettings('/repo'),choice={executor:'codex' as const,model:'a',effort:'high' as const}
    const capability:ExecutorCapability={kind:'codex',installed:true,executable:'codex',version:'fixture',authenticated:true,authenticationMessage:'',connection:{transport:'app-server',state:'connected',models,authMethods:[],checkedAt:'',message:'ready'}}
    expect(nativeConnectionReady(settings,choice,[capability])).toBe(true)
    expect(finishOnboarding(settings,choice,undefined,true,false,[capability]).onboarding?.status).toBe('completed')
    expect(nativeConnectionReady(settings,{...choice,model:'missing'},[capability])).toBe(false)
    expect(nativeConnectionReady(settings,{...choice,effort:'low'},[capability])).toBe(false)
    expect(nativeConnectionReady(settings,choice,[{...capability,connection:{...capability.connection!,state:'error'}}])).toBe(false)
    settings.connectors={codex:{enabled:false}}
    expect(nativeConnectionReady(settings,choice,[capability])).toBe(false)
  })
})
