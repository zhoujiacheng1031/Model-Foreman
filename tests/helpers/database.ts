import { rmSync as removeSync, type RmOptions } from 'node:fs'
import { rm as remove } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { ForemanDatabase as ProductDatabase } from '../../src/main/storage/database'

export { defaultSettings } from '../../src/main/storage/database'
const connections = new Map<ForemanDatabase, string>()

/** Same storage implementation, with explicit ownership of file-backed test connections. */
export class ForemanDatabase extends ProductDatabase {
  constructor(...args: ConstructorParameters<typeof ProductDatabase>) {
    super(...args)
    if (args[0] !== ':memory:') connections.set(this, resolve(args[0]))
  }
  override close(): void { super.close(); connections.delete(this) }
}

function closeWithin(directory: string) {
  for (const [database, file] of connections) {
    const path = relative(resolve(directory), file)
    if (!isAbsolute(path) && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\')) database.close()
  }
}
export function rmSync(path: string, options?: RmOptions): void { closeWithin(path); removeSync(path, options) }
export async function rm(path: string, options?: RmOptions): Promise<void> { closeWithin(path); await remove(path, options) }
