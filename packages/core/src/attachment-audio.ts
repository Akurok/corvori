/** Detects RIFF/WAVE files and MPEG Layer III frame headers. */
export async function detectAttachmentAudio(
  bytes: Uint8Array,
  readFrameHeader: (offset: number) => Promise<Uint8Array>,
) {
  const header = new TextDecoder('ascii').decode(bytes.subarray(0, 12))
  if (header.startsWith('RIFF') && header.slice(8) === 'WAVE') return 'audio/wav'
  if (hasMp3FrameHeader(bytes, 0)) return 'audio/mpeg'
  const offset = mp3TagEnd(bytes)
  if (offset === undefined) return
  const hasFrame = offset + 4 <= bytes.length
    ? hasMp3FrameHeader(bytes, offset)
    : hasMp3FrameHeader(await readFrameHeader(offset), 0)
  if (hasFrame) return 'audio/mpeg'
}

function hasMp3FrameHeader(bytes: Uint8Array, offset: number) {
  if (offset + 4 > bytes.length || bytes[offset] !== 0xff) return false
  const flags = bytes[offset + 1]
  const rates = bytes[offset + 2]
  const bitrate = rates >> 4
  return (flags & 0xe6) === 0xe2
    && (flags & 0x18) !== 0x08
    && bitrate !== 0 && bitrate !== 15
    && (rates & 0x0c) !== 0x0c
}

function mp3TagEnd(bytes: Uint8Array) {
  if (bytes.length < 10) return
  const id = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33
  const version = bytes[3]
  if (!id || version < 2 || version > 4) return
  let end = 0
  for (const byte of bytes.subarray(6, 10)) {
    if (byte > 0x7f) return
    end = (end << 7) | byte
  }
  const footer = version === 4 && (bytes[5] & 0x10) !== 0
  return 10 + end + (footer ? 10 : 0)
}
