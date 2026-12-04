import type { ForemanDatabase } from './storage/database'

export class RunOperationBusyError extends Error {}

// All services using one runtime database share the same operation boundary.
// Delivery writes are brief and serial, including tasks that share Git stash state.
class RunOperations {
  private delivery?: { runId: string; action: string }
  private readonly executing = new Set<string>()

  assertRunAvailable(runId: string): void {
    if (this.delivery?.runId === runId) throw new RunOperationBusyError(`任务正在交付（${this.delivery.action}），请等待操作完成后再试。`)
  }

  assertIdle(runId: string): void {
    this.assertRunAvailable(runId)
    if (this.executing.has(runId)) throw new RunOperationBusyError('任务执行器尚未结束，请等待停止完成后再操作工作区。')
  }

  beginExecution(runId: string): () => void {
    this.assertIdle(runId)
    this.executing.add(runId)
    return () => { this.executing.delete(runId) }
  }

  async deliver<T>(runId: string, action: string, operation: () => Promise<T>): Promise<T> {
    if (this.delivery) throw new RunOperationBusyError(`已有交付操作进行中（${this.delivery.action}），请等待完成后再试。`)
    this.assertIdle(runId)
    this.delivery = { runId, action }
    try { return await operation() } finally { this.delivery = undefined }
  }
}

const operations = new WeakMap<ForemanDatabase, RunOperations>()
export function runOperations(database: ForemanDatabase): RunOperations {
  let current = operations.get(database)
  if (!current) { current = new RunOperations(); operations.set(database, current) }
  return current
}
