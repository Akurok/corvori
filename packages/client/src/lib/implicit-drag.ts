/** Prevent native link and image drags unless the element opted in. */
export function preventImplicitDrag(event: DragEvent): void {
  const target = event.target
  if (
    target instanceof Element &&
    target.matches('a[href], img') &&
    !target.matches('[draggable="true" i]')
  ) {
    event.preventDefault()
  }
}
