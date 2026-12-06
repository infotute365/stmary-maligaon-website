import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import sharp from 'sharp'
import { writeLocalUpload } from '../src/server/config/localStorage.js'
import {
  cleanupGalleryTemp,
  MAX_GALLERY_SOURCE_BYTES,
  parseGalleryMultipart,
} from '../src/server/security/galleryMultipart.js'
import { prepareGalleryImage } from '../src/server/middleware/galleryImage.js'
import { serveUpload } from '../src/server/security/serveUpload.js'

const origin = 'http://school.test'

function multipartRequest(files, fields = {}) {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  for (let index = 0; index < files.length; index++) {
    form.append('images', new Blob([files[index]], { type: 'image/png' }), `photo-${index}.png`)
  }
  return new Request(`${origin}/api/gallery`, {
    method: 'POST',
    headers: { origin },
    body: form,
  })
}

async function createTempDir() {
  return mkdtemp(path.join(os.tmpdir(), 'stmarys-gallery-test-'))
}

async function stagedGalleryDirs() {
  return (await readdir(os.tmpdir())).filter(name => name.startsWith('stmarys-gallery-')).sort()
}

async function* galleryMultipartStream(files, boundary) {
  yield `--${boundary}\r\nContent-Disposition: form-data; name="eventName"\r\n\r\nLarge photos\r\n`
  for (let index = 0; index < files.length; index++) {
    yield `--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="source-${index}.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`
    for await (const chunk of createReadStream(files[index])) yield chunk
    yield '\r\n'
  }
  yield `--${boundary}--\r\n`
}

function streamingMultipartRequest(files) {
  const boundary = `gallery-test-${Date.now()}`
  return new Request(`${origin}/api/gallery`, {
    method: 'POST',
    headers: { origin, 'content-type': `multipart/form-data; boundary=${boundary}` },
    body: Readable.toWeb(Readable.from(galleryMultipartStream(files, boundary))),
    duplex: 'half',
  })
}

test('gallery multipart stages four photos and removes the private temporary batch', async () => {
  const request = multipartRequest([Buffer.from('one'), Buffer.from('two'), Buffer.from('three'), Buffer.from('four')], {
    eventName: 'Sports Day',
  })
  const parsed = await parseGalleryMultipart(request)
  try {
    assert.equal(parsed.files.length, 4)
    assert.equal(parsed.body.eventName, 'Sports Day')
    assert.deepEqual(await Promise.all(parsed.files.map(async file => (await readFile(file.path)).toString())), ['one', 'two', 'three', 'four'])
    assert.ok(parsed.tempDir.startsWith(os.tmpdir()))
  } finally {
    await cleanupGalleryTemp(parsed.tempDir)
  }
})

test('gallery multipart rejects a fifth file, oversized sources and oversized requests', async () => {
  const before = await stagedGalleryDirs()
  await assert.rejects(parseGalleryMultipart(multipartRequest(Array.from({ length: 5 }, () => Buffer.from('x')))), {
    status: 400,
    message: 'Maximum 4 gallery photos allowed per event',
  })

  const tooLarge = Buffer.alloc(MAX_GALLERY_SOURCE_BYTES + 1)
  await assert.rejects(parseGalleryMultipart(multipartRequest([tooLarge])), {
    status: 413,
    message: 'Gallery photo exceeds the 50 MiB source limit',
  })

  const emptyForm = new FormData()
  const request = new Request(`${origin}/api/gallery`, {
    method: 'POST',
    headers: { 'content-length': String(201 * 1024 * 1024 + 1) },
    body: emptyForm,
  })
  await assert.rejects(parseGalleryMultipart(request), { status: 413 })
  assert.deepEqual(await stagedGalleryDirs(), before)
})

test('gallery form field validation runs before image preparation', async () => {
  const before = await stagedGalleryDirs()
  await assert.rejects(
    parseGalleryMultipart(multipartRequest([Buffer.from('not an image')], { $where: 'invalid' })),
    { status: 400 },
  )
  assert.deepEqual(await stagedGalleryDirs(), before)
})

test('gallery multipart removes staging data when the request is aborted', async () => {
  const controller = new AbortController()
  const boundary = 'gallery-abort-test'
  const request = new Request(`${origin}/api/gallery`, {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    body: new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode(`--${boundary}\r\nContent-Disposition: form-data; name="eventName"\r\n\r\n`))
      },
    }),
    signal: controller.signal,
    duplex: 'half',
  })
  const before = await stagedGalleryDirs()
  const parsing = parseGalleryMultipart(request)
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await assert.rejects(parsing, { status: 408 })
  assert.deepEqual(await stagedGalleryDirs(), before)
})

