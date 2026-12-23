const template = /^\.env\.(?:example|sample|template)$/i
const sensitiveName =
  /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|id_(?:rsa|ed25519|ecdsa))$/i
const keyBundle = /\.(?:key|p12|pfx)$/i

/** Identify credentials that require review when targeted directly. */
export function isSensitivePath(path: string) {
  const name = path.split(/[\\/]/).at(-1) ?? ''
  return !template.test(name) && (sensitiveName.test(name) || keyBundle.test(name))
}

export function needsSensitiveReview(requested: string, resolved: string) {
  return isSensitivePath(requested) || isSensitivePath(resolved)
}
