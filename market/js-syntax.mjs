import { API } from 'typescript/unstable/sync'
import { createVirtualFileSystem } from 'typescript/unstable/fs'

// TypeScript 7 has no in-process parser: its compiler API drives a native server. The files are served
// from memory to it, so a package under scan is only ever parsed, never written out or executed.
export function parseScripts(scripts) {
  const names = [...scripts.keys()]
  if (!names.length) return new Map()
  const ext = (name) => (name.endsWith('.cjs') ? '.cjs' : name.endsWith('.mjs') ? '.mjs' : '.js')
  const virtual = new Map(names.map((name, i) => [name, `/scan/f${i}${ext(name)}`]))
  const files = { '/scan/tsconfig.json': JSON.stringify({ compilerOptions: { allowJs: true, checkJs: false, noEmit: true, noLib: true, types: [], skipLibCheck: true }, files: [...virtual.values()] }) }
  for (const [name, path] of virtual) files[path] = new TextDecoder().decode(scripts.get(name))
  const api = new API({ fs: createVirtualFileSystem(files) })
  try {
    const project = api.updateSnapshot({ openProject: '/scan/tsconfig.json' }).getProjects()[0]
    const parsed = new Map()
    for (const [name, path] of virtual) {
      const file = project.program.getSourceFile(path)
      const errors = project.program.getSyntacticDiagnostics(path).filter((d) => d.category === 1 || d.category === 0)
      parsed.set(name, { file, text: files[path], errors })
    }
    return parsed
  } finally {
    api.close()
  }
}
