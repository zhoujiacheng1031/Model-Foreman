export type HistoryProvider = 'codex' | 'claude' | 'pi'
export const historyProviderLabels:Record<HistoryProvider,string>={codex:'Codex',claude:'Claude Code',pi:'Pi'}
export interface HistoryMessage { role:'user'|'assistant'; text:string; at:string }
export interface HistoryImportSession {
  id:string;provider:HistoryProvider;title:string;workspace:string;updatedAt:string;messageCount:number;alreadyImported:boolean;workspaceAvailable:boolean
}
export interface HistoryImportPlan { token:string;expiresAt:string;sessions:HistoryImportSession[];warnings:string[];scannedFiles:number }
export interface HistoryImportPreview { session:HistoryImportSession;messages:HistoryMessage[];previewTruncated:boolean }
export interface HistoryImportRequest { token:string;sessionIds:string[];destination:'original'|'current' }
export interface HistoryImportResult { imported:Array<{id:string;title:string;workspace:string}>;skipped:number;failed:Array<{id:string;message:string}> }
export interface HistoryImportBridge {
  scanConnectorHistory(providers:HistoryProvider[]):Promise<HistoryImportPlan>
  chooseConnectorHistoryFiles():Promise<HistoryImportPlan|null>
  previewConnectorHistory(token:string,id:string):Promise<HistoryImportPreview>
  importConnectorHistory(input:HistoryImportRequest):Promise<HistoryImportResult>
}
