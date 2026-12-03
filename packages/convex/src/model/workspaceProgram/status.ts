'use node'

import type { ProgramRef, ProgramState } from '@cv/core/workspace/program'

import { postSidecar } from '../sidecar'

/** Renews a live worker's lease and leaves its state unknown on transport failure. */
export function checkProgram(
  ref: ProgramRef,
  parked: boolean,
  signal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(10_000)
  return postSidecar<ProgramState>(
    '/workspace/programs/advance',
    { ...ref, replies: [], parked },
    signal ? AbortSignal.any([signal, timeout]) : timeout,
  ).catch(() => undefined)
}
