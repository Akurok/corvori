import { spawn } from 'node:child_process'

const SIGTERM_DELAY_MS = 750
const SIGKILL_DELAY_MS = 1500
const EXIT_GROUP_SIGKILL_MS = 500
const GROUP_POLL_MS = 25

/** Owns the launched process tree without interpreting its command as shell code. */
function supervise() {
  const launch = JSON.parse(process.env.CORVORI_MCP_LAUNCH ?? '{}') as {
    command: string
    args: string[]
  }

  const env = { ...process.env }
  delete env.CORVORI_MCP_LAUNCH
  delete env.SIDECAR_SECRET

  const child = spawn(launch.command, launch.args, {
    env,
    shell: false,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  let stopping = false
  let exited = false
  let pipesClosed = false
  let exitCode: number | null = null
  let termTimer: ReturnType<typeof setTimeout> | undefined
  let killTimer: ReturnType<typeof setTimeout> | undefined
  let pollTimer: ReturnType<typeof setInterval> | undefined

  const clearTimers = () => {
    clearTimeout(termTimer)
    clearTimeout(killTimer)
    clearInterval(pollTimer)
  }

  const exitNow = (code: number) => {
    clearTimers()
    process.exit(code)
  }

  const groupAlive = () => {
    if (!child.pid || process.platform === 'win32') return false
    try {
      process.kill(-child.pid, 0)
      return true
    } catch {
      return false
    }
  }

  const signalTree = (signal: NodeJS.Signals, onDone?: () => void) => {
    if (!child.pid) {
      onDone?.()
      return
    }
    if (process.platform === 'win32') {
      if (exited) {
        onDone?.()
        return
      }
      const killer = spawn(
        'taskkill',
        ['/PID', String(child.pid), '/T', '/F'],
        { stdio: 'ignore', windowsHide: true },
      )
      killer.on('error', () => {
        child.kill()
        onDone?.()
      })
      killer.on('exit', () => onDone?.())
      return
    }
    try {
      process.kill(-child.pid, signal)
    } catch {
      /* The owned group has exited. */
    }
    onDone?.()
  }

  const settleExitedGroup = () => {
    const code = exitCode ?? 0
    if (pipesClosed && !groupAlive()) {
      exitNow(code)
      return
    }
    clearTimers()
    pollTimer = setInterval(() => {
      if (pipesClosed && !groupAlive()) exitNow(code)
    }, GROUP_POLL_MS)
    killTimer = setTimeout(() => {
      signalTree('SIGKILL')
      exitNow(code)
    }, EXIT_GROUP_SIGKILL_MS)
  }

  const stop = () => {
    if (stopping) return
    stopping = true
    child.stdin.end()
    if (exited) {
      settleExitedGroup()
      return
    }
    termTimer = setTimeout(() => signalTree('SIGTERM'), SIGTERM_DELAY_MS)
    killTimer = setTimeout(() => {
      signalTree('SIGKILL', () => exitNow(exited ? (exitCode ?? 0) : 1))
    }, SIGKILL_DELAY_MS)
  }

  process.stdin.pipe(child.stdin)
  child.stdout.pipe(process.stdout, { end: false })
  child.stderr.pipe(process.stderr, { end: false })
  child.stdin.on('error', () => {})
  process.stdout.on('error', stop)
  process.stdin.on('end', stop)
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  child.on('error', () => {
    process.stderr.write('MCP executable could not be started\n', () => exitNow(1))
  })
  child.on('exit', (code) => {
    exited = true
    exitCode = code
    process.stdin.unpipe(child.stdin)
    child.stdin.end()
    stopping = true
    signalTree('SIGTERM')
    settleExitedGroup()
  })
  child.on('close', () => {
    pipesClosed = true
    if (exited && !groupAlive()) exitNow(exitCode ?? 0)
  })
}

supervise()
