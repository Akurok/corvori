'use node'

import type { ScriptRef, ScriptState } from '@cv/core/workspace/exec'

import { postSidecar } from '../sidecar'

/** Renews a live worker's lease and leaves its state unknown on transport failure. */
export function checkScript(
  ref: ScriptRef,
  parked: boolean,
  signal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(10_000)
  return postSidecar<ScriptState>(
    '/workspace/exec/advance',
    { ...ref, replies: [], parked },
    signal ? AbortSignal.any([signal, timeout]) : timeout,
  ).catch(() => undefined)
}
