import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { createHttpError, isInsideRoot, isVisibleLibraryName, sortNodes, VIDEO_EXTENSIONS } from './files.js'

const invalidPath = () => createHttpError('Choose a path inside the video library.', 400)

function pathParts(value) {
  if (value === '') return []
  if (typeof value !== 'string' || value.length > 4096) throw invalidPath()
  const parts = value.split('/')
  if (parts.some((part) => !part || !isVisibleLibraryName(part) || part.includes('\0')
    || (path.sep === '\\' && /[\\:]|[. ]$/.test(part)))) throw invalidPath()
  return parts
}

function validateName(name, video = false) {
  if (typeof name !== 'string' || !name.trim() || Buffer.byteLength(name) > 255
    || !isVisibleLibraryName(name) || /[<>:"/\\|?*\u0000-\u001f]|[. ]$/.test(name)
    || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name)) {
    throw createHttpError('Enter a valid file or folder name.', 400)
  }
  if (video && !VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase())) {
    throw createHttpError('Unsupported video file type.', 400)
  }
  return name
}

function isMissing(error) {
  return error.code === 'ENOENT' || error.code === 'ENOTDIR'
}

async function describe(root, parent, entry) {
  const stats = await lstat(path.join(root, ...parent, entry.name)).catch((error) => {
    if (!isMissing(error)) throw error
    return null
  })
  if (!stats) return null
  const video = stats.isFile() && VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
  if (!video && !stats.isDirectory()) return null
  return {
    type: video ? 'file' : 'directory', name: entry.name, path: [...parent, entry.name].join('/'),
    ...(video && { size: stats.size, modifiedAt: stats.mtime.toISOString() }),
  }
}

function hasVideoHeader(bytes, extension) {
  switch (extension) {
    case '.mp4': case '.mov': case '.m4v': case '.3gp':
      return bytes.length >= 8 && ['ftyp', 'styp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot', 'uuid']
        .includes(bytes.toString('ascii', 4, 8))
    case '.mkv': case '.webm':
      return bytes.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex'))
    case '.avi':
      return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'AVI '
    case '.wmv':
      return bytes.subarray(0, 16).equals(Buffer.from('3026b2758e66cf11a6d900aa0062ce6c', 'hex'))
    case '.ogv':
      return bytes.toString('ascii', 0, 4) === 'OggS'
    case '.mpe': case '.mpeg': case '.mpg':
      return bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && [0xb3, 0xba].includes(bytes[3])
    case '.ts': case '.mts': case '.m2ts':
      return [[0, 188], [4, 192], [0, 204]].some(([start, stride]) => (
        bytes[start] === 0x47 && bytes[start + stride] === 0x47 && bytes[start + 2 * stride] === 0x47
      ))
    default:
      return false
  }
}

