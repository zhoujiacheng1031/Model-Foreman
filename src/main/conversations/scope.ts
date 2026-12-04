import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { RunSummary } from '../../shared/contracts'
import { owns } from '../parallel/dependencies'
const exec = promisify(execFile)

export async function assertConversationScope(run: RunSummary) {
  if (!run.fileScope) return
  if (!run.isolated || !run.executionWorkspace || !run.baseCommit) throw new Error('独立委派任务缺少隔离工作区与文件范围证据')
  const git = async (args: string[]) => (await exec('git', ['-C',run.executionWorkspace!,...args], { timeout: 30000, maxBuffer: 8*1024*1024 })).stdout
  const tracked = await git(['diff','--no-renames','--name-only','-z',run.baseCommit])
  const untracked = await git(['ls-files','--others','--exclude-standard','-z'])
  const outside = [...new Set(`${tracked}\0${untracked}`.split('\0').filter(Boolean))].filter(file => !owns(run.fileScope!,file))
  if (outside.length) throw new Error(`委派任务修改超出声明文件范围，文件保留且停止验收：${outside.join('、')}`)
}
