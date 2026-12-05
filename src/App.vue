<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'

import VideoPlayer from './components/VideoPlayer.vue'
import LibraryBrowser from './components/LibraryBrowser.vue'
import ThemeSwitcher from './components/ThemeSwitcher.vue'
import LockScreen from './components/LockScreen.vue'
import { createBlurLock } from './blur-lock.js'
import { normalizePlaybackTime } from './playback-progress.js'
import { canReturnInHistory, flattenLibrary, indexLibrary, libraryRoute, libraryRouteUrl, parentDirectory,
  readLibraryRoute, resolveLibraryRoute } from './video-library.js'
import { applyTheme, readTheme, saveTheme } from './theme.js'
import { useI18n } from './i18n.js'
import { isSupportedLanguage } from '../shared/localization.js'

const { language, t, setLanguage } = useI18n()

const activeTheme = ref(readTheme())
watch(activeTheme, (theme) => {
  applyTheme(theme)
  saveTheme(theme)
}, { flush: 'sync' })

const tree = shallowRef([])
const videoCount = ref(0)
const selectedVideo = ref(null)
const playerRef = ref(null)
const configReady = ref(false)
const configLoading = ref(false)
const configError = ref('')
const screenLocked = ref(false)
const passwordRequired = ref(false)
const unlockPending = ref(false)
const unlockError = ref('')
const screenBlocked = computed(() => !configReady.value || screenLocked.value)
const DEFAULT_DOCUMENT_TITLE = 'Video Local View'
let blurLock = null

watch([screenBlocked, language], ([blocked, currentLanguage]) => {
  document.title = blocked ? '—' : t(DEFAULT_DOCUMENT_TITLE)
  document.documentElement.lang = currentLanguage
  document.querySelector('meta[name="description"]')?.setAttribute('content', t('Browse and play videos from a local folder.'))
}, { immediate: true, flush: 'sync' })

watch(screenBlocked, (blocked) => {
  // Hide the page and stop audio synchronously, before Vue renders the dialog.
  document.documentElement.classList.toggle('screen-blocked', blocked)
  playerRef.value?.setScreenLocked(blocked)
  if (blocked) unlockError.value = ''
}, { flush: 'sync' })
const snapshotMessage = ref('')
const loading = ref(true)
const refreshing = ref(false)
const errorMessage = ref('')
const compactQuery = window.matchMedia('(max-width: 760px), (pointer: coarse)')
const compactLayout = ref(compactQuery.matches)
const currentRoute = shallowRef(libraryRoute())
const mobileDirectory = computed(() => currentRoute.value.directory)
const mobileList = ref(null)
const mobileHeading = ref(null)
const continueButton = ref(null)
const preparedVideoPath = ref(null)
const expanded = shallowRef(new Set())
const libraryIndex = computed(() => indexLibrary(tree.value))
const folder = computed(() => libraryIndex.value.get(mobileDirectory.value))
const desktopRows = computed(() => flattenLibrary(tree.value, expanded.value))
const mobileRows = computed(() => (folder.value?.children ?? tree.value).map(node => ({ node, depth: 0 })))
const showingLibrary = computed(() => compactLayout.value && !currentRoute.value.videoPath)
const playerVisible = computed(() => !showingLibrary.value)
const sidebarVisible = computed(() => !compactLayout.value && !sidebarCollapsed.value)
const mobileTitle = computed(() => showingLibrary.value
  ? folder.value?.name ?? t('Video library') : selectedVideo.value?.name ?? t('Video player'))
const mobileSubtitle = computed(() => mobileDirectory.value ? t('Video library') : t('LOCAL SESSION'))
const HISTORY_KEY = 'video-local-view.library'
let navigationRevision = 0
let backPending = false
const sourceFocus = new Map()
const continueOrigin = Symbol('continue')

watch([playerVisible, selectedVideo], ([visible, video]) => {
  if (visible && video) preparedVideoPath.value = video.path
})
const SIDEBAR_COLLAPSED_STORAGE_KEY = 'video-local-view.sidebar-collapsed'
const SELECTED_VIDEO_STORAGE_KEY = 'video-local-view.selected-video'
let videoSessionId = null
let playbackTime = 0
let snapshotMessageTimer

