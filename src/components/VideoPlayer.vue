<script setup>
import Artplayer from 'artplayer'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { trackPlaybackProgress } from '../playback-progress.js'
import { useI18n } from '../i18n.js'
import { createMobileFullscreen, usesTouchFullscreen } from '../mobile-fullscreen.js'

const { language, t } = useI18n()

const props = defineProps({
  video: { type: Object, required: true },
  locked: { type: Boolean, default: false },
  viewActive: { type: Boolean, default: true },
  initialTime: { type: Number, default: 0 },
})

const emit = defineEmits(['progress'])
const playerElement = ref(null)
const errorMessage = ref('')
const mediaRatio = ref(16 / 9)
const source = computed(() => `/api/video?path=${encodeURIComponent(props.video.path)}`)
const screenLocked = ref(props.locked)
const touchFullscreen = usesTouchFullscreen(window)

let player
let mobileFullscreen
let playbackProgress
let focusBeforeLock = null
let wasPlayingBeforeLock = false

function createScreenshotFilename(date = new Date()) {
  const timestamp = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
    '-',
    String(date.getHours()).padStart(2, '0'),
    String(date.getMinutes()).padStart(2, '0'),
    String(date.getSeconds()).padStart(2, '0'),
    '-',
    String(date.getMilliseconds()).padStart(3, '0'),
  ].join('')

  return `screenshot-${timestamp}.png`
}

async function captureFrame() {
  if (screenLocked.value) throw new Error(t('Unlock the screen before taking a screenshot.'))
  const video = player?.video
  if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
    throw new Error(t('The video frame is not ready yet. Play the video and try again.'))
  }

  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error(t('Unable to create the screenshot canvas.'))
  context.drawImage(video, 0, 0, canvas.width, canvas.height)

  const imageBlob = new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error(t('Unable to create the screenshot.')))
    }, 'image/png')
  })

  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      throw new Error(t('Image clipboard is not supported by this browser.'))
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': imageBlob })])
    return 'copied'
  } catch {
    const blob = await imageBlob
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = createScreenshotFilename()
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    return 'downloaded'
  }
}

function setScreenLocked(locked) {
  screenLocked.value = locked
}

function pauseForLibrary() {
  wasPlayingBeforeLock = false
  if (!player) return
  player.pause()
  playbackProgress?.flush()
  if (mobileFullscreen) void mobileFullscreen.exit()
  else if (player.fullscreenWeb) player.fullscreenWeb = false
  else if (player.fullscreen) player.fullscreen = false
}

function updateMediaRatio() {
  const video = player?.video
  if (video?.videoWidth && video.videoHeight) mediaRatio.value = video.videoWidth / video.videoHeight
}

defineExpose({ captureFrame, setScreenLocked, pauseForLibrary })
watch(() => props.locked, setScreenLocked, { flush: 'sync' })

function updateScreenLock() {
  if (!player) return

  player.template.$player.classList.toggle('is-locked', screenLocked.value)

  if (screenLocked.value) {
    focusBeforeLock = document.activeElement
    wasPlayingBeforeLock = !player.video.paused && !player.video.ended
    if (wasPlayingBeforeLock) player.pause()
  } else {
    const shouldResumePlayback = wasPlayingBeforeLock
    wasPlayingBeforeLock = false
    nextTick(() => {
      if (!screenLocked.value && focusBeforeLock?.isConnected) focusBeforeLock.focus({ preventScroll: true })
    })
    if (shouldResumePlayback && props.viewActive) {
      player.play().catch(() => {
        errorMessage.value = t('Playback could not resume automatically. Press play to continue.')
      })
    }
  }
}

watch(screenLocked, updateScreenLock, { flush: 'sync' })

// ArtPlayer uses UA detection for its drag handlers. With a desktop UA, its
// rotated progress handler expects a TouchEvent even though it receives a click.
function bindRotatedProgressForDesktopUA(art, element) {
  const progress = art.template.$progress
  let activePointer = null
  const rotated = () => element.classList.contains('mobile-rotated-fullscreen')

  function seek(event) {
    const { top, height } = progress.getBoundingClientRect()
    if (!height || !Number.isFinite(art.duration) || art.duration <= 0 || screenLocked.value) return
    const fraction = Math.min(1, Math.max(0, (event.clientY - top) / height))
    art.seek = fraction * art.duration
    art.emit('setBar', 'played', fraction)
  }

  art.proxy(progress, 'pointerdown', (event) => {
    if (!rotated() || !event.isPrimary || event.button !== 0 || screenLocked.value) return
    activePointer = event.pointerId
    progress.setPointerCapture(activePointer)
    seek(event)
  })
  art.proxy(progress, 'pointermove', (event) => {
    if (rotated() && event.pointerId === activePointer) seek(event)
  })
  art.proxy(progress, ['pointerup', 'pointercancel', 'lostpointercapture'], (event) => {
    if (event.pointerId === activePointer) activePointer = null
  })
  art.proxy(progress, ['mousedown', 'mousemove', 'click'], (event) => {
    if (rotated()) event.stopImmediatePropagation()
  }, { capture: true })
}

