import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { discoverNativeConnection } from '../src/main/connector-discovery'

describe.skipIf(process.env.FOREMAN_NATIVE_LIVE_EXECUTION!=='1')('installed native protocol acceptance',()=>{
  it.each(['codex','antigravity'] as const)('discovers %s and runs a tiny readonly reply in a temporary workspace',async kind=>{
    const workspace=await mkdtemp(join(tmpdir(),'foreman-native-live-'))
    try{
      const registry=new ExecutorRegistry(),executor=registry.get(kind),probe=await executor.probe()
      expect(probe.installed).toBe(true)
      const capability=await discoverNativeConnection({kind,...probe,authenticationMessage:probe.authenticationMessage??''},workspace)
      expect(capability.connection?.state).toBe('connected')
      expect(capability.connection?.models.length).toBeGreaterThan(0)
      const before=await readdir(workspace)
      const model=capability.connection!.models[0],effort=kind==='codex'?model.efforts.includes('low')?'low':model.efforts[0]:'default'
      const events:any[]=[]
      const result=await executor.execute({runId:'native-live-'+kind,model:model.id,effort,role:'planner',workspace,prompt:'Reply exactly FOREMAN_NATIVE_OK. Do not inspect files, run commands, modify files, or use any tools.',emit:event=>{if(event.kind==='status')events.push(event.message)}})
      expect(result.output.trim()).toBe('FOREMAN_NATIVE_OK')
      expect(await readdir(workspace)).toEqual(before)
      if(process.env.FOREMAN_NATIVE_LIVE_REPORT)await writeFile(join(process.env.FOREMAN_NATIVE_LIVE_REPORT,kind+'-live.json'),JSON.stringify({kind,version:capability.version,transport:capability.connection!.transport,discoveredModels:capability.connection!.models.map(model=>model.id),accountLabel:capability.connection!.accountLabel,authentication:true,model:model.id,effort,readonlyReply:'passed',workspaceUnchanged:true,events,usage:result.usage},null,2))
    }finally{await rm(workspace,{recursive:true,force:true})}
  },120_000)
})
