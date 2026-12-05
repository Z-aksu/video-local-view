export function parentDirectory(path) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

export function indexLibrary(nodes) {
  const byPath = new Map()
  const pending = [nodes]
  while (pending.length) {
    for (const node of pending.pop()) {
      byPath.set(node.path, node)
      if (node.type === 'directory') pending.push(node.children)
    }
  }
  return byPath
}

export function nearestDirectory(path, byPath) {
  while (path && byPath.get(path)?.type !== 'directory') path = parentDirectory(path)
  return path
}

export function flattenLibrary(nodes, expanded) {
  const rows = []
  function append(children, depth) {
    for (const node of children) {
      rows.push({ node, depth })
      if (node.type === 'directory' && expanded.has(node.path)) append(node.children, depth + 1)
    }
  }
  append(nodes, 0)
  return rows
}

export function visibleRange(count, rowHeight, top, height, buffer = 6) {
  if (height <= 0 || !count) return [0, 0]
  const clampedTop = Math.min(Math.max(0, top), Math.max(0, count * rowHeight - height))
  return [
    Math.max(0, Math.floor(clampedTop / rowHeight) - buffer),
    Math.min(count, Math.ceil((clampedTop + height) / rowHeight) + buffer),
  ]
}

export function captureListAnchor(rows, rowHeight, top) {
  const index = Math.min(rows.length - 1, Math.floor(Math.max(0, top) / rowHeight))
  if (index < 0) return null
  return { path: rows[index].node.path, index, offset: top - index * rowHeight }
}

export function restoreListAnchor(anchor, indexes, rowHeight, height) {
  if (!anchor || !indexes.size) return 0
  let path = anchor.path
  while (path && !indexes.has(path)) path = parentDirectory(path)
  const index = indexes.get(path) ?? Math.min(anchor.index, indexes.size - 1)
  const offset = path === anchor.path ? Math.max(0, Math.min(anchor.offset, rowHeight - 1)) : 0
  return Math.min(index * rowHeight + offset, Math.max(0, indexes.size * rowHeight - height))
}

export function libraryRoute(directory = '', videoPath = null) {
  return { directory, videoPath }
}

export function readLibraryRoute(search) {
  const params = new URLSearchParams(search)
  const videoPath = params.get('video') || null
  const directory = params.get('folder') ?? parentDirectory(videoPath ?? '')
  return libraryRoute(directory, videoPath)
}

export function libraryRouteUrl(href, route) {
  const url = new URL(href)
  if (route.videoPath) url.searchParams.set('video', route.videoPath)
  else url.searchParams.delete('video')

  if (route.directory !== parentDirectory(route.videoPath ?? '')) {
    url.searchParams.set('folder', route.directory)
  } else {
    url.searchParams.delete('folder')
  }
  return url
}

export function resolveLibraryRoute(route, byPath) {
  const directory = nearestDirectory(route.directory, byPath)
  const videoPath = byPath.get(route.videoPath)?.type === 'file' ? route.videoPath : null
  return directory === route.directory && videoPath === route.videoPath ? route : libraryRoute(directory, videoPath)
}

export function canReturnInHistory(entry, current, target) {
  const same = (a, b) => a?.directory === b.directory && a?.videoPath === b.videoPath
  return !!entry && same(entry.route, current) && same(entry.previous, target)
}
