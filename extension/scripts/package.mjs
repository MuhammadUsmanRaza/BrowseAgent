// Builds the extension for real users and zips it:
//   release/browseagent-<version>.zip           unzip, then "Load unpacked" (fixed ID from "key")
//   release/browseagent-<version>-webstore.zip  upload to the Chrome Web Store (it assigns the ID)
//
//   npm run package
//
// Settings come from extension/.env.release (see .env.release.example); environment variables
// with the same names win, which is how the e2e check runs it.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { loadEnv } from 'vite'

const root = resolve(import.meta.dirname, '..')
const outDir = join(root, 'release', 'build')
const fail = (message) => {
  console.error(`package: ${message}`)
  process.exit(1)
}

// ---------- settings ----------
const env = loadEnv('release', root, 'VITE_')
const api = env.VITE_API_URL ?? ''
if (!/^https:\/\/[^/]+/.test(api)) fail('VITE_API_URL must be the deployed backend, starting with https://')
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(env.VITE_SUPABASE_URL ?? '')) {
  fail('VITE_SUPABASE_URL must be your Supabase project URL (https://<ref>.supabase.co)')
}
if (!(env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').startsWith('sb_publishable_')) {
  fail('VITE_SUPABASE_PUBLISHABLE_KEY must be the publishable key (sb_publishable_...)')
}
if (/YOUR|xxx/.test(Object.values(env).join(' '))) fail('.env.release still has example values')

// ---------- build ----------
rmSync(join(root, 'release'), { recursive: true, force: true })
const run = (args) => execFileSync(process.execPath, args, {
  cwd: root, stdio: 'inherit', env: { ...process.env, OUT_DIR: outDir },
})
const vite = join(root, 'node_modules/vite/bin/vite.js')
run([join(root, 'node_modules/typescript/bin/tsc'), '--noEmit'])
run([vite, 'build', '--mode', 'release', '--logLevel', 'warn'])
run([vite, 'build', '--mode', 'release', '--logLevel', 'warn', '-c', 'vite.content.config.ts'])

// ---------- check what goes into the zip ----------
const files = {}
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path)
    else files[relative(outDir, path).replaceAll('\\', '/')] = readFileSync(path)
  }
}
walk(outDir)
const manifest = JSON.parse(files['manifest.json'].toString())
for (const needed of ['manifest.json', 'background.js', 'content.js', 'sidepanel.html', 'icons/128.png']) {
  if (!files[needed]) fail(`${needed} is missing from the build`)
}
for (const [name, data] of Object.entries(files)) {
  if (name.endsWith('.map')) fail(`${name}: no source maps in a release`)
  // Secret keys must never ship. (The build also refuses a secret Supabase key.)
  if (/sb_secret_|sk-ant-|service_role/.test(data.toString('latin1'))) fail(`${name} contains a secret-looking key`)
}
if (!Object.values(files).some((data) => data.toString('latin1').includes(api.replace(/\/+$/, '')))) {
  fail('the build does not contain VITE_API_URL')
}

// ---------- zip ----------
const zip = (name, overrides) => {
  const entries = { ...files, ...overrides }
  const data = zipSync(entries, { level: 9 })
  writeFileSync(join(root, 'release', name), data)
  const sha = createHash('sha256').update(data).digest('hex').slice(0, 16)
  console.log(`  release/${name}  ${(data.length / 1024).toFixed(0)} KB  sha256 ${sha}…`)
}
const { key, ...storeManifest } = manifest
if (!key) fail('manifest.json has no "key": the unpacked build would get a random ID')
const version = manifest.version
mkdirSync(join(root, 'release'), { recursive: true })
console.log(`BrowseAgent ${version}, API ${api}`)
zip(`browseagent-${version}.zip`, {})
// The Web Store assigns its own ID; "key" only pins the ID of an unpacked copy.
zip(`browseagent-${version}-webstore.zip`, {
  'manifest.json': strToU8(JSON.stringify(storeManifest, null, 2)),
})
rmSync(outDir, { recursive: true, force: true })
