import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten'
import { getQuickJS, getQuickJSSync } from 'quickjs-emscripten'

import { SESSION_ENV_NAMES } from './env'
import type { EvalHelpers } from './evaluate'
import { EVAL_LIMITS } from './limits'
import type { EvalContext, JsonValue, ReadFileOptions, VariableStore } from './types'

/** Loads the isolated engine before synchronous rendering inside a worker. */
export const initializeEvaluator = getQuickJS

const ENV_PARAMS = SESSION_ENV_NAMES.join(',')

/** Creates a fresh guest with copied values and explicitly bridged helpers. */
export function createSandbox(
  context: EvalContext,
  store: VariableStore,
  helpers: EvalHelpers,
) {
  const runtime = getQuickJSSync().newRuntime()
  runtime.setMemoryLimit(EVAL_LIMITS.memoryBytes)
  runtime.setMaxStackSize(EVAL_LIMITS.stackBytes)
  let deadline = Date.now() + EVAL_LIMITS.executionMs
  runtime.setInterruptHandler(() => Date.now() >= deadline)
  const vm = runtime.newContext()
  let usedShell = false
  let jsonParse: QuickJSHandle | undefined

  try {
    jsonParse = captureJsonParse(vm)
    bindContext(vm, context, jsonParse)
    bindHelpers(vm, store, helpers, jsonParse, (elapsed) => {
      usedShell = true
      deadline += elapsed
    })
  } catch (error) {
    jsonParse?.dispose()
    vm.dispose()
    runtime.dispose()
    throw error
  }

  return {
    usedShell: () => usedShell,
    run(body: string): unknown {
      usedShell = false
      const source = `(function(${ENV_PARAMS}) {${body}\n})(${ENV_PARAMS})`
      const result = vm.evalCode(source)
      if (result.error) {
        result.error.dispose()
        // Guest error objects can themselves have hostile getters/stringifiers.
        throw new Error(
          'Dynamic JavaScript failed or exceeded its resource limit',
        )
      }
      try {
        return vm.dump(result.value)
      } finally {
        result.value.dispose()
      }
    },
    dispose() {
      jsonParse.dispose()
      vm.dispose()
      runtime.dispose()
    },
  }
}

function captureJsonParse(vm: QuickJSContext): QuickJSHandle {
  const jsonGlobal = vm.getProp(vm.global, 'JSON')
  try {
    return vm.getProp(jsonGlobal, 'parse')
  } finally {
    jsonGlobal.dispose()
  }
}

function bindContext(
  vm: QuickJSContext,
  context: EvalContext,
  jsonParse: QuickJSHandle,
) {
  const values = {
    ...context,
    agent: context.assistant,
    assistant: context.assistant,
    char: context.assistant,
    ai: context.assistant,
    tools: context.tools ?? [],
    isAdmin: context.isAdmin ?? false,
    userCount: context.userCount ?? 0,
    agentCount: context.agentCount ?? 0,
  }
  for (const name of SESSION_ENV_NAMES) {
    const value = values[name as keyof typeof values]
    const handle = jsonHandle(vm, value, jsonParse)
    vm.setProp(vm.global, name, handle)
    handle.dispose()
  }
}

function bindHelpers(
  vm: QuickJSContext,
  store: VariableStore,
  helpers: EvalHelpers,
  jsonParse: QuickJSHandle,
  extendDeadline: (elapsed: number) => void,
) {
  const functions = {
    getVar: (key: QuickJSHandle) =>
      jsonHandle(vm, store.get(stringArg(vm, key)), jsonParse),
    setVar: (key: QuickJSHandle, value: QuickJSHandle) => {
      const data: unknown = vm.dump(value)
      // JSON transfer prevents guest objects or functions crossing into the host.
      const encoded = JSON.stringify(data)
      if (encoded === undefined) throw new Error('setVar requires a JSON value')
      store.set(stringArg(vm, key), JSON.parse(encoded) as JsonValue)
      return vm.undefined
    },
    shell: (...args: QuickJSHandle[]) => {
      if (!helpers.shell) return vm.newString('Not an admin')
      const values = args.map((value) => stringArg(vm, value))
      if (!values[0]?.trim() || values.some((value) => value.includes('\0'))) {
        return vm.newString('Expected a shell command and string arguments')
      }
      const start = Date.now()
      try {
        return vm.newString(helpers.shell(...values))
      } finally {
        extendDeadline(Date.now() - start)
      }
    },
    readFile: (...args: QuickJSHandle[]) => {
      if (args.length > 2) throw new Error('readFile accepts path and options')
      const [path, options] = args
      const filePath = stringArg(vm, path!)
      const settings = helperOptions(vm, options)
      return vm.newString(helpers.readFile?.(filePath, settings) ?? '')
    },
    fileExists: (...args: QuickJSHandle[]) => {
      if (args.length !== 1) throw new Error('fileExists accepts only a path')
      return helpers.fileExists?.(stringArg(vm, args[0]!)) ? vm.true : vm.false
    },
  }
  for (const [name, callback] of Object.entries(functions)) {
    const handle = vm.newFunction(name, callback)
    vm.setProp(vm.global, name, handle)
    handle.dispose()
  }
}

function stringArg(vm: QuickJSContext, value: QuickJSHandle): string {
  if (!value || vm.typeof(value) !== 'string') {
    throw new Error('Expected a string argument')
  }
  return vm.getString(value)
}

function jsonHandle(
  vm: QuickJSContext,
  value: unknown,
  jsonParse: QuickJSHandle,
): QuickJSHandle {
  if (value === undefined) return vm.undefined.dup()
  if (value === null) return vm.null.dup()
  if (typeof value === 'boolean') return (value ? vm.true : vm.false).dup()
  if (typeof value === 'number') {
    return Number.isFinite(value) ? vm.newNumber(value) : vm.null.dup()
  }
  if (typeof value === 'string') return vm.newString(value)

  const encoded = JSON.stringify(value)
  if (encoded === undefined) return vm.undefined.dup()
  const raw = vm.newString(encoded)
  try {
    return vm.unwrapResult(vm.callFunction(jsonParse, vm.undefined, raw))
  } finally {
    raw.dispose()
  }
}

/** Copies only validated file options across the guest boundary. */
function helperOptions(
  vm: QuickJSContext,
  options?: QuickJSHandle,
): ReadFileOptions | undefined {
  if (!options || vm.typeof(options) === 'undefined') {
    return undefined
  }

  const value = vm.dump(options) as ReadFileOptions | null
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a filesystem options object')
  }

  if (Object.keys(value).some((key) => key !== 'wrap')) {
    throw new Error('Unsupported file option')
  }
  const { wrap } = value
  if (wrap !== undefined && typeof wrap !== 'boolean') {
    throw new Error('Expected a boolean wrap option')
  }
  return { wrap }
}
