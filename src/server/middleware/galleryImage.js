import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { badRequest } from '../security/errors.js'

export const GALLERY_OUTPUT_LIMIT = 1_000_000
export const GALLERY_MAX_INPUT_PIXELS = 50_000_000
export const GALLERY_MAX_INPUT_DIMENSION = 12_000
export const GALLERY_MAX_FRAMES = 100

const formats = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
}

const attempts = [
  [2560, 1920, 82], [2560, 1920, 76], [2560, 1920, 70], [2560, 1920, 64],
  [2048, 1536, 70], [2048, 1536, 60],
  [1600, 1200, 65], [1600, 1200, 55],
  [1280, 960, 55], [1280, 960, 45],
  [960, 720, 40],
]

function frameDimensions(metadata) {
  return {
    width: metadata.width || 0,
    height: metadata.pageHeight || metadata.height || 0,
    frames: metadata.pages || 1,
  }
}

export async function prepareGalleryImage(filePath, mimetype) {
  const expectedFormat = formats[mimetype]
  if (!expectedFormat) throw badRequest('Only JPEG, PNG, GIF and WebP gallery photos are supported')

  let metadata
  let animated
  let source
  let animationWasFlattened = false
  try {
    source = await readFile(filePath)
    const image = sharp(source, { animated: true, limitInputPixels: GALLERY_MAX_INPUT_PIXELS, failOn: 'error' })
    try {
      metadata = await image.metadata()
    } finally {
      image.destroy()
    }
    const dimensions = frameDimensions(metadata)
    animated = dimensions.frames > 1
    if (
      metadata.format !== expectedFormat ||
      dimensions.width < 1 ||
      dimensions.height < 1 ||
      dimensions.width > GALLERY_MAX_INPUT_DIMENSION ||
      dimensions.height > GALLERY_MAX_INPUT_DIMENSION ||
      dimensions.frames > GALLERY_MAX_FRAMES ||
      dimensions.width * dimensions.height * dimensions.frames > GALLERY_MAX_INPUT_PIXELS
    ) {
      throw badRequest('Invalid or excessively large gallery photo')
    }
    const decoder = sharp(source, { animated: true, limitInputPixels: GALLERY_MAX_INPUT_PIXELS, failOn: 'error' })
    try {
      await decoder.stats()
    } finally {
      decoder.destroy()
    }
  } catch (error) {
    if (error.status) throw error
    throw badRequest('Invalid or corrupt gallery photo')
  }

  for (const [width, height, quality] of attempts) {
    try {
      const transformer = sharp(source, {
        animated,
        limitInputPixels: GALLERY_MAX_INPUT_PIXELS,
        failOn: 'error',
      })
      let result
      try {
        result = await transformer
          .rotate()
          .resize({ width, height, fit: 'inside', withoutEnlargement: true })
          .webp({
            quality,
            alphaQuality: 90,
            effort: 5,
            ...(animated ? { loop: metadata.loop || 0, delay: metadata.delay } : {}),
          })
          .toBuffer()
      } finally {
        transformer.destroy()
      }

      if (result.length >= GALLERY_OUTPUT_LIMIT) continue
      const outputMetadata = await sharp(result, { animated: true, limitInputPixels: GALLERY_MAX_INPUT_PIXELS }).metadata()
      if (outputMetadata.format !== 'webp') continue
      if (animated && (outputMetadata.pages || 1) !== (metadata.pages || 1)) {
        animationWasFlattened = true
        continue
      }
      source = null
      return { buffer: result, mimetype: 'image/webp', extension: '.webp' }
    } catch (error) {
      if (error.status) throw error
      throw badRequest(animated
        ? 'Animated gallery photo could not be preserved during compression'
        : 'Gallery photo could not be compressed')
    }
  }

  source = null
  throw badRequest(animated
    ? animationWasFlattened
      ? 'Animated photo could not be preserved as WebP below 1,000,000 bytes. Upload a shorter or smaller animation.'
      : 'Animated photo could not be compressed below 1,000,000 bytes. Upload a shorter or smaller animation.'
    : 'Photo could not be compressed below 1,000,000 bytes. Try a lower-resolution image.')
}
