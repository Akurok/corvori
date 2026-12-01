import { spawnPipeline } from '@cv/sidecar/shell/pipeline-process'
import { parsePowerShell } from '@cv/sidecar/shell/powershell/parser'
import { BOUNDARY_FAILURE, powerShellPipeline } from '@cv/sidecar/shell/powershell/pipeline'
import { shellInvocation } from '@cv/sidecar/shell/system-shell'
import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'

const shells = process.platform === 'win32'
  ? ['powershell.exe', 'pwsh.exe']
  : [process.env.CORVORI_TEST_PWSH].filter((path): path is string =>
    !!path && existsSync(path)
  )

for (const shell of shells) {
  let engineVersion: Promise<string> | undefined

  async function direct(command: string) {
    const invocation = shellInvocation(
      "$ProgressPreference = 'SilentlyContinue'\n" + command,
      shell,
    )
    const proc = await spawnPipeline([{
      ...invocation,
      cwd: process.cwd(),
      env: process.env,
    }])
    let output = ''
    proc.onData(text => output += text)
    expect(await new Promise(proc.onExit), output).toBe(0)
    return output.trim().replaceAll('\r\n', '\n')
  }

  async function run(command: string, grants: string[]) {
    const version =
      await (engineVersion ??= direct('$PSVersionTable.PSVersion.ToString()'))
    const runtime = process.env.NODE_BINARY || process.execPath
    const stages = await powerShellPipeline(shell, version, command, grants,
      runtime)
    if (!stages) throw new Error('Expected mixed PowerShell pipeline')
    const proc = await spawnPipeline(stages.map(stage => ({
      ...shellInvocation(stage.command, shell),
      cwd: process.cwd(),
      env: process.env,
    })), BOUNDARY_FAILURE)
    let output = ''
    proc.onData(text => output += text)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      proc.kill()
    }, 15000)
    try {
      return {
        code: await new Promise(proc.onExit),
        timedOut,
        output: output.trim().replaceAll('\r\n', '\n'),
        hosts: stages.map(s => s.host),
      }
    } finally {
      clearTimeout(timer)
    }
  }

  test(shell + ' parses saved prefix arguments as complete literal words',
    async () => {
      const stages = await parsePowerShell(shell,
        'Write-Output ab | Write-Output a', ['Write-Output a'])
      expect(stages.map(s => s.host)).toEqual([false, true])
      for (const dynamic of [
        'Write-Output $v | Get-Item',
        'Get-Item | ForEach-Object { $_ }',
        'Get-Item | Write-Output > result',
      ]) {
        expect(await parsePowerShell(shell, dynamic, ['Get-Item'])).toEqual([])
      }
    }, 90000)

  test(
    shell
      + ' preserves numeric types and file properties across two boundaries',
    async () => {
      for (
        const [command, grant] of [
          [
            'Write-Output 10,2,7 | Sort-Object | Select-Object -First 1',
            'Sort-Object',
          ],
          [
            'Write-Output package.json | Get-Item | Select-Object -ExpandProperty Length',
            'Get-Item',
          ],
        ] as const
      ) {
        const result = await run(command, [grant])
        expect(result.hosts).toEqual([false, true, false])
        expect(result.code, result.output).toBe(0)
        expect(result.output).toBe(await direct(command))
      }
    },
    90000,
  )

  test(shell + ' carries JSON properties, Unicode and empty input',
    async () => {
      const command =
        'Write-Output \'{"label":"café","values":[7,21]}\' | ConvertFrom-Json | Select-Object -ExpandProperty values'
      expect((await run(command, ['ConvertFrom-Json'])).output).toBe(
        await direct(command),
      )
      const empty =
        'Get-ChildItem -Filter corvori-no-such-fixture | Measure-Object | Select-Object -ExpandProperty Count'
      expect((await run(empty, ['Get-ChildItem'])).output).toBe('0')
    }, 90000)

  test(shell + ' matches native byte and merged stderr handling', async () => {
    const producer =
      'node tests/features/shell/native-sandbox/pipeline-bytes.mjs produce'
    const consumer =
      'node tests/features/shell/native-sandbox/pipeline-bytes.mjs consume'
    for (const command of [
      producer + ' | ' + consumer,
      producer + '-text 2>&1 | ' + consumer,
    ]) {
      if (shell === 'powershell.exe' && command.includes('2>&1')) {
        expect(
          await powerShellPipeline(shell, '5.1', command, [consumer],
            process.execPath),
        ).toBeUndefined()
        continue
      }
      const compared = await run(command, [consumer])
      expect(compared.code, compared.output).toBe(0)
      const expected = await direct(command)
      if (command.includes('2>&1')) {
        // PowerShell reads both native streams asynchronously. Their relative
        // order can differ between two direct executions of the same program.
        const lines = (hex: string) =>
          Buffer.from(hex, 'hex').toString()
            .split('\n').sort()
        expect(lines(compared.output)).toEqual(lines(expected))
      } else {
        expect(compared.output).toBe(expected)
      }
    }
  }, 90000)

  test(shell + ' closes a native producer after Select-Object has enough input',
    async () => {
      const source =
        'node tests/features/shell/native-sandbox/pipeline-bytes.mjs lines'
      const result = await run(source + ' | Select-Object -First 1', [source])
      expect(result.timedOut).toBe(false)
      expect(result.output).toBe('line')
      expect(result.code).toBe(0)
    }, 60000)

  test(shell + ' reports the boundary when an unsupported object appears',
    async () => {
      const result = await run(
        'Get-Process -Id ' + process.pid + ' | Measure-Object',
        ['Get-Process'],
      )
      expect(result.code, result.output).toBe(BOUNDARY_FAILURE)
      expect(result.output).toContain('boundary 1 failed')
    }, 60000)
}
