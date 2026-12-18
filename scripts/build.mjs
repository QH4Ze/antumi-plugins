import { readFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'esbuild'
import { packageFiles, pluginPackage, zipPackage } from './plugin-package.mjs'

const { directory, manifest, archive } = await pluginPackage(process.argv[2])
const dist = path.join(directory, 'dist')
const artifact = path.join(dist, 'plugin')
await mkdir(artifact, { recursive: true })
await build({ entryPoints: [path.join(directory, 'src/main.ts')], outfile: path.join(artifact, 'main.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node22' })
const files = await packageFiles({ directory, manifest, main: new Uint8Array(await readFile(path.join(artifact, 'main.mjs'))) })
for (const [name, bytes] of Object.entries(files)) {
  if (name === 'main.mjs') continue
  await mkdir(path.dirname(path.join(artifact, name)), { recursive: true })
  await writeFile(path.join(artifact, name), bytes)
}
await writeFile(path.join(dist, archive), zipPackage(files))
console.log(`Built ${path.relative(process.cwd(), path.join(dist, archive))}`)
