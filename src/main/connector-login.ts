import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { chmod, mkdir, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import type { ConnectorLoginResult, DesktopCapability, ExecutorKind } from '../shared/contracts'
import { connectorLoginGuide, connectorInstallHelpUrl } from '../shared/connector-login'
import { executorLabel } from '../shared/executors'
import { buildCliEnvironment } from './executors/cli-environment'

interface LoginDependencies {
  probe(kind: ExecutorKind): Promise<{installed:boolean;executable:string}>
  desktop(kind: ExecutorKind): Promise<DesktopCapability>
  openDesktop(path: string): Promise<string>
  launch?: (command:string,args:string[],cwd:string,env:NodeJS.ProcessEnv) => Promise<void>
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
}

/** Renderer chooses an allowlisted connector, never a shell command or login URL. */
export class ConnectorLoginService {
  constructor(private readonly directory: string,private readonly deps: LoginDependencies) {}
  async start(kind: ExecutorKind, workspace: string): Promise<ConnectorLoginResult> {
    const guide=connectorLoginGuide(kind), name=executorLabel(kind)
    if (guide.route === 'desktop') {
      const desktop=await this.deps.desktop(kind)
      if (!desktop.installed) throw new Error(`未找到 ${name} 客户端，请先查看官方安装与登录帮助。`)
      if (await this.deps.openDesktop(desktop.appPath)) throw new Error(`无法打开 ${name}，请从系统应用目录手动打开并登录。`)
      return {opened:true,route:'desktop',message:`已打开 ${name}。请在客户端中完成登录，然后返回重新检测。`}
    }
    const capability=await this.deps.probe(kind)
    if (!capability.installed) throw new Error(`未检测到 ${name} CLI，请先安装，再打开登录。`)
    const cwd=resolve(workspace)
    if (!(await stat(cwd)).isDirectory()) throw new Error('登录工作目录必须是文件夹。')
    const env=buildCliEnvironment(this.deps.env ?? process.env,[capability.executable])
    const platform=this.deps.platform ?? process.platform, launch=this.deps.launch ?? launchTerminal
    if (platform === 'win32') {
      const line=`"${[capability.executable,...guide.args].map(cmdQuote).join(' ')}"`
      await launch(env.ComSpec || env.COMSPEC || 'cmd.exe',['/d','/s','/k',line],cwd,env)
    } else {
      await mkdir(this.directory,{recursive:true})
      const script=join(this.directory,`${kind}-${randomUUID()}.command`)
      await writeFile(script,loginScript(capability.executable,[...guide.args],cwd,env.PATH ?? '',name,kind==='codex'?env.CODEX_HOME:undefined),{mode:0o700})
      await chmod(script,0o700)
      if (platform === 'darwin') await launch('/usr/bin/open',['-a','Terminal',script],cwd,env)
      else await launch('x-terminal-emulator',['-e','/bin/bash',script],cwd,env)
    }
    return {opened:true,route:'terminal',message:`已打开 ${name} 登录终端。按终端或浏览器提示完成认证，再返回点击“登录后重新检测”。`}
  }
  command(kind: ExecutorKind): string { return connectorLoginGuide(kind).command }
  helpUrl(kind: ExecutorKind): string { return connectorLoginGuide(kind).helpUrl }
  installHelpUrl(kind: ExecutorKind): string { return connectorInstallHelpUrl(kind) }
}
export const shQuote=(value:string)=>`'${value.replaceAll("'","'\\''")}'`
export const cmdQuote=(value:string)=>`"${value.replaceAll('%','%%').replaceAll('"','""')}"`
export function loginScript(command:string,args:string[],cwd:string,path:string,name:string,codexHome?:string): string {
  return `#!/usr/bin/env bash
set -u
cd ${shQuote(cwd)} || exit 1
export PATH=${shQuote(path)}
${codexHome?`export CODEX_HOME=${shQuote(codexHome)}`:''}
printf '%s\\n' ${shQuote(`Model Foreman · ${name} 登录`)}
printf '%s\\n' '请按官方客户端提示完成认证。凭据由该客户端保存。'
${[command,...args].map(shQuote).join(' ')}
login_status=$?
printf '\\n%s\\n' '登录命令已结束。返回 Model Foreman 点击“登录后重新检测”确认状态。'
printf '%s' '按回车关闭此终端…'
read -r _foreman_login_close
exit "$login_status"
`
}
export async function launchTerminal(command:string,args:string[],cwd:string,env:NodeJS.ProcessEnv): Promise<void> {
  if (command === '/usr/bin/open') {
    await promisify(execFile)(command,args,{cwd,env,timeout:15000})
    return
  }
  const child=spawn(command,args,{cwd,env,detached:true,stdio:'ignore',windowsHide:false})
  await new Promise<void>((done,reject)=>{child.once('spawn',done);child.once('error',reject)})
  child.unref()
}
