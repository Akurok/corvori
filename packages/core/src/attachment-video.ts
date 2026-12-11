const decoder = new TextDecoder('ascii')

/** Matches an ISO Base Media File Format ftyp box with an MP4 brand. */
export function hasMp4Signature(bytes: Uint8Array) {
  if (bytes.length < 16 || readAscii(bytes, 4, 8) !== 'ftyp') return false
  const size = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0)
  if (size < 16 || size > bytes.length || size % 4 !== 0) return false
  if (readAscii(bytes, 8, 11) === 'mp4') return true
  for (let offset = 16; offset < size; offset += 4) {
    if (readAscii(bytes, offset, offset + 3) === 'mp4') return true
  }
  return false
}

/** Matches the EBML magic and a WebM DocType in the initial header. */
export function hasWebmSignature(bytes: Uint8Array) {
  if (bytes.length < 4) return false
  const magic = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0)
  if (magic !== 0x1a45dfa3) return false
  const end = Math.min(bytes.length, 38)
  for (let offset = 4; offset + 2 < end; offset++) {
    if (bytes[offset] !== 0x42 || bytes[offset + 1] !== 0x82) continue
    const start = webmDocTypeStart(bytes, offset + 2)
    if (start !== undefined && readAscii(bytes, start, start + 4) === 'webm') {
      return true
    }
  }
  return false
}

function webmDocTypeStart(bytes: Uint8Array, offset: number) {
  // EBML encodes the size field's width in the first set bit.
  const width = Math.clz32(bytes[offset]) - 23
  if (width > 8 || offset + width > bytes.length) return
  let size = bytes[offset] & (0xff >> width)
  for (let index = 1; index < width; index++) {
    size = size * 256 + bytes[offset + index]
    if (size > 4) return
  }
  if (size === 4) return offset + width
}

function readAscii(bytes: Uint8Array, start: number, end: number) {
  return decoder.decode(bytes.subarray(start, end))
}
