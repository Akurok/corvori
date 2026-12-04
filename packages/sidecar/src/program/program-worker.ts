import { EVAL_LIMITS } from '@cv/core/interpreter/limits'
import { PROGRAM_LIMITS, PROGRAM_RESULT_LOAD_LIMIT_ERROR, programResultNumber, unavailableProgramResult, type ProgramCall, type ProgramInput, type ProgramReply } from '@cv/core/workspace/program'
import * as ToolNames from '@cv/core/tool-names'
import { convexToJson, type Value } from 'convex/values'
import { parentPort, workerData } from 'node:worker_threads'
import { getQuickJS, type QuickJSDeferredPromise, type QuickJSHandle } from 'quickjs-emscripten'
import type { WorkerResult } from './operations'

const input: ProgramInput = workerData
const port = parentPort!
const runtime = (await getQuickJS()).newRuntime()
runtime.setMemoryLimit(EVAL_LIMITS.memoryBytes)
runtime.setMaxStackSize(EVAL_LIMITS.stackBytes)
let deadline = Date.now() + EVAL_LIMITS.executionMs
runtime.setInterruptHandler(() => Date.now() >= deadline)
const vm = runtime.newContext()
const pending = new Map<number, QuickJSDeferredPromise>()
const requests = new Map<number, ProgramCall>()
let sequence = 0
let totalInputBytes = 0
let loadedResultBytes = 0

function dispatch(name: string, json: string, loadResult?: ProgramCall['loadResult']) {
  if (++sequence > PROGRAM_LIMITS.calls) {
    throw new Error('Tool call limit exceeded')
  }
  totalInputBytes += Buffer.byteLength(json)
  if (totalInputBytes > PROGRAM_LIMITS.payload) {
    throw new Error('Workspace call inputs exceed the program limit')
  }
  const args: unknown = JSON.parse(json)
  convexToJson(args as Value)
  const ticket = vm.newPromise()
  pending.set(sequence, ticket)
  requests.set(sequence, { sequence, name, input: args, loadResult })
  return ticket.handle
}

vm.newFunction('dispatch', (nameArg, inputArg) => {
  if (vm.typeof(nameArg) !== 'string' || vm.typeof(inputArg) !== 'string') {
    throw new Error('Expected JSON tool arguments')
  }
  return dispatch(vm.getString(nameArg), vm.getString(inputArg))
}).consume((fn) => vm.setProp(vm.global, 'dispatch', fn))

vm.newFunction('dispatchResult', inputArg => {
  const id = vm.typeof(inputArg) === 'string' ? vm.getString(inputArg) : undefined
  if (!programResultNumber(id)) {
    throw new Error('Saved execute result is unavailable')
  }
  const remainingBytes = PROGRAM_LIMITS.savedResult - loadedResultBytes
  if (!remainingBytes) throw new Error(PROGRAM_RESULT_LOAD_LIMIT_ERROR)
  return dispatch('results.load', JSON.stringify(id), { remainingBytes })
}).consume((fn) => vm.setProp(vm.global, 'dispatchResult', fn))

// Capture JSON primitives before guest code runs. Only strings cross this bridge.
const bindings = `(() => {
  const { parse, stringify } = JSON;
  const list = ${JSON.stringify(ToolNames.LIST_TOOL_NAME)};
  const info = ${JSON.stringify(ToolNames.INFO_TOOL_NAME)};
  const call = globalThis.dispatch;
  const load = globalThis.dispatchResult;
  delete globalThis.dispatch;
  delete globalThis.dispatchResult;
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
  const results = Object.freeze({ load: async id => parse(await load(id)) });
  Object.defineProperty(globalThis, 'results', { value: results });
})()`

vm.unwrapResult(vm.evalCode(bindings)).dispose()
const script =
  `(async stringify => stringify((await (async () => { ${input.code}\n })()) ?? null))(JSON.stringify)`
const program = vm.evalCode(script)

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
  if (json === undefined) return 'Saved execute result is unavailable'
  const bytes = Buffer.byteLength(json)
  if (loadedResultBytes + bytes > PROGRAM_LIMITS.savedResult) {
    return PROGRAM_RESULT_LOAD_LIMIT_ERROR
  }
  loadedResultBytes += bytes
}

function deliver(reply: ProgramReply) {
  const ticket = pending.get(reply.sequence)
  if (!ticket) return
  const load = requests.get(reply.sequence)?.loadResult
  const json = load ? reply.resultJson : JSON.stringify(reply.value ?? null)
  const error = reply.error ?? (load ? loadError(json) : toolReplyError(json))
  vm.newString(error ?? json ?? '').consume((value) =>
    error !== undefined ? ticket.reject(value) : ticket.resolve(value)
  )
  requests.delete(reply.sequence)
  pending.delete(reply.sequence)
}

function toolReplyError(json: string | undefined) {
  if (json !== undefined && Buffer.byteLength(json) > PROGRAM_LIMITS.payload) {
    return 'Tool result exceeds the program transfer limit'
  }
}

function completeProgram(json: string): WorkerResult {
  const bytes = Buffer.byteLength(json)
  if (bytes <= PROGRAM_LIMITS.payload) {
    return { state: { state: 'complete', value: JSON.parse(json) } }
  }
  const limit = PROGRAM_LIMITS.resultPreview
  const prefix = Buffer.from(json.slice(0, limit)).subarray(0, limit)
  const preview = new TextDecoder().decode(prefix, { stream: true })
  const result = { bytes, preview }
  if (bytes <= PROGRAM_LIMITS.savedResult) {
    return {
      state: { state: 'complete', value: unavailableProgramResult(result), result },
      resultJson: json,
    }
  }
  return {
    state: {
      state: 'complete',
      value: {
        status: 'result_omitted',
        ...result,
        limitBytes: PROGRAM_LIMITS.savedResult,
        message: 'The return exceeded the save limit. Completed tools may already have run.',
      },
    },
  }
}

function inspect(): WorkerResult {
  if (program.error) throw new Error(program.error.consume(errorText))
  // Bound each drain: a chain of tiny self-scheduling jobs can evade a per-job interrupt.
  while (runtime.hasPendingJob()) {
    if (Date.now() >= deadline) throw new Error('Program execution timed out')
    const jobs = runtime.executePendingJobs(64)
    if (jobs.error) {
      jobs.error.dispose()
      throw new Error('Program execution failed')
    }
  }
  const state = vm.getPromiseState(program.value)
  if (state.type === 'pending') {
    if (!pending.size) {
      throw new Error('Program is waiting without a pending tool')
    }
    return { state: { state: 'running', calls: [...requests.values()] } }
  }
  if (state.type === 'rejected') {
    throw new Error(state.error.consume(errorText))
  }
  const json = state.value.consume((value) => vm.getString(value))
  if (pending.size) {
    throw new Error('Program returned with unawaited tool calls')
  }
  return completeProgram(json)
}

function advance(replies: ProgramReply[]) {
  deadline = Date.now() + EVAL_LIMITS.executionMs
  try {
    replies.forEach(deliver)
    port.postMessage(inspect())
  } catch (cause) {
    port.postMessage({
      state: {
        state: 'failed',
        error: cause instanceof Error ? cause.message : 'Program failed',
      },
    })
  }
}
port.on('message', advance)
advance([])
