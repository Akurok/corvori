import { EVAL_LIMITS } from '@cv/core/interpreter/limits'
import { PROGRAM_LIMITS, type ProgramCall, type ProgramInput, type ProgramReply, type ProgramState } from '@cv/core/workspace/program'
import * as ToolNames from '@cv/core/tool-names'
import { convexToJson, type Value } from 'convex/values'
import { parentPort, workerData } from 'node:worker_threads'
import { getQuickJS, type QuickJSDeferredPromise, type QuickJSHandle } from 'quickjs-emscripten'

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

vm.newFunction('dispatch', (nameArg, inputArg) => {
  if (vm.typeof(nameArg) !== 'string' || vm.typeof(inputArg) !== 'string') {
    throw new Error('Expected JSON tool arguments')
  }
  const name = vm.getString(nameArg)
  const json = vm.getString(inputArg)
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
  requests.set(sequence, { sequence, name, input: args })
  return ticket.handle
}).consume((fn) => vm.setProp(vm.global, 'dispatch', fn))

// Capture JSON primitives before guest code runs. Only strings cross this bridge.
const bindings = `(() => {
  const { parse, stringify } = JSON;
  const list = ${JSON.stringify(ToolNames.LIST_TOOL_NAME)};
  const info = ${JSON.stringify(ToolNames.INFO_TOOL_NAME)};
  const call = globalThis.dispatch;
  delete globalThis.dispatch;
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

function deliver(reply: ProgramReply) {
  const ticket = pending.get(reply.sequence)
  if (!ticket) return
  const json = JSON.stringify(reply.value ?? null)
  const error = reply.error ?? (Buffer.byteLength(json) > PROGRAM_LIMITS.payload
    ? 'Tool result exceeds the program transfer limit'
    : undefined)
  vm.newString(error ?? json).consume((value) =>
    error !== undefined ? ticket.reject(value) : ticket.resolve(value)
  )
  requests.delete(reply.sequence)
  pending.delete(reply.sequence)
}

function inspect(): ProgramState {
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
    return { state: 'running', calls: [...requests.values()] }
  }
  if (state.type === 'rejected') {
    throw new Error(state.error.consume(errorText))
  }
  const json = state.value.consume((value) => vm.getString(value))
  if (pending.size) {
    throw new Error('Program returned with unawaited tool calls')
  }
  if (Buffer.byteLength(json) > PROGRAM_LIMITS.payload) {
    throw new Error('Program result too large')
  }
  return { state: 'complete', value: JSON.parse(json) }
}

function advance(replies: ProgramReply[]) {
  deadline = Date.now() + EVAL_LIMITS.executionMs
  try {
    replies.forEach(deliver)
    port.postMessage(inspect())
  } catch (cause) {
    port.postMessage({
      state: 'failed',
      error: cause instanceof Error ? cause.message : 'Program failed',
    })
  }
}
port.on('message', advance)
advance([])
