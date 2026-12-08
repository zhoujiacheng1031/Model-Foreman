import { rm } from './helpers/database'
import { chmod, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { additionalCliKinds, connectorDefaultModelId } from '../src/shared/executors'
import { NativeCliExecutor, nativeCliInvocation, nativeCliFailure, parseNativeOutput } from '../src/main/executors/native-cli'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { ModelRuntimeGate } from '../src/main/model-runtime'
import { defaultSettings, ForemanDatabase } from './helpers/database'
import { appSettingsSchema } from '../src/main/validation'
import { resolveExecutable } from '../src/main/executors/executable-locator'
import { executorReadiness } from '../src/renderer/src/runtime-readiness'
import type { ExecuteRequest } from '../src/main/executors/types'

const folders:string[]=[]
afterEach(async () => { await Promise.all(folders.splice(0).map(folder => rm(folder,{recursive:true,force:true}))) })
async function fixture(kind: typeof additionalCliKinds[number], version = '1.0.0') {
  const folder=await mkdtemp(join(tmpdir(),'foreman-native-')); folders.push(folder)
const cli=join(folder,'fixture.cjs')
  await writeFile(cli,`#!/usr/bin/env node
const kind=${JSON.stringify(kind)}, args=process.argv.slice(2);
if(args.includes('--version')) {console.log(${JSON.stringify('fixture ')}+${JSON.stringify(version)});process.exit(0)}
if(args[0]==='status'){console.log(JSON.stringify({status:'unknown'}));process.exit(0)}
let input='';process.stdin.on('data',s=>input+=s);process.stdin.on('end',()=>{
const prompt=kind==='antigravity'?JSON.parse(input).message.content:input;
if(prompt==='wait'){console.error('ready');setInterval(()=>{},1000);return}
if(prompt==='error'){console.log(JSON.stringify({error:{message:'model not found Authorization: Bearer private-test-key'}}));return}
const response=JSON.stringify({prompt,cwd:process.cwd(),args});
if(kind==='opencode') {console.log(JSON.stringify({type:'text',part:{text:response}}));console.log(JSON.stringify({type:'step_finish',part:{reason:'stop',tokens:{input:7,output:3},cost:.01}}))}
else if(kind==='gemini') console.log(JSON.stringify({response,stats:{models:{test:{tokens:{prompt:7,candidates:3}}}}}));
else if(kind==='cursor') console.log(JSON.stringify({type:'result',is_error:false,result:response,usage:{input_tokens:7,output_tokens:3}}));
else console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response,usage:{input_tokens:7,output_tokens:3}}}));
});`)
  await chmod(cli,0o755)
  const launcher=process.platform==='win32'?join(folder,'fixture.cmd'):cli
  if(process.platform==='win32')await writeFile(launcher,`@echo off\r\n"${process.execPath}" "${cli}" %*\r\n`)
  const executor=new NativeCliExecutor(kind,()=>launcher)
  const request:ExecuteRequest={runId:'native-test',role:'planner',model:connectorDefaultModelId,effort:'default',prompt:'multiline\n$literal `input` 中文',workspace:folder,emit() {}}
  return {executor,request,folder}
}

describe('native connector integration', () => {
  it.each(additionalCliKinds.filter(kind=>kind!=='antigravity'))('preserves stdin, workspace, usage and role permissions for CLI compatibility %s', async kind => {
    const {executor,request}=await fixture(kind)
    const capability=await executor.probe()
    expect(capability.installed).toBe(true)
    expect('authenticated' in capability).toBe(false)
    expect(executorReadiness(kind,[{kind,...capability}]).state).toBe('pending')
    await executor.preflight({model:request.model,effort:'default',workspace:request.workspace})
    for (const role of ['planner','implementer','reviewer'] as const) {
      const result=await executor.execute({...request,role})
      const actual=JSON.parse(result.output)
      expect(actual.prompt).toBe(request.prompt)
      expect(await realpath(actual.cwd)).toBe(await realpath(request.workspace))
      expect(actual.args).not.toContain(connectorDefaultModelId)
      expect(result.usage).toMatchObject({inputTokens:7,outputTokens:3})
      expect(actual.args).toEqual(nativeCliInvocation(kind,request.model,role==='implementer',request.prompt).args)
    }
    await expect(executor.execute({...request,prompt:'error'})).rejects.toThrow('model not found')
    await expect(executor.execute({...request,prompt:'error'})).rejects.not.toThrow('private-test-key')
    await expect(executor.preflight({model:request.model,effort:'high',workspace:request.workspace})).rejects.toThrow('Unsupported reasoning effort')
  })

  it('pins explicit model IDs while keeping planning and review in non-writing modes', () => {
    for (const kind of additionalCliKinds) {
      const read=nativeCliInvocation(kind,'provider/model',false,'prompt'), write=nativeCliInvocation(kind,'provider/model',true,'prompt')
      expect(read.args).toContain('provider/model')
      expect(read.args).toContain('plan')
      expect(read.args).not.toContain('--auto')
      expect(read.args).not.toContain('--force')
      expect(write.args).toContain(kind==='opencode'?'build':kind==='gemini'?'auto_edit':kind==='cursor'?'--force':'accept-edits')
    }
  })

  it('uses a private OpenCode 2 process instead of leaving work on its shared background server', async () => {
    const {executor,request}=await fixture('opencode','2.0.21')
    await executor.probe()
    const result=await executor.execute(request)
    expect(JSON.parse(result.output).args[0]).toBe('--standalone')
  })

  it('rejects incomplete or failed JSON instead of mistaking process exit zero for a successful model call', () => {
    expect(nativeCliFailure('gemini','Please set an Auth method in your settings.json or specify GEMINI_API_KEY')).toContain('authentication required')
    for (const kind of additionalCliKinds) {
      expect(()=>parseNativeOutput(kind,'startup chatter only')).toThrow('完整')
      expect(()=>parseNativeOutput(kind,JSON.stringify({error:{message:'authentication required Bearer secret-value'}}))).toThrow('authentication required')
      expect(()=>parseNativeOutput(kind,JSON.stringify({error:{message:'authentication required Bearer secret-value'}}))).not.toThrow('secret-value')
    }
    expect(()=>parseNativeOutput('opencode',JSON.stringify({type:'text',part:{text:'partial'}}))).toThrow('完整')
    expect(()=>parseNativeOutput('cursor',JSON.stringify({type:'result',is_error:true,result:'incorrect success'}))).toThrow()
    expect(()=>parseNativeOutput('antigravity',JSON.stringify({event:'result',result:{status:'ERROR',response:'partial'}}))).toThrow()
  })

  it('reports one native configuration check per model and never reuses another workspace’s native-default result', async () => {
    const {executor,request}=await fixture('gemini')
    let calls=0
    const original=executor.preflight.bind(executor)
    executor.preflight=async input=>{calls++;return original(input)}
    const gate=new ModelRuntimeGate(new ExecutorRegistry([executor]))
    const config={executor:'gemini' as const,model:connectorDefaultModelId,effort:'default' as const}
    expect((await gate.check(config,request.workspace)).available).toBe(true)
    expect((await gate.check(config,request.workspace)).cached).toBe(false)
    const scan=await gate.scan([{executor:'gemini',model:connectorDefaultModelId}],request.workspace)
    expect(scan.models[0].supportedEfforts).toEqual(['default'])
    expect(scan.models[0].checks).toHaveLength(1)
    expect(calls).toBe(3)
  })

  it('cancels a running native subprocess without accepting its partial output', async () => {
    if(process.platform==='win32')return
    const {executor,request}=await fixture('cursor')
    let started=()=>{}
    const ready=new Promise<void>(resolve=>{started=resolve})
    const operation=executor.execute({...request,prompt:'wait',emit(event){if(event.message.includes('ready'))started()}})
    const rejected=expect(operation).rejects.toThrow('已取消')
    await ready;executor.cancel(request.runId);await rejected
  })

  it('migrates the old catalog while preserving role assignments and validates new connector roles', () => {
    const db=new ForemanDatabase(':memory:','/repo')
    const legacy=JSON.parse(JSON.stringify(defaultSettings('/repo')))
    for(const kind of additionalCliKinds)delete legacy.models[kind]
    db.saveSettings(legacy)
    const upgraded=db.getSettings()
    expect(upgraded.roles).toEqual(legacy.roles)
    for(const kind of additionalCliKinds){
      expect(upgraded.models[kind][0].id).toBe(connectorDefaultModelId)
      upgraded.roles.planner={...upgraded.roles.planner,executor:kind,model:connectorDefaultModelId,effort:'default'}
      expect(appSettingsSchema.safeParse(upgraded).success).toBe(true)
      expect(new ExecutorRegistry().get(kind).kind).toBe(kind)
    }
    upgraded.roles.planner.effort='high'
    expect(appSettingsSchema.safeParse(upgraded).success).toBe(false)
  })

  it('finds OpenCode in its installer directory with a minimal desktop PATH', () => {
    const binary='/fake-home/.opencode/bin/opencode'
    expect(resolveExecutable('opencode',{HOME:'/fake-home',PATH:'/absent'},candidate=>candidate===binary)).toBe(binary)
  })
})
