import { EVAL_LIMITS } from '@cv/core/interpreter/limits'
import * as ToolNames from '@cv/core/tool-names'
import { EXEC_LIMITS, EXEC_RESULT_LOAD_LIMIT_ERROR, EXEC_RESULT_STORE_LIMIT_ERROR, execResultNumber, type ScriptCall, type ScriptInput, type ScriptReply, unavailableExecResult } from '@cv/core/workspace/exec'
import { convexToJson, type Value } from 'convex/values'
import { parentPort, workerData } from 'node:worker_threads'
import { getQuickJS, type QuickJSDeferredPromise, type QuickJSHandle } from 'quickjs-emscripten'
import type { WorkerResult } from './operations'

type PendingCall = Omit<ScriptCall, 'loadResult'> & { loadResult?: true }

const input: ScriptInput = workerData
const port = parentPort!
const runtime = (await getQuickJS()).newRuntime()
runtime.setMemoryLimit(EVAL_LIMITS.memoryBytes)
runtime.setMaxStackSize(EVAL_LIMITS.stackBytes)
let deadline = Date.now() + EVAL_LIMITS.executionMs
runtime.setInterruptHandler(() => Date.now() >= deadline)
const vm = runtime.newContext()
const pending = new Map<number, QuickJSDeferredPromise>()
const requests = new Map<number, PendingCall>()
const unpublishedStores = new Map<number, string>()
let sequence = 0
let totalInputBytes = 0
let loadedResultBytes = 0
let storedResultBytes = 0

function queueCall(call: Omit<PendingCall, 'sequence'>) {
  if (++sequence > EXEC_LIMITS.calls) {
    throw new Error('Tool call limit exceeded')
  }
  const ticket = vm.newPromise()
  pending.set(sequence, ticket)
  requests.set(sequence, { ...call, sequence })
  return ticket.handle
}

function dispatch(
  name: string,
  json: string,
  loadResult?: true,
) {
  totalInputBytes += Buffer.byteLength(json)
  if (totalInputBytes > EXEC_LIMITS.payload) {
    throw new Error('Workspace call inputs exceed the script limit')
  }
  const args: unknown = JSON.parse(json)
  convexToJson(args as Value)
  return queueCall({ name, input: args, loadResult })
}

vm.newFunction('dispatch', (nameArg, inputArg) => {
  if (vm.typeof(nameArg) !== 'string' || vm.typeof(inputArg) !== 'string') {
    throw new Error('Expected JSON tool arguments')
  }
  return dispatch(vm.getString(nameArg), vm.getString(inputArg))
}).consume((fn) => vm.setProp(vm.global, 'dispatch', fn))

vm.newFunction('dispatchResult', inputArg => {
  const id = vm.typeof(inputArg) === 'string' ? vm.getString(inputArg) : undefined
  if (!execResultNumber(id)) {
    throw new Error('Saved exec result is unavailable')
  }
  if (loadedResultBytes === EXEC_LIMITS.savedResult) {
    throw new Error(EXEC_RESULT_LOAD_LIMIT_ERROR)
  }
  return dispatch('results.load', JSON.stringify(id), true)
}).consume((fn) => vm.setProp(vm.global, 'dispatchResult', fn))

vm.newFunction('storeResult', inputArg => {
  if (vm.typeof(inputArg) !== 'string') {
    throw new Error('Expected a JSON-serializable value to store')
  }
  const json = vm.getString(inputArg)
  const bytes = Buffer.byteLength(json)
  if (storedResultBytes + bytes > EXEC_LIMITS.savedResult) {
    throw new Error(EXEC_RESULT_STORE_LIMIT_ERROR)
  }
  const ticket = queueCall({ name: 'results.store', input: null, storeResult: { bytes } })
  storedResultBytes += bytes
  unpublishedStores.set(sequence, json)
  return ticket
}).consume(fn => vm.setProp(vm.global, 'storeResult', fn))

// Capture JSON primitives before guest code runs.
const bindings = `(() => {
  const { parse, stringify } = JSON;
  const list = ${JSON.stringify(ToolNames.LIST_TOOL_NAME)};
  const info = ${JSON.stringify(ToolNames.INFO_TOOL_NAME)};
  const call = globalThis.dispatch;
  const load = globalThis.dispatchResult;
  const store = globalThis.storeResult;
  delete globalThis.dispatch;
  delete globalThis.dispatchResult;
  delete globalThis.storeResult;
  const invoke = async (name, args) => parse(await call(name, stringify(args)));
  const tools = new Proxy(Object.freeze(Object.create(null)), {
    get(_target, name) {
      if (typeof name !== 'string' || name === '' || name === 'then') return;
      if (name === list) return (args = {}) => invoke(list, args);
      if (name === info) return name => invoke(info, { name });
      return args => invoke(name, args);
    },
  });
  Object.defineProperty(globalThis, 'tools', { value: tools });
  const results = Object.freeze({
    load: async id => parse(await load(id)),
    store: async value => parse(await store(stringify(value))),
  });
  Object.defineProperty(globalThis, 'results', { value: results });
})()`