test('gallery preparation emits bounded WebP, preserves transparency, and corrects EXIF orientation', async () => {
  const dir = await createTempDir()
  try {
    const rgba = Buffer.alloc(32 * 16 * 4)
    for (let pixel = 0; pixel < 32 * 16; pixel++) {
      rgba[pixel * 4] = pixel % 32 < 16 ? 255 : 0
      rgba[pixel * 4 + 1] = pixel % 32 < 16 ? 0 : 255
      rgba[pixel * 4 + 3] = pixel % 32 < 16 ? 0 : 255
    }
    const transparentPath = path.join(dir, 'transparent.png')
    await sharp(rgba, { raw: { width: 32, height: 16, channels: 4 } }).png().toFile(transparentPath)
    const transparentOutput = await prepareGalleryImage(transparentPath, 'image/png')
    assert.equal(transparentOutput.mimetype, 'image/webp')
    assert.equal(transparentOutput.extension, '.webp')
    assert.ok(transparentOutput.buffer.length < 1_000_000)
    const transparentMetadata = await sharp(transparentOutput.buffer).metadata()
    assert.equal(transparentMetadata.format, 'webp')
    assert.equal(transparentMetadata.hasAlpha, true)
    const { data: pixels, info } = await sharp(transparentOutput.buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const alphas = Array.from({ length: info.width * info.height }, (_, pixel) => pixels[pixel * 4 + 3])
    assert.ok(alphas.some(alpha => alpha < 10))
    assert.ok(alphas.some(alpha => alpha > 245))

    const orientedPath = path.join(dir, 'oriented.jpg')
    await sharp({ create: { width: 40, height: 20, channels: 3, background: '#cc3300' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toFile(orientedPath)
    const orientedOutput = await prepareGalleryImage(orientedPath, 'image/jpeg')
    const orientedMetadata = await sharp(orientedOutput.buffer).metadata()
    assert.equal(orientedMetadata.width, 20)
    assert.equal(orientedMetadata.height, 40)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('gallery preparation rejects corrupt and mislabeled photos and preserves valid animation', async () => {
  const dir = await createTempDir()
  try {
    const corruptPath = path.join(dir, 'corrupt.png')
    await writeFile(corruptPath, '<svg></svg>')
    await assert.rejects(prepareGalleryImage(corruptPath, 'image/png'), { status: 400 })

    const jpegPath = path.join(dir, 'photo.jpg')
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#228844' } }).jpeg().toFile(jpegPath)
    await assert.rejects(prepareGalleryImage(jpegPath, 'image/png'), { status: 400 })

    const animatedGif = Buffer.from(
      '4749463839610100010000000021f904010a0000002c000000000100010080000000ff0000020244010021f904010a0000002c0000000001000100800000000000ff02024c01003b',
      'hex',
    )
    const gifPath = path.join(dir, 'animated.gif')
    await writeFile(gifPath, animatedGif)
    const output = await prepareGalleryImage(gifPath, 'image/gif')
    const metadata = await sharp(output.buffer, { animated: true }).metadata()
    assert.equal(metadata.format, 'webp')
    assert.equal(metadata.pages, 2)
    assert.ok(output.buffer.length < 1_000_000)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('four decodable 5/20/30/40 MB gallery photos are streamed, stored below 1 MB and served as WebP', async () => {
  const dir = await createTempDir()
  const previousCwd = process.cwd()
  let parsed
  const inputSpecs = [
    [2200, 1600, 85],
    [4600, 3400, 80],
    [6500, 4000, 75],
    [7500, 5000, 70],
  ]

  try {
    const sourcePaths = []
    for (let index = 0; index < inputSpecs.length; index++) {
      const [width, height, quality] = inputSpecs[index]
      const raw = randomBytes(width * height * 3)
      const jpeg = await sharp(raw, {
        raw: { width, height, channels: 3 },
        limitInputPixels: 50_000_000,
      }).jpeg({ quality, chromaSubsampling: '4:4:4' }).toBuffer()
      assert.ok(jpeg.length <= MAX_GALLERY_SOURCE_BYTES)
      const sourcePath = path.join(dir, `source-${index}.jpg`)
      await writeFile(sourcePath, jpeg)
      sourcePaths.push(sourcePath)
    }

    process.chdir(dir)
    await mkdir(path.join(dir, 'uploads', 'images'), { recursive: true })
    parsed = await parseGalleryMultipart(streamingMultipartRequest(sourcePaths))
    assert.equal(parsed.files.length, 4)

    const measurements = []
    for (let index = 0; index < parsed.files.length; index++) {
      const originalBytes = (await stat(sourcePaths[index])).size
      const prepared = await prepareGalleryImage(parsed.files[index].path, parsed.files[index].mimetype)
      assert.equal(prepared.mimetype, 'image/webp')
      assert.equal(prepared.extension, '.webp')
      assert.ok(prepared.buffer.length < 1_000_000, `output size ${prepared.buffer.length}`)
      const filename = `gallery-test-${index}.webp`
      await writeLocalUpload(`images/${filename}`, prepared.buffer)
      const response = await serveUpload(
        new Request(`${origin}/api/files/images/${filename}`),
        { params: Promise.resolve({ path: ['images', filename] }) },
      )
      const served = Buffer.from(await response.arrayBuffer())
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), 'image/webp')
      assert.equal(Number(response.headers.get('content-length')), prepared.buffer.length)
      assert.deepEqual(served, prepared.buffer)
      measurements.push({ originalBytes, savedBytes: served.length })
    }
    console.log('Gallery source/saved byte sizes:', JSON.stringify(measurements))
  } finally {
    if (parsed) await cleanupGalleryTemp(parsed.tempDir)
    if (process.cwd() !== previousCwd) process.chdir(previousCwd)
    await rm(path.join(dir, 'uploads'), { recursive: true, force: true })
    await rm(dir, { recursive: true, force: true })
  }
})