async function captureSnapshot() {
  if (screenBlocked.value) return
  snapshotMessage.value = ''
  try {
    const result = await playerRef.value?.captureFrame()
    snapshotMessage.value = result === 'copied' ? t('Screenshot copied') : t('Screenshot downloaded; clipboard unavailable')
  } catch (error) {
    snapshotMessage.value = error.message || t('Screenshot failed')
  }
  window.clearTimeout(snapshotMessageTimer)
  snapshotMessageTimer = window.setTimeout(() => { snapshotMessage.value = '' }, 2600)
}

function readSidebarCollapsed() {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

const sidebarCollapsed = ref(readSidebarCollapsed())

function toggleSidebar() {
  sidebarCollapsed.value = !sidebarCollapsed.value
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(sidebarCollapsed.value))
  } catch {
    // The sidebar still works for this session when browser storage is unavailable.
  }
}

function historyEntry() {
  return window.history.state?.[HISTORY_KEY]
}

function writeHistory(route, previous, method) {
  const url = libraryRouteUrl(window.location.href, route)
  window.history[method]({ ...window.history.state, [HISTORY_KEY]: { route, previous } }, '', url)
}

function replaceRoute(route) {
  writeHistory(route, historyEntry()?.previous ?? null, 'replaceState')
}

function pushRoute(route) {
  writeHistory(route, currentRoute.value, 'pushState')
  applyLibraryRoute(route, true)
}

function readCurrentRoute() {
  const requested = readLibraryRoute(window.location.search)
  const route = resolveLibraryRoute(requested, libraryIndex.value)
  if (route !== requested) replaceRoute(route)
  return route
}

function focusMobileView(path) {
  const revision = ++navigationRevision
  nextTick(async () => {
    if (revision !== navigationRevision || !compactLayout.value || screenBlocked.value) return
    if (showingLibrary.value) {
      if (path === continueOrigin && continueButton.value) {
        continueButton.value.focus({ preventScroll: true })
        return
      }
      if (path && await mobileList.value?.focusPath(path, { scroll: false })) return
    }
    if (revision === navigationRevision) mobileHeading.value?.focus({ preventScroll: true })
  })
}

function setSelectedVideo(video, initialTime = 0) {
  if (selectedVideo.value?.path !== video.path) {
    playbackTime = normalizePlaybackTime(initialTime)
    selectedVideo.value = { name: video.name, path: video.path, initialTime: playbackTime }
  }
}

function applyLibraryRoute(route, restoreFocus = false) {
  const previous = currentRoute.value
  if (compactLayout.value && previous.videoPath && previous.videoPath !== route.videoPath) {
    playerRef.value?.pauseForLibrary()
  }
  currentRoute.value = route
  if (route.videoPath) setSelectedVideo(libraryIndex.value.get(route.videoPath))
  if (restoreFocus) {
    const focusPath = previous.videoPath
      ? sourceFocus.get(previous.directory)?.get(previous.videoPath) ?? previous.videoPath : previous.directory
    focusMobileView(focusPath)
  }
}

function onHistoryChange() {
  backPending = false
  if (videoSessionId !== null) applyLibraryRoute(readCurrentRoute(), true)
}

function goBackInLibrary() {
  if (backPending || screenBlocked.value) return
  const current = currentRoute.value
  const target = libraryRoute(current.videoPath ? current.directory : parentDirectory(current.directory))
  if (canReturnInHistory(historyEntry(), current, target)) {
    backPending = true
    window.history.back()
  } else {
    replaceRoute(target)
    applyLibraryRoute(target, true)
  }
}

function openMobileVideo(video, origin = video.path) {
  if (backPending || screenBlocked.value || !video) return
  if (origin === continueOrigin) {
    const directory = mobileDirectory.value
    if (!sourceFocus.has(directory)) sourceFocus.set(directory, new Map())
    sourceFocus.get(directory).set(video.path, origin)
  } else {
    sourceFocus.get(mobileDirectory.value)?.delete(video.path)
  }
  pushRoute(libraryRoute(mobileDirectory.value, video.path))
}

function activateDesktopRow(node) {
  if (screenBlocked.value) return
  if (node.type === 'file') {
    const route = libraryRoute(parentDirectory(node.path), node.path)
    replaceRoute(route)
    applyLibraryRoute(route)
    return
  }
  const next = new Set(expanded.value)
  if (next.has(node.path)) next.delete(node.path)
  else next.add(node.path)
  expanded.value = next
}

