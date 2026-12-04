import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { RunSummary } from '../../shared/contracts'
import type { WorkspaceDirectory, WorkspaceFilePreview, WorkspaceFileRequest } from '../../shared/workspace-files'

export async function workspaceFileRoot(input: WorkspaceFileRequest, workspace: string, getRun: (id:string)=>RunSummary|undefined, validateWorktree: (id:string)=>Promise<unknown>): Promise<string> {
  if (!workspace || typeof input.workspace !== 'string' || resolve(input.workspace) !== resolve(workspace)) throw new Error('请先切换到此项目')
  if (!input.runId) return workspace
  if (typeof input.runId !== 'string') throw new Error('任务工作区不可用')
  const run = getRun(input.runId)
  if (!run || resolve(run.workspace) !== resolve(workspace) || !run.executionWorkspace || (run.resolution ?? 'open') !== 'open') throw new Error('任务工作区不可用')
  await validateWorktree(run.id)
  return run.executionWorkspace
}

const excluded = new Set(['.git', '.foreman'])
const maxPreview = 256 * 1024
/** The caller authorizes the source project or validates the managed task worktree. */
export class WorkspaceFiles {
  constructor(private readonly rootFor: (request: WorkspaceFileRequest) => Promise<string>) {}
  private async target(request: WorkspaceFileRequest) {
    if (!request || typeof request.workspace !== 'string' || typeof request.path !== 'string' || request.path.includes('\0') || isAbsolute(request.path) || request.path.split(/[\\/]/).some(part => part === '..' || excluded.has(part))) throw new Error('文件路径必须位于当前工作区内')
    const root = await realpath(await this.rootFor(request))
    const path = resolve(root, request.path)
    const inside = relative(root, path)
    if (inside.startsWith(`..${sep}`) || inside === '..' || isAbsolute(inside)) throw new Error('无法访问工作区外的路径')
    // Never follow file or directory links, including links inside the project.
    let current = root
    for (const part of inside.split(sep).filter(Boolean)) {
      current = join(current, part)
      if ((await lstat(current)).isSymbolicLink()) throw new Error('符号链接仅显示名称，不提供预览')
    }
    return path
  }
  async list(request: WorkspaceFileRequest): Promise<WorkspaceDirectory> {
    const path = await this.target(request)
    const all = (await readdir(path, { withFileTypes: true })).filter(entry => !excluded.has(entry.name)).sort((a,b) => Number(b.isDirectory())-Number(a.isDirectory()) || a.name.localeCompare(b.name, 'en'))
    return { path: request.path, truncated: all.length > 500, entries: all.slice(0,500).map(entry => ({name:entry.name,path:[request.path,entry.name].filter(Boolean).join('/'),kind:entry.isSymbolicLink()?'symlink':entry.isDirectory()?'directory':'file'})) }
  }
  async read(request: WorkspaceFileRequest): Promise<WorkspaceFilePreview> {
    const path = await this.target(request)
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const info = await file.stat()
      if (!info.isFile()) throw new Error('只能预览普通文件')
      const buffer = Buffer.alloc(Math.min(info.size,maxPreview))
      const {bytesRead} = await file.read(buffer,0,buffer.length,0)
      const data = buffer.subarray(0,bytesRead), binary = data.includes(0)
      return {path:request.path,text:binary?'':data.toString('utf8'),bytes:info.size,binary,truncated:info.size>bytesRead}
    } finally { await file.close() }
  }
}
