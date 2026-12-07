import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { LocalVerificationModule } from '../src/main/verification/local-verification'

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
describe.runIf(process.platform !== 'win32')('verification process termination', () => {
  it.each(['timeout', 'cancel'] as const)('waits for resistant processes and descendants to stop on %s', async action => {
    const root = await mkdtemp(join(tmpdir(), 'foreman-stop-')), script = join(root, 'parent.cjs'), heartbeat = join(root, 'heartbeat'), pidFile = join(root, 'pids')
    await writeFile(script, `const fs=require('node:fs'),{spawn}=require('node:child_process');process.on('SIGTERM',()=>{});const c=spawn(process.execPath,['-e',${JSON.stringify(`const fs=require('node:fs');process.on('SIGTERM',()=>{});setInterval(()=>fs.writeFileSync(${JSON.stringify(heartbeat)},String(Date.now())),20);setTimeout(()=>process.exit(0),8000)`)}],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(pidFile)},JSON.stringify([process.pid,c.pid]));setInterval(()=>{},1000);setTimeout(()=>process.exit(0),8000);`)
    const verifier = new LocalVerificationModule(), work = verifier.verify(root, { enabled: true, commands: [`"${process.execPath}" "${script}"`], timeoutSeconds: 1, stopOnFailure: true }, [], 'run')
    const assertion = action === 'cancel' ? expect(work).rejects.toThrow('验证已取消') : work.then(report => { expect(report.status).toBe('failed'); expect(report.checks[0].output).toContain('[timeout]') })
    try {
      if (action === 'cancel') { for (let i=0;i<100;i++) { if (await readFile(heartbeat,'utf8').catch(()=>'')) break; await delay(20) }; verifier.cancel('run') }
      await assertion
      const before = await readFile(heartbeat, 'utf8'); await delay(150)
      expect(await readFile(heartbeat, 'utf8')).toBe(before)
    } finally {
      verifier.cancel('run'); await work.catch(() => {})
      for (const pid of JSON.parse(await readFile(pidFile, 'utf8').catch(() => '[]')) as number[]) try { process.kill(pid, 'SIGKILL') } catch { /* own test process has stopped */ }
      await rm(root, { recursive: true, force: true })
    }
  }, 12000)
})