function activateMobileRow(node) {
  if (backPending || screenBlocked.value) return
  if (node.type === 'file') openMobileVideo(node)
  else pushRoute(libraryRoute(node.path))
}

function updateLayout(event) {
  compactLayout.value = event.matches
  if (event.matches && selectedVideo.value && !currentRoute.value.videoPath) {
    const route = libraryRoute(mobileDirectory.value, selectedVideo.value.path)
    replaceRoute(route)
    applyLibraryRoute(route)
  }
}

function readSavedVideoSelection() {
  try {
    const value = window.sessionStorage.getItem(SELECTED_VIDEO_STORAGE_KEY)
    if (!value) return null
    const selection = JSON.parse(value)
    return typeof selection.path === 'string' && typeof selection.sessionId === 'string'
      ? selection
      : null
  } catch {
    return null
  }
}

function clearSavedVideoSelection() {
  try {
    window.sessionStorage.removeItem(SELECTED_VIDEO_STORAGE_KEY)
  } catch {
    // Video selection still works in memory when browser storage is unavailable.
  }
}

function saveVideoSessionState() {
  if (!selectedVideo.value || typeof videoSessionId !== 'string') {
    clearSavedVideoSelection()
    return
  }

  try {
    window.sessionStorage.setItem(SELECTED_VIDEO_STORAGE_KEY, JSON.stringify({
      path: selectedVideo.value.path,
      sessionId: videoSessionId,
      currentTime: playbackTime,
    }))
  } catch {
    // Video selection still works in memory when storage is unavailable.
  }
}

watch(selectedVideo, saveVideoSessionState)

function savePlaybackProgress({ path, currentTime }) {
  // A previous player's teardown must not overwrite the newly selected video.
  if (selectedVideo.value?.path !== path) return
  playbackTime = normalizePlaybackTime(currentTime)
  saveVideoSessionState()
}

