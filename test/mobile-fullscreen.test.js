import assert from 'node:assert/strict'
import test from 'node:test'

import { createMobileFullscreen, usesTouchFullscreen } from '../src/mobile-fullscreen.js'

function fixture({ width = 1920, height = 1080, canLock = true, canFullscreen = true } = {}) {
  const windowObject = new EventTarget()
  const documentObject = new EventTarget()
  const portrait = Object.assign(new EventTarget(), { matches: true })
  const video = Object.assign(new EventTarget(), { videoWidth: width, videoHeight: height, currentTime: 41 })
  const changes = []
  const calls = []
  let locked = false
  windowObject.matchMedia = (query) => {
    assert.equal(query, '(orientation: portrait)')
    return portrait
  }
  const orientation = {
    lock: async (direction) => { calls.push(direction) },
    unlock: () => { calls.push('unlock') },
  }
  if (canLock) windowObject.screen = { orientation }
  documentObject.fullscreenEnabled = canFullscreen
  documentObject.fullscreenElement = null
  documentObject.exitFullscreen = async () => {
    calls.push('exit')
    changeFullscreen(null)
  }
  const element = {
    requestFullscreen: async () => {
      calls.push('request')
      changeFullscreen(element)
    },
  }
  function changeFullscreen(target) {
    documentObject.fullscreenElement = target
    documentObject.dispatchEvent(new Event('fullscreenchange'))
  }
  const controller = createMobileFullscreen({
    windowObject, documentObject, element, video,
    isLocked: () => locked,
    onChange: (state) => changes.push(state),
  })
  return {
    controller, video, windowObject, documentObject, portrait, element, orientation, calls, changes, changeFullscreen,
    lockScreen: () => { locked = true },
  }
}

const inline = { mode: 'inline', rotated: false }
const native = { mode: 'native', rotated: false }
const web = { mode: 'web', rotated: false }
const rotated = { mode: 'web', rotated: true }

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

test('touch fullscreen checks the primary pointer independently of viewport size', () => {
  for (const matches of [true, false]) {
    assert.equal(usesTouchFullscreen({ matchMedia(query) {
      assert.equal(query, '(pointer: coarse)')
      return { matches }
    } }), matches)
  }
})

test('uses native fullscreen and unlocks the orientation on explicit exit', async () => {
  const { controller, calls, changes, video } = fixture()
  const entering = controller.toggle()
  assert.equal(calls[0], 'request') // Must use the activation synchronously.
  await entering
  assert.deepEqual(calls, ['request', 'landscape'])
  assert.deepEqual(changes, [native])
  await controller.toggle()
  assert.deepEqual(calls, ['request', 'landscape', 'unlock', 'exit'])
  assert.deepEqual(changes, [native, inline])
  assert.equal(video.currentTime, 41)
})

test('leaving fullscreen from the browser unlocks orientation and resets the button', async () => {
  const { controller, calls, changes, changeFullscreen } = fixture()
  await controller.toggle()
  changeFullscreen(null)
  assert.deepEqual(calls, ['request', 'landscape', 'unlock'])
  assert.deepEqual(changes, [native, inline])
})

test('rotates the web player only while the viewport is portrait and supports Escape', async () => {
  const { controller, calls, changes, portrait, windowObject } = fixture({ canLock: false })
  await controller.toggle()
  assert.deepEqual(calls, [])
  assert.deepEqual(changes, [rotated])
  portrait.matches = false
  portrait.dispatchEvent(new Event('change'))
  assert.deepEqual(changes, [rotated, web])
  const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
  assert.equal(windowObject.dispatchEvent(escape), false)
  assert.deepEqual(changes.at(-1), inline)
})

test('vertical and square videos do not enter native fullscreen or rotate', async () => {
  for (const width of [720, 1080]) {
    const { controller, calls, changes } = fixture({ width, height: 1080 })
    await controller.toggle()
    assert.deepEqual(changes, [web])
    assert.deepEqual(calls, [])
  }
})

