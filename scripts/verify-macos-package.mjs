import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { extractFile } from '@electron/asar'

if (process.platform !== 'darwin') throw new Error('macOS package verification requires macOS')
const root = process.cwd(), version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version
const target = process.argv[2] || process.arch
if (!['arm64', 'x64'].includes(target)) throw new Error('Expected arm64 or x64')
const dmg = path.join(root, 'release', `Model-Foreman-${version}-${target}.dmg`)
const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-payload-check-'))
const hash = value => crypto.createHash('sha256').update(value).digest('hex')
const run = (command, args) => {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || result.stdout)
  return result.stdout.trim()
}
const files = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
  const file = path.join(directory, entry.name)
  return entry.isDirectory() ? files(file) : entry.name === '.DS_Store' ? [] : [file]
})
const sourceCommit = process.env.MODEL_FOREMAN_SOURCE_COMMIT || process.env.GITHUB_SHA || run('git', ['rev-parse', 'HEAD'])
if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sourceCommit)) throw new Error('Invalid source commit')
let mounted = false
try {
  run('hdiutil', ['verify', dmg])
  run('hdiutil', ['attach', dmg, '-readonly', '-nobrowse', '-mountpoint', mount]); mounted = true
  const app = path.join(mount, 'Model Foreman.app'), archive = path.join(app, 'Contents/Resources/app.asar')
  const archiveVersion = JSON.parse(extractFile(archive, 'package.json').toString()).version
  const bundleVersion = run('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(app, 'Contents/Info.plist')])
  if (version !== archiveVersion || version !== bundleVersion) throw new Error('Package version mismatch')
  const architecture = run('lipo', ['-archs', path.join(app, 'Contents/MacOS/Model Foreman')])
  if (architecture !== (target === 'x64' ? 'x86_64' : target)) throw new Error('Package architecture mismatch')
  run('codesign', ['--verify', '--deep', '--strict', app])
  const signatureInfo = spawnSync('codesign', ['--display', '--verbose=4', app], { encoding: 'utf8' })
  if (signatureInfo.error || signatureInfo.status !== 0) throw new Error('Cannot inspect package signature')
  const signature = /Signature=adhoc/.test(signatureInfo.stderr) ? 'adhoc' : /Authority=Developer ID Application:/.test(signatureInfo.stderr) ? 'developer-id' : 'signed-other'
  const notarized = spawnSync('xcrun', ['stapler', 'validate', app], { encoding: 'utf8' }).status === 0
  const verified = files(path.join(root, 'out')).sort().map(file => {
    const relative = path.relative(root, file), expected = fs.readFileSync(file), actual = extractFile(archive, relative)
    if (hash(expected) !== hash(actual)) throw new Error(`Payload mismatch: ${relative}`)
    return { file: relative, sizeBytes: actual.length, sha256: hash(actual), status: 'passed' }
  })
  const report = { version, sourceCommit, archiveVersion, bundleVersion, platform: 'macos', architecture, signature, notarized,
    signatureVerified: true, installerPayload: 'mounted-and-verified', bundleFilesVerified: verified.length, files: verified,
    artifact: { file: path.basename(dmg), sizeBytes: fs.statSync(dmg).size, sha256: hash(fs.readFileSync(dmg)) },
    runtimeAcceptance: 'renderer-fixture-verified; native-complete-workflows-not-performed', verifiedAt: new Date().toISOString() }
  fs.writeFileSync(path.join(root, 'release', `Model-Foreman-${version}-macos-verification.json`), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ version, sourceCommit, architecture, signature, notarized, bundleFilesVerified: verified.length, sha256: report.artifact.sha256 }))
} finally {
  if (mounted) run('hdiutil', ['detach', mount])
  fs.rmdirSync(mount)
}