export function createAdminFiles(rootDir) {
  const moving = new Set()

  async function resolveEntry(relativePath, directory) {
    const root = await realpath(rootDir)
    const parts = pathParts(relativePath)
    if (!parts.length && !directory) throw invalidPath()

    let absolute = root
    let stats
    for (const part of parts) {
      if (stats && !stats.isDirectory()) throw createHttpError('File or folder not found.', 404)
      absolute = path.join(absolute, part)
      stats = await lstat(absolute).catch((error) => {
        if (isMissing(error)) throw createHttpError('File or folder not found.', 404)
        throw error
      })
      if (stats.isSymbolicLink()) throw invalidPath()
    }
    absolute = await realpath(absolute).catch((error) => {
      if (isMissing(error)) throw createHttpError('File or folder not found.', 404)
      throw error
    })
    if (!isInsideRoot(root, absolute) || isInsideRoot(path.join(root, '.video'), absolute)) throw invalidPath()
    if (directory ? stats && !stats.isDirectory() : !stats?.isFile()) {
      throw createHttpError('File or folder not found.', 404)
    }
    const name = parts.length ? path.basename(absolute) : ''
    if (!directory && !VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase())) {
      throw createHttpError('Unsupported video file type.', 400)
    }
    return { root, absolute, parts, name }
  }

  async function list(relativePath) {
    const { absolute, parts, root } = await resolveEntry(relativePath, true)
    const entries = await readdir(absolute, { withFileTypes: true })
    const items = entries.filter((entry) => isVisibleLibraryName(entry.name) && (
      entry.isDirectory() || entry.isFile() && VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
    ))
    const results = []
    // Read bounded batches to avoid exhausting file descriptors in large directories.
    for (let index = 0; index < items.length; index += 64) {
      results.push(...await Promise.all(items.slice(index, index + 64).map((entry) => describe(root, parts, entry))))
    }
    return { rootName: path.basename(root) || root, path: relativePath, items: results.filter(Boolean).sort(sortNodes) }
  }

  async function createFolder(parent, inputName) {
    const name = validateName(inputName)
    const { absolute } = await resolveEntry(parent, true)
    await mkdir(path.join(absolute, name))
  }

  async function upload(request, parent, inputName, limit, signal) {
    const name = validateName(inputName, true)
    const destination = await resolveEntry(parent, true)
    const target = path.join(destination.absolute, name)
    const temporary = path.join(destination.absolute, `.video-upload-${randomUUID()}.part`)
    const targetExists = await lstat(target).then(() => true, (error) => {
      if (isMissing(error)) return false
      throw error
    })
    if (targetExists) throw createHttpError('A file or folder with that name already exists.', 409)

    const head = Buffer.alloc(1024)
    let length = 0
    async function* body() {
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        if (length + chunk.length > limit) throw createHttpError('The video exceeds the upload limit.', 413)
        if (length < head.length) chunk.copy(head, length)
        length += chunk.length
        yield chunk
      }
    }

    const handle = await open(temporary, 'wx', 0o600)
    try {
      await pipeline(Readable.from(body()), handle.createWriteStream(), { signal })
      if (!hasVideoHeader(head.subarray(0, length), path.extname(name).toLowerCase())) {
        throw createHttpError('The file does not have a supported video header.', 415)
      }
      if ((await resolveEntry(parent, true)).absolute !== destination.absolute) throw invalidPath()
      signal.throwIfAborted()
      // Linking makes the completed file visible and fails if the destination was taken meanwhile.
      await link(temporary, target)
    } finally {
      await handle.close()
      await unlink(temporary).catch((error) => { if (!isMissing(error)) throw error })
    }
  }

  async function withVideo(relativePath, operation) {
    const source = await resolveEntry(relativePath, false)
    const key = path.sep === '\\' ? source.absolute.toLowerCase() : source.absolute
    if (moving.has(key)) throw createHttpError('This video is already being changed.', 409)
    moving.add(key)
    try {
      await operation(source)
    } finally {
      moving.delete(key)
    }
  }

  async function changeVideo(relativePath, parent, inputName) {
    await withVideo(relativePath, async (source) => {
      const name = inputName === undefined ? source.name : validateName(inputName, true)
      if (path.extname(name).toLowerCase() !== path.extname(source.name).toLowerCase()) {
        throw createHttpError('Keep the video file extension when renaming.', 400)
      }
      const destination = await resolveEntry(parent ?? source.parts.slice(0, -1).join('/'), true)
      const target = path.join(destination.absolute, name)
      if (target === source.absolute) return
      if (path.sep === '\\' && target.toLowerCase() === source.absolute.toLowerCase()) {
        const currentTarget = await realpath(target).catch((error) => {
          if (isMissing(error)) return null
          throw error
        })
        if (currentTarget === source.absolute) {
          await rename(source.absolute, target)
          return
        }
      }
      await link(source.absolute, target)
      try {
        await unlink(source.absolute)
      } catch (error) {
        await unlink(target)
        throw error
      }
    })
  }

  async function removeVideo(relativePath) {
    await withVideo(relativePath, async (source) => {
      const settings = path.join(source.root, '.video')
      const trash = path.join(settings, 'trash')
      const settingsInfo = await lstat(settings)
      if (!settingsInfo.isDirectory() || settingsInfo.isSymbolicLink()) throw invalidPath()
      await mkdir(trash, { recursive: true, mode: 0o700 })
      const trashInfo = await lstat(trash)
      if (!trashInfo.isDirectory() || trashInfo.isSymbolicLink()) throw invalidPath()
      const slot = path.join(trash, randomUUID())
      await mkdir(slot, { mode: 0o700 })
      try {
        await rename(source.absolute, path.join(slot, source.name))
      } catch (error) {
        await rmdir(slot)
        throw error
      }
    })
  }

  return { list, createFolder, upload, changeVideo, removeVideo }
}
