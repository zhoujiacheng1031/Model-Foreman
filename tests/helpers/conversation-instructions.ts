import type { ConversationRuntime } from '../../src/main/conversations/runtime'

/** Execution/queue tests approve the visible preview explicitly before exercising task behavior. */
export async function approvePendingInstructions(runtime:ConversationRuntime,id:string) {
  const turn=runtime.get(id).turns.at(-1)
  if(turn?.instructionProposal?.state==='pending')await runtime.commandInstructions(id,{type:'approve',turnId:turn.id,version:turn.version!,tasks:turn.instructionProposal.tasks.map(({title,objective,workflow})=>({title,objective,workflow}))})
  return runtime.get(id)
}
