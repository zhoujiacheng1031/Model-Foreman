import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { ExecutorRegistry } from '../src/main/executors/registry'
import { ConnectorDiscovery } from '../src/main/connector-discovery'

describe.skipIf(process.env.FOREMAN_CONNECTOR_METADATA_ACCEPTANCE!=='1')('installed runtime configuration metadata',()=>{
  it.each(['codex','antigravity'] as const)('uses the configured %s binary for native account and catalog discovery without a prompt',async kind=>{
    const workspace=await mkdtemp(join(tmpdir(),'foreman-config-metadata-'))
    try{
      const registry=new ExecutorRegistry(),physical=await registry.get(kind).probe()
      expect(physical.installed).toBe(true)
      expect(physical.executable.startsWith('/')).toBe(true)
      registry.setConnectorPreferences(item=>item===kind?{enabled:true,binaryPath:physical.executable,environment:{FOREMAN_METADATA_FIXTURE:'explicit-runtime'}}:undefined)
      const before=await readdir(workspace),capability=await new ConnectorDiscovery(registry).discover(kind,workspace)
      expect(capability.executable).toBe(physical.executable)
      expect(capability.connection?.state).toBe('connected')
      expect(capability.connection?.models.length).toBeGreaterThan(0)
      expect(await readdir(workspace)).toEqual(before)
      if(process.env.FOREMAN_METADATA_REPORT)await writeFile(join(process.env.FOREMAN_METADATA_REPORT,`${kind}-metadata.json`),JSON.stringify({kind,version:capability.version,transport:capability.connection?.transport,modelCount:capability.connection?.models.length,authenticated:capability.authenticated,configuredBinaryUsed:true,promptSent:false,workspaceUnchanged:true},null,2))
    }finally{await rm(workspace,{recursive:true,force:true})}
  },90_000)
})
