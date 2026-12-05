import express from 'express'
import { isIP } from 'node:net'

import { createAdminFiles } from './admin-files.js'
import { createHttpError, VIDEO_EXTENSIONS } from './files.js'

const DEFAULT_UPLOAD_LIMIT = 4 * 1024 ** 3
const SAFE_METHODS = new Set(['GET', 'HEAD'])
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function isLoopbackPeer(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function requestOrigin(request, trustProxy) {
  const localPeer = isLoopbackPeer(request.socket.remoteAddress)
  const proxiedHttps = trustProxy && localPeer && request.get('X-Forwarded-Proto') === 'https'
  const secure = request.socket.encrypted || proxiedHttps
  let url
  try {
    url = new URL(`${secure ? 'https' : 'http'}://${request.get('Host') ?? ''}`)
  } catch {
    throw createHttpError('Invalid management address.', 400)
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const directHost = isIP(hostname) || localPeer && LOOPBACK_HOSTS.has(url.hostname)
  if (!directHost && !proxiedHttps) {
    throw createHttpError('Open video management using the server’s IP address.', 403)
  }
  return url
}

function fileError(error) {
  switch (error.code) {
    case 'EEXIST': return createHttpError('A file or folder with that name already exists.', 409)
    case 'ENOENT': case 'ENOTDIR': return createHttpError('File or folder not found.', 404)
    case 'EACCES': case 'EPERM': return createHttpError('The server cannot change files in this folder.', 403)
    case 'ENOSPC': case 'EDQUOT': return createHttpError('There is not enough free disk space.', 507)
    case 'EXDEV': case 'ENOTSUP': case 'EOPNOTSUPP':
      return createHttpError('This operation needs a filesystem that supports moving files without overwriting.', 409)
    default: return error
  }
}

export function createAdminRouter({ rootDir, language, maxUploadBytes = DEFAULT_UPLOAD_LIMIT, trustProxy = false }) {
  const router = express.Router()
  const files = createAdminFiles(rootDir)
  const parseJson = express.json({ limit: '16kb' })
  let activeUploads = 0

  router.use((request, response, next) => {
    response.setHeader('Cache-Control', 'no-store')
    const origin = requestOrigin(request, trustProxy).origin
    if (!SAFE_METHODS.has(request.method) && request.get('Origin') !== origin) {
      throw createHttpError('Open the management page on this server to make changes.', 403)
    }
    next()
  })

  router.get('/config', (_request, response) => {
    response.json({ language, maxUploadBytes, extensions: [...VIDEO_EXTENSIONS] })
  })

  router.get('/files', async (request, response) => {
    response.json(await files.list(request.query.path ?? ''))
  })

  router.post('/folders', parseJson, async (request, response) => {
    await files.createFolder(request.body?.path, request.body?.name)
    response.sendStatus(201)
  })

  router.post('/uploads', async (request, response) => {
    if (!request.is('application/octet-stream')) throw createHttpError('Choose a video file to upload.', 415)
    if (Number(request.get('Content-Length')) > maxUploadBytes) {
      throw createHttpError('The video exceeds the upload limit.', 413)
    }
    if (activeUploads >= 3) throw createHttpError('The server is busy uploading. Try again shortly.', 429)

    const controller = new AbortController()
    const abort = () => controller.abort()
    activeUploads += 1
    response.once('close', abort)
    try {
      if (response.destroyed) abort()
      await files.upload(request, request.query.path ?? '', request.query.name, maxUploadBytes, controller.signal)
      response.sendStatus(201)
    } finally {
      activeUploads -= 1
      response.off('close', abort)
    }
  })

  router.patch('/files', parseJson, async (request, response) => {
    await files.changeVideo(request.body?.path, request.body?.destination, request.body?.name)
    response.sendStatus(204)
  })

  router.delete('/files', async (request, response) => {
    await files.removeVideo(request.query.path)
    response.sendStatus(204)
  })

  router.use((error, _request, response, next) => {
    if (!response.destroyed) next(fileError(error))
  })
  return router
}
