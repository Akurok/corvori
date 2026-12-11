import { imageSize } from 'image-size-next'

/** Reads the decoded format and display-oriented dimensions from an image header. */
export function readImageHeader(bytes: Uint8Array) {
  try {
    const { type, width, height, orientation } = imageSize(bytes)
    if (!validDimension(width) || !validDimension(height)) return
    const rotated = orientation !== undefined && orientation >= 5
      && orientation <= 8
    return {
      type,
      imageDimensions: rotated
        ? { width: height, height: width }
        : { width, height },
    }
  } catch {
    // A sample can end before the image header or contain another format.
    return undefined
  }
}

function validDimension(value: number) {
  return Number.isSafeInteger(value) && value > 0
}
