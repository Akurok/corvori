import { wrapCommandWithSandboxMacOS } from '@anthropic-ai/sandbox-runtime/dist/sandbox/macos-sandbox-utils.js'
import { tokenizeShell } from '@cv/core/shell/parse'
import { readFile } from 'node:fs/promises'
import { relative } from 'node:path'

type MacPolicy = Parameters<typeof wrapCommandWithSandboxMacOS>[0] & {
  privateWrites: string[]
  writeExceptions: string[]
}

const { privateWrites, writeExceptions, ...policy }: MacPolicy = JSON.parse(
  await readFile(process.argv[2]!, 'utf8'),
)

function subpath(path: string) {
  return `(subpath ${JSON.stringify(path)})`
}

/** Keep private files write-denied even if the workspace contains their storage root. */
function privateWriteRules(paths: string[], exceptions: string[]) {
  return paths.map((path) => {
    const allowed = exceptions.filter((entry) => {
      const suffix = relative(path, entry)
      return suffix && !suffix.startsWith('../') && suffix !== '..'
    })
    const exclusions = allowed.map((entry) => `(require-not ${subpath(entry)})`)
    const filter = exclusions.length
      ? `(require-all ${[subpath(path), ...exclusions].join(' ')})`
      : subpath(path)
    return `(deny file-write* ${filter})`
  })
}

const command = wrapCommandWithSandboxMacOS({ ...policy, allowPty: true })
const [env, ...args] = tokenizeShell(command).map(({ value }) => value)
const executable = args.indexOf('/usr/bin/sandbox-exec')
if (env !== 'env' || executable < 0 || args[executable + 1] !== '-p') {
  throw new Error('Unrecognized Seatbelt launcher')
}
const profile = executable + 2
args[profile] += '\n' + privateWriteRules(privateWrites, writeExceptions).join('\n')
process.stdout.write(JSON.stringify(args))
