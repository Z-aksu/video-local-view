export function usesTouchFullscreen(windowObject) {
  return windowObject.matchMedia('(pointer: coarse)').matches
}

export function createMobileFullscreen({ windowObject, documentObject, element, video, isLocked, onChange }) {
  const portrait = windowObject.matchMedia('(orientation: portrait)')
  let mode = 'inline'
  let rotated = false
  let attempt = null
  let lockedOrientation = null
  let nativeExit = null
  let disposed = false

  const isLandscapeVideo = () => video.videoWidth > video.videoHeight && video.videoHeight > 0
  const ownsNativeFullscreen = () => documentObject.fullscreenElement === element

  function setMode(nextMode = mode) {
    const nextRotated = nextMode === 'web' && isLandscapeVideo() && portrait.matches
    if (nextMode === mode && nextRotated === rotated) return
    mode = nextMode
    rotated = nextRotated
    onChange({ mode, rotated })
  }

  function unlock() {
    const orientation = lockedOrientation
    lockedOrientation = null
    try {
      orientation?.unlock()
    } catch {
      // The browser may have already released the lock when fullscreen ended.
    }
  }

  function handleFullscreenChange() {
    if (ownsNativeFullscreen()) {
      if (!disposed && attempt && !attempt.cancelled) setMode('native')
    } else if (mode === 'native') {
      if (attempt && !attempt.fallingBack) attempt.cancelled = true
      unlock()
      setMode('inline')
    }
  }

  // Share the exit across an explicit cancellation and a late request/lock result.
  async function exitNative() {
    if (nativeExit) return nativeExit
    if (!ownsNativeFullscreen()) return true
    nativeExit = (async () => {
      try {
        await documentObject.exitFullscreen()
        handleFullscreenChange()
      } catch {
        // Keep the exit button usable if the browser leaves the player in fullscreen.
      }
      return !ownsNativeFullscreen()
    })()
    try {
      return await nativeExit
    } finally {
      nativeExit = null
    }
  }

  async function exit() {
    if (attempt) attempt.cancelled = true
    unlock()
    if (mode === 'web') setMode('inline')
    await exitNative()
  }

  async function toggle() {
    if (disposed || isLocked()) return
    if (mode !== 'inline' || attempt) {
      await exit()
      return
    }
    if (nativeExit) return

    const orientation = windowObject.screen?.orientation
    if (!isLandscapeVideo() || !documentObject.fullscreenEnabled || documentObject.fullscreenElement
      || typeof element.requestFullscreen !== 'function' || typeof documentObject.exitFullscreen !== 'function'
      || typeof orientation?.lock !== 'function' || typeof orientation.unlock !== 'function') {
      setMode('web')
      return
    }

    const entry = attempt = { cancelled: false, fallingBack: false }
    try {
      // Start immediately inside the trusted click, before any await.
      await element.requestFullscreen()
      if (entry.cancelled || !ownsNativeFullscreen()) return
      setMode('native')
      await orientation.lock('landscape')
      lockedOrientation = orientation
    } catch {
      // A platform exit can reject an in-flight lock before fullscreenchange arrives.
      if (mode === 'native' && !ownsNativeFullscreen()) handleFullscreenChange()
      entry.fallingBack = true
      const exited = await exitNative()
      if (exited && !entry.cancelled) setMode('web')
    } finally {
      if (entry.cancelled) {
        unlock()
        await exitNative()
      }
      attempt = null
    }
  }

  function updateRotation() {
    if (mode === 'web') setMode()
  }

  function handleKeydown(event) {
    if (event.key === 'Escape' && mode === 'web' && !isLocked()) {
      event.preventDefault()
      void exit()
    }
  }

  portrait.addEventListener('change', updateRotation)
  video.addEventListener('loadedmetadata', updateRotation)
  video.addEventListener('resize', updateRotation)
  documentObject.addEventListener('fullscreenchange', handleFullscreenChange)
  windowObject.addEventListener('keydown', handleKeydown)

  return {
    toggle,
    exit,
    destroy() {
      disposed = true
      void exit()
      setMode('inline')
      portrait.removeEventListener('change', updateRotation)
      video.removeEventListener('loadedmetadata', updateRotation)
      video.removeEventListener('resize', updateRotation)
      documentObject.removeEventListener('fullscreenchange', handleFullscreenChange)
      windowObject.removeEventListener('keydown', handleKeydown)
    },
  }
}
