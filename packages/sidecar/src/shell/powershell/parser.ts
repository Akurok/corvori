import { literalPowerShellCandidate } from '@cv/core/shell/direct-command'
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { jobEnv, shellInvocation } from '../system-shell'

const execute = promisify(execFile)
const NON_ASCII_JSON_PATTERN = /[^\x20-\x7e]/g

// Parse source as data. Never load a workspace module while looking up a name.
const PARSE = String.raw`
$ErrorActionPreference = 'Stop'
$request = ConvertFrom-Json ([Console]::In.ReadToEnd())
$PSModuleAutoLoadingPreference = 'None'
function Read-Literal($node) {
  switch ($node.GetType().Name) {
    StringConstantExpressionAst { return 's:' + $node.Value }
    ConstantExpressionAst { return 'c:' + $node.Extent.Text }
    CommandParameterAst {
      if ($null -eq $node.Argument) { return 'p:' + $node.ParameterName }
    }
    ArrayLiteralAst {
      foreach ($element in $node.Elements) {
        if ($element.GetType().Name -notin @('StringConstantExpressionAst','ConstantExpressionAst')) { return }
      }
      return 'a:' + $node.Extent.Text
    }
  }
}
function Read-Stages([string]$source, [bool]$resolveNative) {
  $tokens = $null
  $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
  if ($errors.Count -or $ast.ParamBlock -or $ast.BeginBlock -or $ast.ProcessBlock -or $ast.DynamicParamBlock -or $ast.CleanBlock) { return }
  if ($ast.EndBlock.Traps.Count -or $ast.EndBlock.Statements.Count -ne 1) { return }
  $pipeline = $ast.EndBlock.Statements[0]
  if ($pipeline.GetType().Name -ne 'PipelineAst' -or $pipeline.Background) { return }
  $result = @()
  foreach ($stage in $pipeline.PipelineElements) {
    if ($stage.GetType().Name -ne 'CommandAst' -or $stage.InvocationOperator -ne 'Unknown') { return }
    $name = $stage.GetCommandName()
    if (!$name -or $stage.CommandElements[0].StringConstantType -ne 'BareWord') { return }
    $keys = @($name.ToUpperInvariant())
    foreach ($word in ($stage.CommandElements | Select-Object -Skip 1)) {
      $key = Read-Literal $word
      if (!$key -or $word.Extent.Text -eq '--%') { return }
      $keys += $key
    }
    $merge = $stage.Redirections.Count -eq 1
    if ($stage.Redirections.Count -gt 1) { return }
    if ($merge -and ($stage.Redirections[0].Extent.Text -cne '2>&1' -or
      $stage.Redirections[0].Extent.EndOffset -ne $stage.Extent.EndOffset)) { return }
    $resolved = if ($resolveNative) { $ExecutionContext.InvokeCommand.GetCommand($name, 'All') }
    $result += @{ command=$stage.Extent.Text; keys=$keys; native=($resolved -and $resolved.CommandType -eq 'Application'); merge=$merge }
  }
  $result
}
$stages = @(Read-Stages $request.command $true)
$prefixes = @(foreach ($grant in $request.grants) {
  $parts = @(Read-Stages $grant $false)
  if ($parts.Count -eq 1 -and !$parts[0].merge) { ,$parts[0].keys }
})
foreach ($stage in $stages) {
  $stage.host = $false
  foreach ($prefix in @($prefixes)) {
    if ($prefix -isnot [array]) { $prefix = @($prefix) }
    if ($prefix.Count -gt $stage.keys.Count) { continue }
    $match = $true
    for ($i=0; $i -lt $prefix.Count; $i++) {
      if (![string]::Equals($prefix[$i],$stage.keys[$i],[StringComparison]::Ordinal)) { $match = $false; break }
    }
    if ($match) { $stage.host = $true; break }
  }
}
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
ConvertTo-Json -InputObject @($stages) -Depth 6 -Compress
`

export type PowerShellStage = {
  command: string
  host: boolean
  native: boolean
  merge: boolean
}

export async function parsePowerShell(
  file: string,
  command: string,
  grants: string[],
) {
  // Avoid command-grammar differences introduced by line continuation or comments.
  if (!literalPowerShellCandidate(command)) return []
  grants = grants.filter(grant => literalPowerShellCandidate(grant, true))
  if (!grants.length) return []
  const invocation = shellInvocation(PARSE, file)
  const installation = dirname(invocation.file)
  const pending = execute(invocation.file, invocation.args, {
    env: { ...jobEnv(), PSModulePath: join(installation, 'Modules') },
    cwd: installation,
    timeout: 60000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  })
  pending.child.stdin?.on('error', () => {})
  // ASCII on the parser's stdin works with Windows PowerShell console code pages.
  const input = JSON.stringify({ command, grants }).replace(
    NON_ASCII_JSON_PATTERN,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  )
  pending.child.stdin?.end(input)
  // Parsing is preflight. If the engine cannot classify the command, keep the whole job isolated.
  try {
    const { stdout } = await pending
    return JSON.parse(stdout) as PowerShellStage[]
  } catch {
    return []
  }
}