function mountMobileFullscreen(art, button) {
  const element = art.template.$player

  function updateButton(active) {
    const label = art.i18n.get(active ? 'Exit Fullscreen' : 'Fullscreen')
    button.setAttribute('aria-label', label)
    button.title = label
    button.replaceChildren(active ? art.icons.fullscreenOff : art.icons.fullscreenOn)
  }

  updateButton(false)
  if (!Artplayer.utils.isMobile) bindRotatedProgressForDesktopUA(art, element)
  mobileFullscreen = createMobileFullscreen({
    windowObject: window,
    documentObject: document,
    element,
    video: art.video,
    isLocked: () => screenLocked.value,
    onChange({ mode, rotated }) {
      const isWeb = mode === 'web'
      element.classList.toggle('mobile-web-fullscreen', isWeb)
      element.classList.toggle('mobile-rotated-fullscreen', rotated)
      document.documentElement.classList.toggle('mobile-web-fullscreen-active', isWeb)
      art.isRotate = rotated
      updateButton(mode !== 'inline')
      art.emit('resize')
    },
  })
  art.proxy(button, 'click', () => void mobileFullscreen.toggle())
  art.proxy(button, 'keydown', (event) => {
    if (event.code === 'Space') event.stopPropagation()
  })
}

function createPlayer() {
  const mobileControls = []
  if (touchFullscreen) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'mobile-fullscreen-button'
    mobileControls.push({
      name: 'mobile-fullscreen',
      position: 'right',
      index: 70,
      html: button,
      mounted() { mountMobileFullscreen(this, button) },
    })
  }

  // Keep controls visible briefly after pointer activity, then let ArtPlayer hide them.
  Artplayer.CONTROL_HIDE_TIME = 800
  // A touch-first tablet may present a desktop UA to ArtPlayer.
  Artplayer.DBCLICK_FULLSCREEN = !touchFullscreen

  player = new Artplayer({
    container: playerElement.value,
    url: source.value,
    autoplay: false,
    autoPlayback: false,
    volume: 0.8,
    theme: 'var(--player-accent)',
    lang: language.value === 'zh' ? 'zh-cn' : 'en',
    i18n: {
      en: {
        'Video Info': 'Video Info',
        Close: 'Close',
        'Video Load Failed': 'Video Load Failed',
        Volume: 'Volume',
        Play: 'Play',
        Pause: 'Pause',
        Rate: 'Playback Speed',
        Mute: 'Mute',
        'Play Speed': 'Playback Speed',
        'Aspect Ratio': 'Aspect Ratio',
        Default: 'Default',
        Normal: 'Normal',
        Fullscreen: 'Fullscreen',
        'Exit Fullscreen': 'Exit Fullscreen',
        'Web Fullscreen': 'Web Fullscreen',
        'Exit Web Fullscreen': 'Exit Web Fullscreen',
      },
    },
    playbackRate: true,
    setting: true,
    aspectRatio: true,
    fullscreen: !touchFullscreen,
    fullscreenWeb: !touchFullscreen,
    controls: mobileControls,
    hotkey: true,
    mutex: true,
    playsInline: true,
    moreVideoAttr: {
      preload: 'metadata',
      controls: false,
      playsinline: true,
    },
    cssVar: {
      '--art-theme': 'var(--player-accent)',
      '--art-background-color': 'var(--player-bg)',
      '--art-control-height': '44px',
      '--art-bottom-offset': '0px',
      '--art-progress-height': '8px',
      '--art-progress-color': 'var(--player-progress)',
    },
  })

  player.on('video:error', () => {
    errorMessage.value = t('Unable to play this file. Check that it is intact or try a browser-compatible MP4 or WebM video.')
  })
  // Media keys and delayed play promises must not restart audio while locked.
  player.on('video:play', () => {
    if (screenLocked.value || !props.viewActive) player.pause()
  })

  player.video.addEventListener('loadedmetadata', updateMediaRatio)
  player.video.addEventListener('resize', updateMediaRatio)
  updateMediaRatio()

  // Only our tab-scoped session state is persisted, not ArtPlayer settings.
  player.storage.get = () => undefined
  player.storage.set = () => undefined
  player.storage.del = () => undefined
  player.storage.clear = () => undefined
  player.volume = 0.8
  const videoPath = props.video.path
  playbackProgress = trackPlaybackProgress(player.video, {
    initialTime: props.initialTime,
    onProgress: (currentTime) => emit('progress', { path: videoPath, currentTime }),
  })
  if (screenLocked.value) updateScreenLock()
}

onMounted(createPlayer)

onBeforeUnmount(() => {
  mobileFullscreen?.destroy()
  playbackProgress?.destroy()
  player?.video.removeEventListener('loadedmetadata', updateMediaRatio)
  player?.video.removeEventListener('resize', updateMediaRatio)
  player?.destroy()
  player = null
})
</script>

<template>
  <section class="player-shell" :aria-label="t('Video player')">
    <div class="player-stage" :class="{ 'is-locked': screenLocked }" :style="{ '--media-ratio': mediaRatio }">
      <div ref="playerElement" class="art-player-mount"></div>
      <div v-if="errorMessage && !screenLocked" class="player-error" role="status">{{ errorMessage }}</div>
    </div>
    <div class="player-caption">
      <span class="caption-mark" aria-hidden="true"></span>
      {{ t(touchFullscreen ? 'Tap to show controls · Hide after 0.8s' : 'Hover to show controls · Hide after 0.8s') }}
    </div>
  </section>
</template>
