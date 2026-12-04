import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ForemanDatabase } from '../src/main/storage/database'
import { ConnectorHistoryImport } from '../src/main/conversations/history-import'

describe.skipIf(process.env.FOREMAN_HISTORY_READONLY_ACCEPTANCE!=='1')('installed native history discovery',()=>{
  it('reads real history metadata and a preview without importing user data or sending prompts',async()=>{
    const db=new ForemanDatabase(':memory:',process.cwd()),service=new ConnectorHistoryImport(db)
    const plan=await service.scan(['codex','claude','pi'])
    expect(plan.sessions.length).toBeGreaterThan(0)
    const found:Record<string,number>={},previewed:Record<string,boolean>={}
    for(const provider of ['codex','claude','pi']){
      const sessions=plan.sessions.filter(session=>session.provider===provider);found[provider]=sessions.length
      for(const session of sessions.slice(0,5)){
        try{const preview=await service.preview(plan.token,session.id);expect(preview.messages.length).toBeGreaterThan(0);previewed[provider]=true;break}catch(error){if(!(error instanceof Error)||!error.message.includes('变化'))throw error}
      }
    }
    expect(db.listConversations(process.cwd())).toEqual([]);expect(db.listRuns()).toEqual([])
    if(process.env.FOREMAN_HISTORY_REPORT)await writeFile(join(process.env.FOREMAN_HISTORY_REPORT,'native-history-readonly.json'),JSON.stringify({scannedFiles:plan.scannedFiles,candidatesByProvider:found,previewedProviders:previewed,warningCount:plan.warnings.length,userDataImported:false,promptsSent:0,originalFilesWritten:false},null,2))
  },60_000)
})
