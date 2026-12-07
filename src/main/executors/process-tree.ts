import { execFile, type ChildProcess } from 'node:child_process'

const stopping = new WeakMap<ChildProcess, Promise<void>>()
const pending = new Set<Promise<void>>()

/** Resolve only after the selected shell and its process group can no longer write. */
export function terminateProcessTree(child: ChildProcess, platform = process.platform): Promise<void> {
  const existing = stopping.get(child)
  if (existing) return existing
  if (!child.pid) return Promise.resolve()
  const pid = child.pid
  const operation = new Promise<void>(resolve => {
    let closed = child.exitCode !== null || child.signalCode !== null
    let forced = false, windowsFinished = false
    const groupExists = () => { try { process.kill(-pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' } }
    const finishIfStopped = () => {
      if (!closed || (platform === 'win32' ? !windowsFinished : !forced && groupExists())) return
      clearTimeout(escalation); clearInterval(poll); child.removeListener('close', onClose); resolve()
    }
    const onClose = () => { closed = true; finishIfStopped() }
    child.once('close', onClose)
    const escalation = setTimeout(() => {
      if (platform !== 'win32') {
        try { process.kill(-pid, 'SIGKILL'); forced = true } catch (error) { forced = (error as NodeJS.ErrnoException).code === 'ESRCH' }
      }
      if (!closed) child.kill('SIGKILL')
      finishIfStopped()
    }, 500)
    const poll = setInterval(finishIfStopped, 25)
    if (platform === 'win32') {
      execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, error => {
        windowsFinished = true
        if (error && !closed) child.kill('SIGKILL')
        finishIfStopped()
      })
    } else {
      try { process.kill(-pid, 'SIGTERM') } catch { if (!closed) child.kill('SIGTERM') }
    }
    finishIfStopped()
  })
  stopping.set(child, operation); pending.add(operation)
  void operation.then(() => pending.delete(operation))
  return operation
}

export function hasTerminatingProcesses(): boolean { return pending.size > 0 }
export async function whenProcessTreesStopped(): Promise<void> {
  while (pending.size) await Promise.all([...pending])
}

export function verificationCommand(command: string, platform = process.platform): { command: string; args: string[] } {
  return platform === 'win32'
    ? { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command] }
    : { command: '/bin/zsh', args: ['-lc', command] }
}
