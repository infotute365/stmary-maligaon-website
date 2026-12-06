import Busboy from 'busboy'
import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { badRequest } from './errors.js'
import { validateFlatBody } from './request.js'

export const MAX_GALLERY_FILES = 4
export const MAX_GALLERY_SOURCE_BYTES = 50 * 1024 * 1024
export const MAX_GALLERY_REQUEST_BYTES = MAX_GALLERY_FILES * MAX_GALLERY_SOURCE_BYTES + 1024 * 1024

const requestTimeoutMs = 5 * 60 * 1000
const idleTimeoutMs = 60 * 1000
const imageMimeTypes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

function uploadError(message, status = 400) {
  return Object.assign(new Error(message), { status })
}

export async function parseGalleryMultipart(request) {
  const contentType = request.headers.get('content-type') || ''
  if (!/^multipart\/form-data\s*;/i.test(contentType)) throw badRequest('Expected a multipart gallery upload')

  const declaredLength = Number(request.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > MAX_GALLERY_REQUEST_BYTES) {
    throw uploadError('Gallery upload exceeds the 201 MiB batch limit', 413)
  }
  if (request.signal.aborted) throw uploadError('Gallery upload was aborted', 408)
  if (!request.body) throw badRequest('Invalid multipart form')

  const parser = Busboy({
    headers: { 'content-type': contentType },
    limits: {
      fileSize: MAX_GALLERY_SOURCE_BYTES,
      files: MAX_GALLERY_FILES + 1,
      fields: 30,
      fieldNameSize: 100,
      fieldSize: 20000,
      parts: 35,
      headerPairs: 50,
    },
  })
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stmarys-gallery-'))
  const body = Object.create(null)
  const files = []
  const fileWrites = []
  const source = Readable.fromWeb(request.body)
  const abortController = new AbortController()

  let failure
  let totalBytes = 0
  let lastActivity = Date.now()
  const fail = error => {
    if (failure) return
    failure = error
    abortController.abort(error)
  }
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      totalBytes += chunk.length
      lastActivity = Date.now()
      if (totalBytes > MAX_GALLERY_REQUEST_BYTES) {
        callback(uploadError('Gallery upload exceeds the 201 MiB batch limit', 413))
      } else {
        callback(null, chunk)
      }
    },
  })

  parser.on('field', (name, value, info) => {
    if (info.nameTruncated || info.valueTruncated) return fail(badRequest('Gallery form field is too long'))
    if (Object.hasOwn(body, name)) return fail(badRequest('Duplicate form field'))
    body[name] = value
  })
  parser.on('file', (field, stream, info) => {
    if (field !== 'images') {
      stream.on('error', () => {})
      stream.resume()
      return fail(badRequest('Unexpected upload field'))
    }
    if (files.length >= MAX_GALLERY_FILES) {
      stream.on('error', () => {})
      stream.resume()
      return fail(badRequest('Maximum 4 gallery photos allowed per event'))
    }
    if (!info.filename) {
      stream.on('error', () => {})
      stream.resume()
      return fail(badRequest('Gallery photo is empty'))
    }
    if (!imageMimeTypes.has(info.mimeType)) {
      stream.on('error', () => {})
      stream.resume()
      return fail(badRequest('Only JPEG, PNG, GIF and WebP gallery photos are supported'))
    }

    const stagedFile = {
      path: path.join(tempDir, `${files.length}.upload`),
      originalname: info.filename,
      mimetype: info.mimeType,
    }
    files.push(stagedFile)
    stream.on('limit', () => fail(uploadError('Gallery photo exceeds the 50 MiB source limit', 413)))
    fileWrites.push(pipeline(stream, createWriteStream(stagedFile.path, { flags: 'wx', mode: 0o600 })).catch(fail))
  })
  parser.on('filesLimit', () => fail(badRequest('Maximum 4 gallery photos allowed per event')))
  parser.on('fieldsLimit', () => fail(badRequest('Too many gallery form fields')))
  parser.on('partsLimit', () => fail(badRequest('Too many multipart fields')))

  const bodyPipeline = pipeline(source, limiter, parser, { signal: abortController.signal })
  const abort = () => fail(uploadError('Gallery upload was aborted', 408))
  const startedAt = Date.now()
  const watchdog = setInterval(() => {
    const now = Date.now()
    if (now - startedAt >= requestTimeoutMs) fail(uploadError('Gallery upload timed out', 408))
    else if (now - lastActivity >= idleTimeoutMs) fail(uploadError('Gallery upload timed out while receiving data', 408))
  }, 1000)
  request.signal.addEventListener('abort', abort, { once: true })

  try {
    if (request.signal.aborted) abort()
    await bodyPipeline
    await Promise.all(fileWrites)
    if (failure) throw failure
    validateFlatBody(body)
    return { body, files, tempDir }
  } catch (error) {
    await Promise.all(fileWrites)
    await fs.rm(tempDir, { recursive: true, force: true })
    throw failure || (error.status ? error : badRequest('Invalid multipart form'))
  } finally {
    clearInterval(watchdog)
    request.signal.removeEventListener('abort', abort)
  }
}

export async function cleanupGalleryTemp(tempDir) {
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true })
}