async function loadTree({ isRefresh = false } = {}) {
  if (isRefresh) refreshing.value = true
  else loading.value = true
  errorMessage.value = ''

  try {
    const response = await fetch('/api/tree', { cache: 'no-store' })
    if (!response.ok) throw new Error(t('Unable to read the video library ({status})', { status: response.status }))
    const result = await response.json()
    tree.value = result.tree
    const byPath = libraryIndex.value
    expanded.value = new Set([...expanded.value].filter(path => byPath.has(path)))
    videoCount.value = result.count

    const serverRestarted = videoSessionId !== null && videoSessionId !== result.sessionId
    if (serverRestarted || (selectedVideo.value && byPath.get(selectedVideo.value.path)?.type !== 'file')) {
      playbackTime = 0
      selectedVideo.value = null
      preparedVideoPath.value = null
      clearSavedVideoSelection()
    }
    videoSessionId = result.sessionId
    // Unmount the previous session's player before reopening the same URL.
    if (serverRestarted) await nextTick()

    const route = readCurrentRoute()
    if (!selectedVideo.value) {
      const savedSelection = readSavedVideoSelection()
      const selection = savedSelection?.sessionId === videoSessionId ? savedSelection : null
      const video = byPath.get(route.videoPath ?? selection?.path)
      if (video?.type === 'file') {
        setSelectedVideo(video, selection?.path === video.path ? selection.currentTime : 0)
      } else {
        clearSavedVideoSelection()
      }
    }
    applyLibraryRoute(route)
  } catch (error) {
    errorMessage.value = error instanceof TypeError ? t('Unable to connect to the local video server.')
      : error.message || t('Unable to connect to the local video server.')
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

async function loadLockConfig() {
  if (configLoading.value) return
  configLoading.value = true
  configError.value = ''
  try {
    const response = await fetch('/api/config', { cache: 'no-store' })
    if (!response.ok) throw new Error(t('Unable to load local configuration. Try again.'))
    const config = await response.json()
    if (typeof config.blurLockScreen !== 'boolean' || typeof config.hasLockPassword !== 'boolean'
      || typeof config.workspaceId !== 'string' || !config.workspaceId || !isSupportedLanguage(config.language)) {
      throw new Error(t('Invalid local configuration. Restart the server and try again.'))
    }
    if (!blurLock) return
    setLanguage(config.language)
    passwordRequired.value = config.hasLockPassword
    blurLock.configure({ enabled: config.blurLockScreen, workspaceId: config.workspaceId })
    configReady.value = true
    await loadTree()
  } catch (error) {
    configError.value = error instanceof TypeError ? t('Unable to load local configuration. Try again.')
      : error.message || t('Unable to load local configuration. Try again.')
  } finally {
    configLoading.value = false
  }
}

async function unlockScreen(password) {
  if (unlockPending.value || !configReady.value || !blurLock) return
  const controller = blurLock
  unlockPending.value = true
  unlockError.value = ''
  try {
    const unlocked = await controller.unlock(async () => {
      const response = await fetch('/api/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
        cache: 'no-store',
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || t('Unable to continue. Try again.'))
      return result.unlocked === true
    })
    if (!unlocked) unlockError.value = t('Click the time to try again.')
  } catch (error) {
    unlockError.value = error instanceof TypeError ? t('Unable to connect. Try again.')
      : error.message || t('Unable to connect. Try again.')
  } finally {
    unlockPending.value = false
  }
}

onMounted(() => {
  document.documentElement.classList.add('screen-blocked')
  blurLock = createBlurLock({
    windowObject: window,
    documentObject: document,
    onChange: (locked) => { screenLocked.value = locked },
  })
  compactQuery.addEventListener('change', updateLayout)
  window.addEventListener('popstate', onHistoryChange)
  window.history.scrollRestoration = 'manual'
  loadLockConfig()
})

onBeforeUnmount(() => {
  blurLock?.dispose()
  blurLock = null
  document.documentElement.classList.remove('screen-blocked')
  document.title = t(DEFAULT_DOCUMENT_TITLE)
  window.clearTimeout(snapshotMessageTimer)
  compactQuery.removeEventListener('change', updateLayout)
  window.removeEventListener('popstate', onHistoryChange)
})
</script>

<template>
  <div class="app-frame" :inert="screenBlocked || undefined" :aria-hidden="screenBlocked || undefined"
    :class="{ 'sidebar-collapsed': sidebarCollapsed, 'compact-layout': compactLayout }">
    <aside v-show="!compactLayout" class="sidebar" :aria-label="t('Video library sidebar')">
      <div class="brand-row">
        <div class="brand-symbol" aria-hidden="true">
          <svg viewBox="0 0 30 30"><rect x="3" y="5" width="24" height="20" rx="5" /><path d="m12 10 8 5-8 5Z" /></svg>
        </div>
        <div v-show="!sidebarCollapsed" class="brand-copy">
          <strong class="brand-name">FRAME / LOCAL</strong>
          <span class="brand-subtitle">{{ t('VIDEO LIBRARY') }}</span>
        </div>
        <button class="sidebar-toggle" type="button" :aria-expanded="!sidebarCollapsed" aria-controls="video-library-menu"
          :aria-label="t(sidebarCollapsed ? 'Expand video library' : 'Collapse video library')"
          :title="t(sidebarCollapsed ? 'Expand video library' : 'Collapse video library')" @click="toggleSidebar">
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <rect x="3" y="3.5" width="14" height="13" rx="3" />
            <path v-if="sidebarCollapsed" d="M7.5 4v12m3-8 2 2-2 2" />
            <path v-else d="M7.5 4v12m5-8-2 2 2 2" />
          </svg>
        </button>
      </div>
      <LibraryBrowser v-show="sidebarVisible" id="video-library-menu" :active="sidebarVisible" :rows="desktopRows"
        scope="desktop" :expanded="expanded" :selected-path="selectedVideo?.path" :count="videoCount"
        :loading="loading" :refreshing="refreshing" :error="errorMessage"
        @activate="activateDesktopRow" @refresh="loadTree({ isRefresh: true })" />
    </aside>

    <main class="main-panel">
      <header class="topbar" :class="{ 'playback-topbar': compactLayout && !showingLibrary }">
        <div v-if="compactLayout" class="mobile-heading-group">
          <button v-if="!showingLibrary || mobileDirectory" class="mobile-back" type="button"
            :aria-label="t(showingLibrary ? 'Back to parent folder' : 'Back to video library')"
            :title="t(showingLibrary ? 'Back to parent folder' : 'Back to video library')" @click="goBackInLibrary">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m0 0 6 6m-6-6 6-6" /></svg>
          </button>
          <div class="mobile-heading-copy">
            <span v-if="showingLibrary" class="mobile-kicker">{{ mobileSubtitle }}</span>
            <h1 ref="mobileHeading" class="mobile-heading" :class="{ 'mobile-filename': !showingLibrary }" tabindex="-1" :title="mobileTitle">{{ mobileTitle }}</h1>
          </div>
        </div>
        <div class="breadcrumb">
          <span>{{ t('LIBRARY') }}</span>
          <span class="breadcrumb-divider">/</span>
          <span class="breadcrumb-current">{{ t(selectedVideo ? 'NOW PLAYING' : 'READY') }}</span>
        </div>
        <div class="topbar-actions">
          <button
            v-if="selectedVideo && playerVisible"
            class="snapshot-toggle"
            type="button"
            :aria-label="t('Capture the current frame and copy it to the clipboard')"
            :title="t('Screenshot and copy to clipboard')"
            @click="captureSnapshot"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M3 6.5h3l1.2-2h5.6l1.2 2h3v9H3z" />
              <circle cx="10" cy="11" r="3" />
            </svg>
          </button>
          <span v-if="snapshotMessage && playerVisible" class="snapshot-message" role="status">{{ snapshotMessage }}</span>
          <div class="topbar-note"><span></span> {{ t('LOCAL SESSION') }}</div>
          <ThemeSwitcher v-model="activeTheme" />
        </div>
      </header>

      <LibraryBrowser v-show="showingLibrary" ref="mobileList" compact :active="showingLibrary" :rows="mobileRows"
        :scope="`mobile:${mobileDirectory}`" :expanded="expanded" :selected-path="selectedVideo?.path"
        :count="mobileRows.length" :loading="loading" :refreshing="refreshing" :error="errorMessage"
        @activate="activateMobileRow" @refresh="loadTree({ isRefresh: true })">
        <button v-if="selectedVideo" ref="continueButton" class="continue-video" type="button"
          @click="openMobileVideo(selectedVideo, continueOrigin)">
          <span class="continue-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="m9 6 9 6-9 6Z" /></svg>
          </span>
          <span class="continue-copy"><strong>{{ t('Continue watching') }}</strong><span>{{ selectedVideo.name }}</span></span>
          <svg class="continue-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
        </button>
      </LibraryBrowser>

      <section v-if="selectedVideo && preparedVideoPath === selectedVideo.path" v-show="playerVisible" class="watch-view">
        <VideoPlayer
          ref="playerRef"
          :key="selectedVideo.path"
          :video="selectedVideo"
          :initial-time="selectedVideo.initialTime"
          :locked="screenBlocked" :view-active="playerVisible"
          @progress="savePlaybackProgress"
        />
      </section>

      <section v-if="!compactLayout && !selectedVideo" class="welcome-view">
        <div class="welcome-orbit orbit-one"></div>
        <div class="welcome-orbit orbit-two"></div>
        <div class="welcome-content">
          <div class="welcome-icon" aria-hidden="true">
            <svg viewBox="0 0 64 64">
              <rect x="8" y="12" width="48" height="40" rx="8" />
              <path d="m27 23 16 9-16 9V23Z" />
            </svg>
          </div>
          <span class="eyebrow">{{ t('YOUR PERSONAL VIEWING ROOM') }}</span>
          <h2>{{ t('Ready when you are.') }}</h2>
          <p>{{ t('Select a video from the library.') }}<br />{{ t('It will appear here when you are ready to play.') }}</p>
          <div class="welcome-meta">
            <span><b>01</b> {{ t('Select a video') }}</span>
            <span class="meta-line"></span>
            <span><b>02</b> {{ t('Press play') }}</span>
          </div>
        </div>
        <div class="welcome-index">{{ t('LOCAL / 001') }}</div>
      </section>
    </main>
  </div>
  <LockScreen
    v-if="screenBlocked"
    :ready="configReady"
    :loading="configLoading"
    :config-error="configError"
    :error="unlockError"
    :busy="unlockPending"
    :password-required="passwordRequired"
    @unlock="unlockScreen"
    @retry="loadLockConfig"
  />
</template>