test('metadata and resize events update the rotation while already in web fullscreen', async () => {
  const { controller, calls, changes, video } = fixture({ width: 0, height: 0 })
  await controller.toggle()
  assert.deepEqual(changes, [web])
  video.videoWidth = 1920
  video.videoHeight = 1080
  video.dispatchEvent(new Event('loadedmetadata'))
  video.videoWidth = 1080
  video.videoHeight = 1920
  video.dispatchEvent(new Event('resize'))
  assert.deepEqual(changes, [web, rotated, web])
  assert.deepEqual(calls, [])
})

test('uses the webpage directly when element fullscreen is not enabled', async () => {
  const { controller, calls, changes } = fixture({ canFullscreen: false })
  await controller.toggle()
  assert.deepEqual(changes, [rotated])
  assert.deepEqual(calls, [])
})

test('uses the webpage when the native request is rejected', async () => {
  const { controller, calls, changes, element } = fixture()
  element.requestFullscreen = async () => { throw new Error('denied') }
  await controller.toggle()
  assert.deepEqual(changes, [rotated])
  assert.deepEqual(calls, [])
})

test('automatically falls back after exiting native fullscreen if the orientation lock is denied', async () => {
  const { controller, calls, changes, orientation } = fixture()
  orientation.lock = async () => { throw new Error('cannot lock') }
  await controller.toggle()
  assert.deepEqual(changes, [native, inline, rotated])
  assert.deepEqual(calls, ['request', 'exit'])
})

test('never exits another element’s fullscreen when an unrelated request is rejected', async () => {
  const { controller, calls, changes, element, documentObject, changeFullscreen } = fixture()
  const otherElement = {}
  element.requestFullscreen = async () => {
    changeFullscreen(otherElement)
    throw new Error('native denied')
  }
  await controller.toggle()
  assert.equal(documentObject.fullscreenElement, otherElement)
  assert.deepEqual(calls, [])
  assert.deepEqual(changes, [rotated])
})

test('unmount during a native fullscreen request exits late fullscreen without applying orientation', async () => {
  const { controller, calls, changes, element, changeFullscreen } = fixture()
  const request = deferred()
  element.requestFullscreen = async () => {
    await request.promise
    changeFullscreen(element)
  }
  const entering = controller.toggle()
  controller.destroy()
  request.resolve()
  await entering
  assert.deepEqual(changes, [])
  assert.deepEqual(calls, ['exit'])
})

test('cancelling a pending lock unlocks a late success without entering the webpage', async () => {
  const { controller, calls, changes, orientation } = fixture()
  const lock = deferred()
  orientation.lock = () => lock.promise
  const entering = controller.toggle()
  await Promise.resolve()
  await controller.toggle()
  lock.resolve()
  await entering
  assert.deepEqual(changes, [native, inline])
  assert.deepEqual(calls, ['request', 'exit', 'unlock'])
})

test('a rejected lock does not open the webpage if the native exit event is still pending', async () => {
  const { controller, calls, changes, orientation, documentObject } = fixture()
  orientation.lock = async () => {
    documentObject.fullscreenElement = null
    throw new Error('fullscreen already ended')
  }
  await controller.toggle()
  assert.deepEqual(changes, [native, inline])
  assert.deepEqual(calls, ['request'])
})

test('ending fullscreen while a lock is pending does not enter the webpage when that lock rejects', async () => {
  const { controller, calls, changes, orientation, changeFullscreen } = fixture()
  const lock = deferred()
  orientation.lock = async () => {
    await lock.promise
    throw new Error('fullscreen ended')
  }
  const entering = controller.toggle()
  await Promise.resolve()
  changeFullscreen(null)
  lock.resolve()
  await entering
  assert.deepEqual(changes, [native, inline])
  assert.deepEqual(calls, ['request'])
})

test('a locked player ignores fullscreen input and destruction still restores inline mode', async () => {
  const { controller, calls, changes, lockScreen, portrait, video } = fixture({ canLock: false })
  await controller.toggle()
  lockScreen()
  await controller.toggle()
  assert.deepEqual(changes, [rotated])
  controller.destroy()
  portrait.matches = false
  portrait.dispatchEvent(new Event('change'))
  video.dispatchEvent(new Event('loadedmetadata'))
  await controller.toggle()
  assert.deepEqual(changes, [rotated, inline])
  assert.deepEqual(calls, [])
})
