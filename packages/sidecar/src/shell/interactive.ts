import { readdir, readFile, readlink, stat } from 'node:fs/promises'

/** read(2) syscall numbers on x86_64 and aarch64. */
const READ_SYSCALL_NUMBERS = new Set(['0', '63'])
// Guards against pid cycles and pointer-vs-fd ambiguity in /proc/*/syscall
const MAX_TREE_PIDS = 64
const MAX_FD = 65_536

type ProcessTasks = {
  tids: string[]
  children: number[]
}

/**
 * True when any process in the job's tree is blocked in read(2) on a pty.
 * Linux only. Returns false elsewhere or whenever /proc is unreadable.
 */
export async function probeStdinWait(rootPid: number): Promise<boolean> {
  if (process.platform !== 'linux') return false
  const rootInfo = await inspectProcess(rootPid)
  const jobPtys = await jobPtyDevices(rootPid, rootInfo.children)
  if (jobPtys.size === 0) return false

  const visited = new Set<number>([rootPid])
  const queue: number[] = [rootPid]

  for (let i = 0; i < queue.length; i++) {
    const pid = queue[i]!
    const info = i === 0 ? rootInfo : await inspectProcess(pid)
    if (await isBlockedReadingPty(pid, info.tids, jobPtys)) return true

    for (const child of info.children) {
      if (visited.size >= MAX_TREE_PIDS) break
      if (visited.has(child)) continue
      visited.add(child)
      queue.push(child)
    }
  }
  return false
}

/** The root owns the pty directly in node-pty mode; `script` gives it to its child. */
async function jobPtyDevices(
  rootPid: number,
  rootChildren: readonly number[],
): Promise<Set<number>> {
  const devices = new Set<number>()
  const pids = [rootPid, ...rootChildren]
  const resolved = await Promise.all(pids.map((pid) => ptyDevice(pid, 0)))
  for (const device of resolved) {
    if (device !== undefined) devices.add(device)
  }
  return devices
}

/** Reads a process's thread IDs and child PIDs in a single /proc/<pid>/task scan. */
async function inspectProcess(pid: number): Promise<ProcessTasks> {
  try {
    const tids = await readdir(`/proc/${pid}/task`)
    const lists = await Promise.all(
      tids.map((tid) =>
        readFile(`/proc/${pid}/task/${tid}/children`, 'ascii').catch(() => '')
      ),
    )
    const children: number[] = []
    for (const listed of lists) {
      const trimmed = listed.trim()
      if (!trimmed) continue
      for (const child of trimmed.split(/\s+/)) {
        const parsed = Number(child)
        if (Number.isInteger(parsed)) children.push(parsed)
      }
    }
    return { tids, children }
  } catch {
    // Process exited mid-walk
    return { tids: [], children: [] }
  }
}

async function isBlockedReadingPty(
  pid: number,
  tids: readonly string[],
  jobPtys: Set<number>,
): Promise<boolean> {
  if (tids.length === 0) return false
  const results = await Promise.all(
    tids.map((tid) => threadBlockedReadingPty(pid, tid, jobPtys)),
  )
  return results.some(Boolean)
}

async function threadBlockedReadingPty(
  pid: number,
  tid: string,
  jobPtys: Set<number>,
): Promise<boolean> {
  try {
    const syscall = await readFile(`/proc/${pid}/task/${tid}/syscall`, 'ascii')
    const [nr, fdHex] = syscall.trim().split(' ')
    if (!nr || !READ_SYSCALL_NUMBERS.has(nr)) return false
    const fd = Number.parseInt(fdHex, 16)
    if (!Number.isInteger(fd) || fd < 0 || fd > MAX_FD) return false
    const device = await ptyDevice(pid, fd)
    return device !== undefined && jobPtys.has(device)
  } catch {
    return false
  }
}

async function ptyDevice(pid: number, fd: number): Promise<number | undefined> {
  const path = `/proc/${pid}/fd/${fd}`
  try {
    const target = await readlink(path)
    if (target === '/dev/tty') return controllingTerminalDevice(pid)
    if (!target.startsWith('/dev/pts/')) return undefined
    return (await stat(path)).rdev
  } catch {
    return undefined
  }
}

/** Resolves the /dev/tty alias through field 7 (tty_nr) of /proc/<pid>/stat. */
async function controllingTerminalDevice(
  pid: number,
): Promise<number | undefined> {
  const procStat = await readFile(`/proc/${pid}/stat`, 'ascii')
  const fields = procStat
    .slice(procStat.lastIndexOf(')') + 1)
    .trim()
    .split(/\s+/)
  const device = Number(fields[4])
  // Linux reports the encoded device number as a signed 32-bit integer.
  return device ? device >>> 0 : undefined
}

// Alternate-screen toggles mark full-screen interactive programs that wait in
// poll/select rather than a blocking read
// eslint-disable-next-line no-control-regex
const ALT_SCREEN_TOGGLE = /\u001b\[\?(?:1049|1047|47)[hl]/g
// Longest toggle minus its final byte, so a sequence split across chunks still
// matches on the next scan
const ALT_CARRY_CHARS = 8

/**
 * Scans terminal output for alternate-screen enter/leave sequences.
 * Feed `carry + chunk` and store the returned carry for the next chunk.
 */
export function scanAltScreen(
  text: string,
  active: boolean,
): { active: boolean; carry: string } {
  const carry = text.slice(-ALT_CARRY_CHARS)
  if (!text.includes('\u001b[?')) return { active, carry }
  const last = text.match(ALT_SCREEN_TOGGLE)?.at(-1)
  return {
    active: last ? last.endsWith('h') : active,
    carry,
  }
}
