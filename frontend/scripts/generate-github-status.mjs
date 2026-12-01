import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const token = process.env.GITHUB_TOKEN
if (!token) {
  console.error('GITHUB_TOKEN is required. It is used only by this Node script and is never written to the snapshot.')
  process.exit(1)
}

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const source = await readFile(path.join(scriptDirectory, '../src/github-status.ts'), 'utf8')
const javascript = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const githubStatus = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`)
const snapshot = await githubStatus.fetchGitHubStatus(token)
const outputPath = path.join(scriptDirectory, '../public/github-status.json')
await mkdir(path.dirname(outputPath), { recursive: true })
await writeFile(outputPath, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 })
console.log(`Wrote sanitized GitHub status snapshot (${snapshot.prs.length} pull requests, fetched ${snapshot.fetchedAt}).`)
