import { parsePowerShell, type PowerShellStage } from './parser'
import { RECORD_CODEC, RECORD_READER, RECORD_WRITER } from './records'

export const BOUNDARY_FAILURE = 93

type Transport = 'records' | 'native-input' | 'bytes'

type Group = {
  stages: PowerShellStage[]
  host: boolean
  input?: Transport
  output?: Transport
}

function groupStages(stages: PowerShellStage[], bytes: boolean) {
  const groups: Group[] = []
  for (const stage of stages) {
    const previous = groups.at(-1)
    if (previous?.host === stage.host) {
      previous.stages.push(stage)
      continue
    }
    const last = previous?.stages.at(-1)
    const input = last && (stage.native
      ? (bytes ? 'bytes' : 'native-input')
      : 'records')
    if (previous) previous.output = input
    groups.push({ stages: [stage], host: stage.host, input })
  }
  return groups
}

function groupCommand(group: Group, index: number, runtime: string) {
  const node = "& '" + runtime.replaceAll("'", "''") + "' -e "
  const relay = node + "'process.stdin.pipe(process.stdout)'"
  // Legacy PowerShell decodes a final native stdout as text. Carry each native
  // stdin chunk through that conversion as ASCII, then emit the original bytes.
  const encodeChunks =
    "process.stdin.pipe(new (require('node:stream').Transform)({transform(chunk,_,done){done(null,chunk.toString('base64')+String.fromCharCode(10))}})).pipe(process.stdout)"
  const legacySink = node + "'" + encodeChunks.replaceAll("'", "''") + "'"
    + ' | ForEach-Object { $chunk = [Convert]::FromBase64String($_); $cvOut.Write($chunk,0,$chunk.Length) }'
  // The upstream engine formats native stdin exactly once. A native command
  // at the start of the receiver inherits that pipe, including on Windows 5.1.
  const input = group.input === 'records' ? 'Read-CvPipeline' : undefined
  const last = group.stages.at(-1)!
  // An unmerged final native command already inherits stdout. PowerShell only
  // needs a native sink when it must first format objects for the next process.
  const formatNativeInput = group.output === 'bytes'
    && (!last.native || last.merge)
  const output = group.output === 'records'
    ? 'Write-CvPipeline'
    : group.output === 'native-input'
    ? legacySink
    : formatNativeInput && relay
  const commands = [input, ...group.stages.map(stage => stage.command), output]
    .filter(Boolean)
  const helpers = [
    (group.input === 'records' || group.output === 'records') && RECORD_CODEC,
    group.input === 'records' && RECORD_READER,
    group.output === 'records' && RECORD_WRITER,
  ].filter(Boolean).join('\n')
  // Only exceptions inside the codec should override the last stage's status.
  const failure = `$ProgressPreference = 'SilentlyContinue'
  function Stop-CvBoundary($boundary,$err) {
    [Console]::Error.WriteLine("PowerShell pipeline boundary $boundary failed: " + $err.Exception.Message)
    exit ${BOUNDARY_FAILURE}
  }
  $cvInputBoundary = ${index}
  $cvOutputBoundary = ${index + 1}
  `
  const stream = group.output === 'native-input'
    ? '$cvOut = [Console]::OpenStandardOutput()\n'
    : ''
  return failure + stream + helpers + '\n' + commands.join(' | ')
    + '\nif (!$?) { exit 1 }'
}

export async function powerShellPipeline(
  shell: string,
  version: string,
  command: string,
  grants: string[],
  runtime: string,
  nativeBytePipes?: boolean,
) {
  const stages = await parsePowerShell(shell, command, grants)
  if (
    nativeBytePipes === false && stages.some((stage, index) => {
      const previous = stages[index - 1]
      return previous && previous.host !== stage.host && previous.native
        && !previous.merge && stage.native
    })
  ) return
  return preparePowerShellGroups(stages, shell, version, runtime)
}

export function preparePowerShellGroups(
  stages: PowerShellStage[],
  shell: string,
  version: string,
  runtime: string,
) {
  if (!stages.some(stage => stage.host)) return
  if (stages.every(stage => stage.host)) {
    return [{
      command: stages.map(stage => stage.command).join(' | '),
      host: true,
    }]
  }

  const major = Number(version.split('.')[0])
  // Windows PowerShell attaches the original source location and failure status
  // to redirected native errors. Preserve those by running the original pipeline.
  if (major === 5 && stages.some(stage => stage.merge && stage.native)) return
  const groups = groupStages(stages, powerShellBytePipes(version))
  const commands = groups.map((group, index) => ({
    command: groupCommand(group, index, runtime),
    host: group.host,
  }))
  // Windows limits the complete UTF-16 command line to 32,767 characters.
  if (
    commands.some(group =>
      4 * Math.ceil(group.command.length * 2 / 3) + shell.length + 128 >= 32767
    )
  ) return
  return commands
}

export function powerShellBytePipes(version: string) {
  const [major, minor] = version.split('.').map(Number)
  return major! > 7 || (major === 7 && minor! >= 4)
}
