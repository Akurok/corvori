import type { BrowserCommand, BrowserObservation } from '@cv/core/browser'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

type AXNode = {
  role: { value: string }
  name?: { value: string }
  backendDOMNodeId?: number
  ignored: boolean
}

type NodeId = { backendNodeId: number }

type Position = { x: number; y: number }

export class Automation {
  private revision = 0
  private references = new Map<string, Map<string, NodeId>>()
  readonly errors: string[] = []
  needsPaint = true

  /** Force a compositor frame before sending pointer input to a hidden view. */
  async paint() {
    if (!this.needsPaint) return
    await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 1 })
    this.needsPaint = false
  }

  constructor(private page: Electron.WebContents) {}

  reset() {
    this.needsPaint = true
    this.revision++
    this.errors.length = 0
    this.references.clear()
  }

  send(method: string, params?: object) {
    return this.page.debugger.sendCommand(method, params)
  }

  private async tree(
    frame: { frame: { id: string }; childFrames?: typeof frame[] },
  ): Promise<AXNode[]> {
    const { nodes } = await this.send('Accessibility.getFullAXTree', {
      frameId: frame.frame.id,
    })
    for (const child of frame.childFrames ?? []) {
      const inner = await this.tree(child).catch(() => [])
      nodes.push(...inner)
    }
    return nodes
  }

  private async inspect(actor: string) {
    const { frameTree } = await this.send('Page.getFrameTree')
    const nodes = await this.tree(frameTree)
    const refs = new Map<string, NodeId>()
    const prefix = '@' + randomUUID().slice(0, 8) + ':e'
    let snapshot = ''
    for (const node of nodes) {
      if (node.ignored || !node.backendDOMNodeId || snapshot.length >= 12000) continue
      const ref = prefix + (refs.size + 1)
      refs.set(ref, { backendNodeId: node.backendDOMNodeId })
      snapshot += node.role.value + ' '
        + JSON.stringify(node.name?.value?.slice(0, 500) ?? '') + ' [ref=' + ref + ']\n'
    }
    this.references.set(actor, refs)
    const text = await this.page.executeJavaScriptInIsolatedWorld(1001, [{
      code: "document.body?.innerText.slice(0,8000)??''",
    }])
    return { snapshot, text }
  }

  private async locate(actor: string, selector: string) {
    if (selector.startsWith('@')) {
      const ref = this.references.get(actor)?.get(selector)
      if (!ref) throw new Error('Stale reference')
      return ref
    }
    const { root } = await this.send('DOM.getDocument')
    const { nodeIds } = await this.send('DOM.querySelectorAll', {
      nodeId: root.nodeId,
      selector,
    })
    if (nodeIds.length !== 1) throw new Error('Expected one element')
    const { node } = await this.send('DOM.describeNode', { nodeId: nodeIds[0] })
    return { backendNodeId: node.backendNodeId } as NodeId
  }

  private async details(node: NodeId) {
    const { object } = await this.send('DOM.resolveNode', node)
    try {
      const { result } = await this.send('Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: `function() {
         return {
          tag: this.tagName,text:this.textContent?.slice(0,4000),
          attributes: Array.from(this.attributes || []).filter(a => a.name !== 'value').slice(0, 30).map(a => [a.name, a.value.slice(0,256)]),
          bounds: this.getBoundingClientRect().toJSON(),
          display: getComputedStyle(this).display,
          disabled: this.matches(':disabled,[aria-disabled=true],[inert]'),
          editable: !this.readOnly && (this.isContentEditable || this.matches('input:not([type=hidden],[type=file],[type=button],[type=submit]),textarea'))
          }
        }`,
        returnByValue: true,
      })
      return result.value
    } finally {
      await this.send('Runtime.releaseObject', { objectId: object.objectId }).catch(
        () => {},
      )
    }
  }

  private async point(node: NodeId) {
    await this.send('DOM.scrollIntoViewIfNeeded', node)
    const { model } = await this.send('DOM.getBoxModel', node)
    const [x1, y1, , , x2, y2] = model.border
    const x = Math.floor((x1 + x2) / 2)
    const y = Math.floor((y1 + y2) / 2)
    const hit = await this.send('DOM.getNodeForLocation', { x, y, pierce: true })
    const details = await this.details(node)
    if (details.disabled || !model.width || !model.height) return
    if (hit.backendNodeId !== node.backendNodeId) {
      const { object: target } = await this.send('DOM.resolveNode', node)
      const { object: child } = await this.send('DOM.resolveNode', {
        backendNodeId: hit.backendNodeId,
      })
      try {
        const { result } = await this.send('Runtime.callFunctionOn', {
          objectId: target.objectId,
          functionDeclaration: 'function(child){return this.contains(child)}',
          arguments: [{ objectId: child.objectId }],
          returnByValue: true,
        })
        if (!result.value) return
      } finally {
        for (const obj of [target, child]) {
          await this.send('Runtime.releaseObject', { objectId: obj.objectId })
        }
      }
    }
    return { x, y, editable: details.editable }
  }

  private async ready(actor: string, selector: string) {
    const revision = this.revision
    let previous: Position | undefined
    const end = Date.now() + 3000
    while (Date.now() < end && revision === this.revision) {
      const node = await this.locate(actor, selector).catch(() => undefined)
      const point = node && await this.point(node).catch(() => undefined)
      if (
        revision === this.revision && node && point && previous?.x === point.x
        && previous.y === point.y
      ) return { node, point }
      previous = point
      await delay(50)
    }
    throw new Error('Element unavailable')
  }

  async click({ x, y }: Position) {
    const revision = this.revision
    await this.paint()
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      if (revision !== this.revision) throw new Error('Document changed')
      await this.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        clickCount: 1,
      })
    }
  }

  async key(input: string) {
    const parts = input.split('+')
    const key = parts.pop()!
    const modifiers = (parts.includes('Alt') ? 1 : 0)
      | (parts.includes('Control') ? 2 : 0)
      | (parts.includes('Meta') ? 4 : 0) | (parts.includes('Shift') ? 8 : 0)
    const codes: Record<string, number> = {
      Enter: 13,
      Tab: 9,
      Backspace: 8,
      Delete: 46,
      Escape: 27,
      ArrowDown: 40,
      ArrowUp: 38,
      ArrowLeft: 37,
      ArrowRight: 39,
      Home: 36,
      End: 35,
    }
    const windowsVirtualKeyCode = codes[key]
      ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0)
    const text = key === 'Enter' ? '\r' : !modifiers && key.length === 1 ? key : undefined

    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      modifiers,
      windowsVirtualKeyCode,
      text,
    })
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      modifiers,
      windowsVirtualKeyCode,
    })
  }

  async scroll(x: number, y: number, deltaX: number, deltaY: number) {
    await this.paint()
    return this.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX,
      deltaY,
    })
  }

  private async interact(actor: string, input: BrowserCommand) {
    if (!input.selector) throw new Error('Missing selector')
    const revision = this.revision
    const { node, point } = await this.ready(actor, input.selector)
    if (input.action === 'click') return this.click(point)
    if (!point.editable) throw new Error('Not editable')
    await this.send('DOM.focus', node)
    await this.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'a',
      commands: ['selectAll'],
    })
    if (revision !== this.revision) throw new Error('Document changed')
    await this.send('Input.insertText', { text: input.text ?? '' })
  }

  async act(actor: string, input: BrowserCommand): Promise<BrowserObservation> {
    const { action, selector } = input
    let detail = {}
    if (action === 'inspect' || action === 'navigate' || action === 'open') {
      detail = selector
        ? await this.details(await this.locate(actor, selector))
        : await this.inspect(actor)
    }
    if (action === 'click' || action === 'type') await this.interact(actor, input)
    if (action === 'press') await this.key(input.text ?? 'Enter')
    if (action === 'scroll') await this.scroll(40, 40, 0, input.delta ?? 600)
    if (action === 'errors') detail = { errors: this.errors }
    const text = JSON.stringify({
      url: this.page.getURL(),
      title: this.page.getTitle(),
      ...detail,
    })
    if (action === 'screenshot') {
      const { data } = await this.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 80,
      })
      return { text, image: data }
    }
    return { text }
  }
}
