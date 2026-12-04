import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** Git's content tree includes tracked/untracked files, deletions, modes and symlinks, independent of staging and commits. */
export async function workspaceContentTree(workspace: string): Promise<string> {
  const temporary = await mkdtemp(join(tmpdir(), 'foreman-evidence-'))
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: join(temporary, 'index'), GIT_OPTIONAL_LOCKS: '0' }
    const git = async (args: string[]) => (await exec('git', ['-C', workspace, ...args], { env, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim()
    const objects = resolve(workspace, await git(['rev-parse', '--git-path', 'objects']))
    // Keep both the index and newly hashed objects out of the user's Git database.
    const temporaryObjects = join(temporary, 'objects')
    env.GIT_OBJECT_DIRECTORY = temporaryObjects
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = [JSON.stringify(objects), process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(delimiter)
    await mkdir(temporaryObjects)
    await git(['read-tree', 'HEAD'])
    await git(['add', '-A', '--', '.'])
    return await git(['write-tree'])
  } finally { await rm(temporary, { recursive: true, force: true }) }
}
