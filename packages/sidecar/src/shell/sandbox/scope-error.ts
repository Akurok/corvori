export class SandboxScopeError extends Error {
  constructor(root: string, reason: string) {
    super(
      `The sandbox cannot use ${root} because it overlaps ${reason}. `
        + 'Choose a narrower working directory. If this path was saved, remove it from Allowed Paths.',
    )
  }
}
