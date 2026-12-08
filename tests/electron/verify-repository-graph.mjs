import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Real preload → IPC → Git reads, strictly inside the disposable onboarding profile. */
export async function verifyRepositoryGraph(window, output) {
  const web = window.webContents,
    settings = await web.executeJavaScript('window.foreman.getSettings()'),
    workspace = settings.workspace
  assert(workspace.includes('foreman-onboarding-smoke-'), 'Disposable workspace required')
  const git = (...args) =>
    execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-b', 'main')
  git('config', 'user.name', 'Foreman Test')
  git('config', 'user.email', 'foreman@example.test')
  const commit = (message) => {
    git('add', '--all')
    git('commit', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  writeFileSync(join(workspace, 'README.md'), 'Foreman Git graph\n')
  const root = commit('Start collaboration workspace')
  git('checkout', '-b', 'feature/graph')
  writeFileSync(join(workspace, 'feature.txt'), 'Commit graph\n')
  const feature = commit('Add graph inspection')
  git('checkout', 'main')
  writeFileSync(join(workspace, 'main.txt'), 'Main branch\n')
  const parent = commit('Keep main work')
  git('merge', '--no-ff', 'feature/graph', '-m', 'Merge graph inspection')
  const head = git('rev-parse', 'HEAD')
  writeFileSync(join(workspace, 'README.md'), 'Foreman Git graph\nStaged\n')
  git('add', 'README.md')
  writeFileSync(join(workspace, 'README.md'), 'Foreman Git graph\nStaged\nUnstaged\n')
  writeFileSync(join(workspace, '未跟踪.txt'), 'New local file\n')
  const index = readFileSync(join(workspace, '.git', 'index')),
    before = git('status', '--porcelain=v1')
  const request = { workspace, head, root, feature, parent }
  const actual = await web.executeJavaScript(`(async input=>{
    const history=await window.foreman.getRepositoryHistory({workspace:input.workspace}),details=await window.foreman.getRepositoryCommit({workspace:input.workspace,hash:input.head}),local=await window.foreman.getRepositoryLocalChanges({workspace:input.workspace}),patch=await window.foreman.getRepositoryCommitPatch({workspace:input.workspace,hash:input.head,path:'feature.txt'}),untracked=await window.foreman.getRepositoryLocalPatch({workspace:input.workspace,path:'未跟踪.txt',section:'untracked'});
    let unauthorized=false;try{await window.foreman.getRepositoryHistory({workspace:input.workspace,runId:'missing-task'})}catch{unauthorized=true}
    return {history,details,local,patch,untracked,unauthorized,fileReader:typeof window.foreman.readWorkspaceFile,fileTree:typeof window.foreman.listWorkspaceFiles}
  })(${JSON.stringify(request)})`)
  assert.equal(actual.history.commits.length, 4)
  assert.equal(actual.history.head, head)
  assert.deepEqual(actual.details.commit.parents, [parent, feature])
  assert.deepEqual(
    actual.details.files.map((file) => file.path),
    ['feature.txt']
  )
  assert.equal(actual.details.comparisonParent, parent)
  assert.deepEqual(
    actual.local.files.filter((file) => file.path === 'README.md').map((file) => file.section),
    ['staged', 'unstaged']
  )
  assert(actual.patch.diff.includes('+Commit graph'))
  assert(actual.untracked.diff.includes('+New local file'))
  assert(actual.unauthorized)
  assert.equal(actual.fileReader, 'undefined')
  assert.equal(actual.fileTree, 'undefined')
  const wait = (condition) =>
    web.executeJavaScript(
      `new Promise((resolve,reject)=>{const start=Date.now();const poll=()=>{if(${condition})resolve(true);else if(Date.now()-start>8000)reject(Error('Git UI not ready'));else setTimeout(poll,30)};poll()})`
    )
  window.setSize(1480, 940)
  await web.executeJavaScript(`document.querySelector('button[aria-label="变更"]').click()`)
  await wait("document.querySelectorAll('.git-commit-row').length===4")
  await web.executeJavaScript(`document.querySelector('.git-commit-row:first-child').click()`)
  await wait("document.querySelector('.diff-code')?.textContent.includes('Commit graph')")
  const ui = await web.executeJavaScript(
    `({navigation:[...document.querySelectorAll('.workspace-rail nav button')].map(e=>e.getAttribute('aria-label')),subject:document.querySelector('.git-commit-summary h3').textContent,files:[...document.querySelectorAll('.git-file-path')].map(e=>e.textContent),overflow:document.documentElement.scrollWidth>innerWidth+1})`
  )
  assert.deepEqual(ui.navigation, ['主对话', '任务', '变更', '目标', '记忆'])
  assert.equal(ui.subject, 'Merge graph inspection')
  assert.deepEqual(ui.files, ['feature.txt'])
  assert.equal(ui.overflow, false)
  assert.deepEqual(readFileSync(join(workspace, '.git', 'index')), index)
  assert.equal(git('status', '--porcelain=v1'), before)
  assert.equal(git('rev-parse', 'HEAD'), head)
  writeFileSync(join(output, 'repository-graph.png'), (await web.capturePage()).toPNG())
  writeFileSync(
    join(output, 'repository-graph.json'),
    JSON.stringify(
      {
        status: 'passed',
        mode: 'built-electron-real-preload-ipc-git',
        workspace,
        commits: actual.history.commits.length,
        parents: actual.details.commit.parents,
        files: actual.details.files,
        sections: actual.local.files.map((file) => file.section),
        indexUnchanged: true,
        headUnchanged: true,
        unauthorizedTaskRejected: true,
        genericFileApiRemoved: true,
        ui
      },
      null,
      2
    )
  )
}
