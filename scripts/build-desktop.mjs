import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const windows = process.platform === 'win32'
const nativeScript = fileURLToPath(new URL('./build-native-video.ps1', import.meta.url))
const command = windows ? 'powershell.exe' : 'tauri'
const args = windows
  ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', nativeScript, '-Release']
  : ['build', '--no-bundle']

const result = spawnSync(command, [...args, ...process.argv.slice(2)], {
  stdio: 'inherit',
  windowsHide: true
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
