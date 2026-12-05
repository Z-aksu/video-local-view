import assert from 'node:assert/strict'
import test from 'node:test'
import { canReturnInHistory, captureListAnchor, flattenLibrary, indexLibrary, libraryRoute, libraryRouteUrl,
  nearestDirectory, readLibraryRoute, resolveLibraryRoute, restoreListAnchor, visibleRange } from '../src/video-library.js'

const file = path => ({ type: 'file', path })
const folder = (path, children) => ({ type: 'directory', path, children })
const root = [folder('a', [folder('a/b', [file('a/b/1.mp4')]), file('a/2.mp4')]), file('3.mp4')]
const indexesOf = rows => new Map(rows.map(({ node }, index) => [node.path, index]))

test('desktop only flattens expanded branches and retains server order and depth', () => {
  assert.deepEqual(flattenLibrary(root, new Set()).map(({ node }) => node.path), ['a', '3.mp4'])
  assert.deepEqual(flattenLibrary(root, new Set(['a/b'])).map(({ node }) => node.path), ['a', '3.mp4'])
  assert.deepEqual(flattenLibrary(root, new Set(['a', 'a/b'])).map(({ node, depth }) => [node.path, depth]), [
    ['a', 0], ['a/b', 1], ['a/b/1.mp4', 2], ['a/2.mp4', 1], ['3.mp4', 0],
  ])
})

test('library lookup resolves videos without expanding folders and falls back to a surviving ancestor', () => {
  const index = indexLibrary(root)
  assert.equal(index.get('a/b/1.mp4').type, 'file')
  assert.equal(nearestDirectory('a/b/no-such-folder/child', index), 'a/b')
  assert.equal(nearestDirectory('missing/path', index), '')
})

test('virtual window stays bounded for large folders and clips at each end', () => {
  assert.deepEqual(visibleRange(10000, 36, 0, 0), [0, 0])
  assert.deepEqual(visibleRange(10000, 36, 0, 360), [0, 16])
  assert.deepEqual(visibleRange(10000, 36, 180010, 360), [4994, 5017])
  assert.deepEqual(visibleRange(10000, 36, 999999, 360), [9984, 10000])
  assert.deepEqual(visibleRange(2, 36, 999999, 360), [0, 2])
})

test('scroll anchors preserve paths and pixel offsets, and fall back to ancestors or nearby rows', () => {
  const rows = flattenLibrary(root, new Set(['a', 'a/b']))
  const anchor = captureListAnchor(rows, 36, 82)
  assert.deepEqual(anchor, { path: 'a/b/1.mp4', index: 2, offset: 10 })
  assert.equal(restoreListAnchor(anchor, indexesOf(rows), 56, 56), 122)
  assert.equal(restoreListAnchor(anchor, indexesOf(flattenLibrary(root, new Set(['a']))), 36, 36), 36)
  assert.equal(restoreListAnchor(anchor, indexesOf(rows.filter(row => !row.node.path.startsWith('a'))), 36, 36), 0)
  assert.equal(restoreListAnchor(anchor, indexesOf(rows), 36, 144), 36)
})

test('in-page back is only used for a matching previous library entry', () => {
  const directory = libraryRoute('a/b')
  const player = libraryRoute('a/b', 'a/b/1.mp4')
  const ancestors = libraryRoute('a')
  assert.equal(canReturnInHistory({ route: player, previous: directory }, player, directory), true)
  assert.equal(canReturnInHistory({ route: player, previous: ancestors }, player, directory), false)
  assert.equal(canReturnInHistory({ route: directory, previous: ancestors }, player, directory), false)
  assert.equal(canReturnInHistory(null, player, directory), false)
})

test('video and folder URLs round-trip relative paths and preserve other URL parts', () => {
  const href = 'http://localhost/?other=keep#section'
  const videoPath = '课程/第 1 课 + 100% #&.mp4'
  const player = libraryRoute('课程', videoPath)
  const videoUrl = libraryRouteUrl(href, player)
  assert.equal(videoUrl.searchParams.get('video'), videoPath)
  assert.equal(videoUrl.searchParams.has('folder'), false)
  assert.equal(videoUrl.searchParams.get('other'), 'keep')
  assert.equal(videoUrl.hash, '#section')
  assert.deepEqual(readLibraryRoute(videoUrl.search), player)

  const fromRoot = libraryRoute('', videoPath)
  const continueUrl = libraryRouteUrl(href, fromRoot)
  assert.equal(continueUrl.searchParams.get('folder'), '')
  assert.deepEqual(readLibraryRoute(continueUrl.search), fromRoot)

  const directory = libraryRoute('课程')
  const folderUrl = libraryRouteUrl(continueUrl.href, directory)
  assert.equal(folderUrl.searchParams.has('video'), false)
  assert.deepEqual(readLibraryRoute(folderUrl.search), directory)
  assert.equal(libraryRouteUrl(folderUrl.href, libraryRoute()).href, href)
})

test('video URLs resolve only library files and fall back to the nearest existing folder', () => {
  const index = indexLibrary(root)
  const player = readLibraryRoute('?video=a%2Fb%2F1.mp4')
  assert.equal(resolveLibraryRoute(player, index), player)
  assert.deepEqual(resolveLibraryRoute(readLibraryRoute('?video=a%2Fremoved%2F1.mp4'), index), libraryRoute('a'))
  assert.deepEqual(resolveLibraryRoute(readLibraryRoute('?video=a%2Fb'), index), libraryRoute('a'))
})