vm.unwrapResult(vm.evalCode(bindings)).dispose()
const script =
  `(async stringify => stringify((await (async () => { ${input.code}\n })()) ?? null))(JSON.stringify)`
const evaluation = vm.evalCode(script)

function errorText(error: QuickJSHandle) {
  if (vm.typeof(error) === 'string') return vm.getString(error).slice(0, 2048)
  if (vm.typeof(error) === 'object' && !vm.eq(error, vm.null)) {
    return vm.getProp(error, 'message').consume(message =>
      vm.typeof(message) === 'string'
        ? vm.getString(message).slice(0, 2048)
        : 'JavaScript execution failed'
    )
  }
  return 'JavaScript execution failed'
}

function loadError(json: string | undefined) {
  if (json === undefined) return 'Saved exec result is unavailable'
  const bytes = Buffer.byteLength(json)
  if (loadedResultBytes + bytes > EXEC_LIMITS.savedResult) {
    return EXEC_RESULT_LOAD_LIMIT_ERROR
  }
  loadedResultBytes += bytes
}

function deliver(reply: ScriptReply) {
  const ticket = pending.get(reply.sequence)
  if (!ticket) return
  const load = requests.get(reply.sequence)?.loadResult
  const json = load ? reply.resultJson : JSON.stringify(reply.value ?? null)
  const error = reply.error ?? (load ? loadError(json) : toolReplyError(json))
  if (error !== undefined) {
    vm.newError(error).consume(value => ticket.reject(value))
  } else {
    vm.newString(json ?? '').consume(value => ticket.resolve(value))
  }
  requests.delete(reply.sequence)
  pending.delete(reply.sequence)
}

function toolReplyError(json: string | undefined) {
  if (json !== undefined && Buffer.byteLength(json) > EXEC_LIMITS.payload) {
    return 'Tool result exceeds the script transfer limit'
  }
}

function completeScript(json: string): WorkerResult {
  const bytes = Buffer.byteLength(json)
  if (bytes <= EXEC_LIMITS.payload) {
    return { state: { state: 'complete', value: JSON.parse(json) } }
  }
  const limit = EXEC_LIMITS.resultPreview
  const prefix = Buffer.from(json.slice(0, limit)).subarray(0, limit)
  const preview = new TextDecoder().decode(prefix, { stream: true })
  const result = { bytes, preview }
  if (bytes <= EXEC_LIMITS.savedResult) {
    return {
      state: {
        state: 'complete',
        value: unavailableExecResult(result),
        result,
      },
      resultJson: json,
    }
  }
  return {
    state: {
      state: 'complete',
      value: {
        status: 'result_omitted',
        ...result,
        limitBytes: EXEC_LIMITS.savedResult,
        message: 'The return exceeded the save limit. Completed tools may already have run.',
      },
    },
  }
}

function inspect(): WorkerResult {
  if (evaluation.error) throw new Error(evaluation.error.consume(errorText))
  // Bound each drain: a chain of tiny self-scheduling jobs can evade a per-job interrupt.
  while (runtime.hasPendingJob()) {
    if (Date.now() >= deadline) throw new Error('Script execution timed out')
    const jobs = runtime.executePendingJobs(64)
    if (jobs.error) {
      jobs.error.dispose()
      throw new Error('Script execution failed')
    }
  }
  const state = vm.getPromiseState(evaluation.value)
  if (state.type === 'pending') {
    if (!pending.size) {
      throw new Error('Script is waiting without a pending tool')
    }
    const remainingBytes = EXEC_LIMITS.savedResult - loadedResultBytes
    const calls = [...requests.values()].map(({ loadResult, ...call }) =>
      loadResult ? { ...call, loadResult: { remainingBytes } } : call
    )
    return { state: { state: 'running', calls } }
  }
  if (state.type === 'rejected') {
    throw new Error(state.error.consume(errorText))
  }
  const json = state.value.consume((value) => vm.getString(value))
  if (pending.size) {
    throw new Error('Script returned with unawaited tool calls')
  }
  return completeScript(json)
}

function advance(replies: ScriptReply[]) {
  deadline = Date.now() + EVAL_LIMITS.executionMs
  try {
    replies.forEach(deliver)
    const result = inspect()
    if (result.state.state === 'running' && unpublishedStores.size) {
      result.stores = [...unpublishedStores]
      unpublishedStores.clear()
    }
    port.postMessage(result)
  } catch (cause) {
    port.postMessage({
      state: {
        state: 'failed',
        error: cause instanceof Error ? cause.message : 'Script failed',
      },
    })
  }
}
port.on('message', advance)
advance([])
