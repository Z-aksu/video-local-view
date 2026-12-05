<script setup>
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import ThemeSwitcher from '../components/ThemeSwitcher.vue'
import { useI18n } from '../i18n.js'
import { applyTheme, readTheme, saveTheme } from '../theme.js'
import { adminRoute, requestAdmin, sendVideo } from './api.js'
import UploadQueue from './UploadQueue.vue'

const { locale, setLanguage, t } = useI18n()
const state = ref('loading')
const pageError = ref('')
const activeTheme = ref(readTheme())
const fileInput = ref(null)
const rootName = ref('')
const directory = ref('')
const entries = ref([])
const branches = ref(new Map())
const search = ref('')
const reading = ref(false)
const status = ref('')
const jobs = ref([])
const maxUploadBytes = ref(0)
const extensions = ref([])
const panel = ref(null)
const dialog = ref(null)
const previewOffset = ref(null)
const formName = ref('')
const formError = ref('')
const savingAction = ref(false)
const moveDirectory = ref('')
const moveFolders = ref([])
const readingMove = ref(false)

let listRequest
let requestedPath
let refreshAfterRead
let moveRequest
let inFlight
let previewDrag
let nextJobId = 0

const folderCount = computed(() => entries.value.filter((entry) => entry.type === 'directory').length)
const visibleEntries = computed(() => {
  const keyword = search.value.trim().toLocaleLowerCase(locale.value)
  return keyword ? entries.value.filter((entry) => entry.name.toLocaleLowerCase(locale.value).includes(keyword)) : entries.value
})
const accept = computed(() => ['video/*', ...extensions.value].join(','))
const number = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }))
const date = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' }))
const breadcrumbs = computed(() => crumbsFor(directory.value))
const moveBreadcrumbs = computed(() => crumbsFor(moveDirectory.value))
const previewSource = computed(() => panel.value?.kind === 'preview'
  ? `/api/video?path=${encodeURIComponent(panel.value.entry.path)}` : '')
const directories = computed(() => {
  const rows = [{ path: '', name: rootName.value, level: 0 }]
  function addChildren(parent, level) {
    for (const folder of branches.value.get(parent) ?? []) {
      rows.push({ ...folder, level })
      if (directory.value === folder.path || directory.value.startsWith(`${folder.path}/`)) addChildren(folder.path, level + 1)
    }
  }
  addChildren('', 1)
  return rows
})
const panelTitle = computed(() => {
  const current = panel.value
  if (!current) return ''
  const labels = { folder: 'New folder', rename: 'Rename video', move: 'Move video', delete: 'Delete video', retry: 'Rename and retry' }
  return current.entry && ['menu', 'preview'].includes(current.kind) ? current.entry.name : t(labels[current.kind])
})

watch(activeTheme, (theme) => {
  applyTheme(theme)
  saveTheme(theme)
})

function crumbsFor(folder) {
  const parts = folder ? folder.split('/') : []
  return [{ path: '', name: rootName.value || t('Video library') }, ...parts.map((name, index) => ({
    name, path: parts.slice(0, index + 1).join('/'),
  }))]
}

function formatSize(size) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${number.value.format(size)} ${units[index]}`
}

function message(error) {
  return error.status && error.message ? error.message : t('Unable to reach the server. Try again.')
}

function applyLanguage(language) {
  if (language) setLanguage(language)
  document.documentElement.lang = locale.value
  document.title = t('Video management')
}

async function initialize() {
  state.value = 'loading'
  pageError.value = ''
  try {
    const config = await requestAdmin('/config')
    applyLanguage(config.language)
    maxUploadBytes.value = config.maxUploadBytes
    extensions.value = config.extensions
    state.value = 'ready'
    await loadDirectory('')
  } catch (error) {
    try {
      const config = await fetch('/api/config').then((response) => response.json())
      applyLanguage(config.language)
    } catch {
      applyLanguage()
    }
    pageError.value = message(error)
    state.value = 'unavailable'
  }
}

async function loadDirectory(path, { background = false } = {}) {
  if (background && reading.value) {
    if (path === requestedPath) refreshAfterRead = path
    return
  }
  if (background && path !== directory.value) return
  listRequest?.abort()
  const request = new AbortController()
  listRequest = request
  requestedPath = path
  if (!background) {
    pageError.value = ''
    status.value = ''
    reading.value = true
  }
  try {
    const result = await requestAdmin(adminRoute('/files', { path }), { signal: request.signal })
    if (listRequest !== request) return
    if (directory.value !== path) search.value = ''
    rootName.value = result.rootName
    directory.value = result.path
    entries.value = result.items
    branches.value.set(result.path, result.items.filter((entry) => entry.type === 'directory'))
  } catch (error) {
    if (request.signal.aborted) return
    pageError.value = message(error)
  } finally {
    if (listRequest === request) {
      reading.value = false
      const refresh = refreshAfterRead
      refreshAfterRead = undefined
      if (refresh === directory.value && state.value === 'ready') void loadDirectory(refresh, { background: true })
    }
  }
}

function isSupportedName(name) {
  const extension = name.slice(name.lastIndexOf('.')).toLowerCase()
  return extensions.value.includes(extension)
}

function addUploads(event) {
  for (const file of event.target.files) {
    jobs.value.push({
      id: ++nextJobId, file: markRaw(file), name: file.name, path: directory.value,
      state: 'queued', progress: 0, error: '', conflict: false, invalidName: false,
    })
  }
  event.target.value = ''
  void processUploads()
}

async function processUploads() {
  if (inFlight || state.value !== 'ready') return
  while (state.value === 'ready') {
    const job = jobs.value.find((candidate) => candidate.state === 'queued')
    if (!job) break
    if (!isSupportedName(job.name) || !job.file.size || job.file.size > maxUploadBytes.value) {
      job.state = 'failed'
      job.invalidName = !isSupportedName(job.name)
      job.error = t(job.invalidName ? 'Unsupported video file type.' : !job.file.size
        ? 'The selected file is empty.' : 'The upload limit is {size} per video.', { size: formatSize(maxUploadBytes.value) })
      continue
    }
    job.state = 'uploading'
    const transfer = sendVideo(job, {
      progress: (ratio) => { job.progress = Math.min(100, Math.round(ratio * 100)) },
      transferred: () => { job.state = 'saving' },
    })
    inFlight = { job, abort: transfer.abort }
    try {
      await transfer.complete
      job.state = 'complete'
      job.file = null
      void loadDirectory(job.path, { background: true })
    } catch (error) {
      if (error.name === 'AbortError') job.state = 'cancelled'
      else {
        job.state = 'failed'
        job.conflict = error.status === 409
        job.invalidName = error.status === 400
        job.error = message(error)
      }
    } finally {
      inFlight = null
    }
  }
}

function cancelUpload(job) {
  if (job.state === 'queued') job.state = 'cancelled'
  else if (job.state === 'uploading' && inFlight?.job === job) inFlight.abort()
}

function retryUpload(job) {
  Object.assign(job, { state: 'queued', progress: 0, error: '', conflict: false, invalidName: false })
  void processUploads()
}

function dismissUpload(job) {
  jobs.value = jobs.value.filter(({ id }) => id !== job.id)
}

function clearFinished() {
  jobs.value = jobs.value.filter(({ state: jobState }) => jobState !== 'complete' && jobState !== 'cancelled')
}

async function openPanel(kind, entry = null) {
  previewOffset.value = null
  const context = { kind, entry, parent: directory.value }
  panel.value = context
  formName.value = kind === 'rename' || kind === 'retry' ? entry.name : ''
  formError.value = ''
  if (kind === 'move') {
    moveDirectory.value = directory.value
    moveFolders.value = []
    void readMoveFolder(directory.value)
  }
  await nextTick()
  if (!dialog.value.open) dialog.value.showModal()
  if (['folder', 'rename', 'retry'].includes(kind)) dialog.value.querySelector('input')?.focus()
  else dialog.value.querySelector('.dialog-close')?.focus()
}

function closePanel() {
  dialog.value?.close()
}

function resetPanel() {
  if (dialog.value?.open) return
  moveRequest?.abort()
  stopPreviewDrag()
  panel.value = null
}

function startPreviewDrag(event) {
  if (panel.value?.kind !== 'preview' || event.button !== 0 || event.pointerType !== 'mouse'
    || !window.matchMedia('(width > 740px)').matches) return

  stopPreviewDrag()
  const { left, top, width, height } = dialog.value.getBoundingClientRect()
  previewDrag = {
    pointerId: event.pointerId,
    originX: event.clientX - (left + width / 2 - window.innerWidth / 2),
    originY: event.clientY - (top + height / 2 - window.innerHeight / 2),
    listeners: new AbortController(),
  }
  const options = { signal: previewDrag.listeners.signal }
  window.addEventListener('pointermove', movePreview, options)
  window.addEventListener('pointerup', stopPreviewDrag, options)
  window.addEventListener('pointercancel', stopPreviewDrag, options)
  window.addEventListener('blur', stopPreviewDrag, options)
  event.preventDefault()
}

function movePreview(event) {
  if (previewDrag?.pointerId !== event.pointerId) return
  if (!(event.buttons & 1)) {
    stopPreviewDrag()
    return
  }
  previewOffset.value = {
    '--preview-drag-x': `${event.clientX - previewDrag.originX}px`,
    '--preview-drag-y': `${event.clientY - previewDrag.originY}px`,
  }
}

function stopPreviewDrag(event) {
  if (!previewDrag || (event?.pointerId !== undefined && event.pointerId !== previewDrag.pointerId)) return
  previewDrag.listeners.abort()
  previewDrag = null
}

async function readMoveFolder(path) {
  moveRequest?.abort()
  const request = new AbortController()
  moveRequest = request
  readingMove.value = true
  formError.value = ''
  try {
    const result = await requestAdmin(adminRoute('/files', { path }), { signal: request.signal })
    if (moveRequest !== request) return
    moveDirectory.value = path
    moveFolders.value = result.items.filter((entry) => entry.type === 'directory')
  } catch (error) {
    if (!request.signal.aborted) formError.value = message(error)
  } finally {
    if (moveRequest === request) readingMove.value = false
  }
}

async function submitPanel() {
  const { kind, entry, parent } = panel.value
  if (kind === 'retry') {
    entry.name = formName.value
    retryUpload(entry)
    closePanel()
    return
  }

  savingAction.value = true
  formError.value = ''
  try {
    if (kind === 'folder') await requestAdmin('/folders', { method: 'POST', body: { path: parent, name: formName.value } })
    else if (kind === 'delete') await requestAdmin(adminRoute('/files', { path: entry.path }), { method: 'DELETE' })
    else {
      await requestAdmin('/files', { method: 'PATCH', body: {
        path: entry.path, ...(kind === 'move' ? { destination: moveDirectory.value } : { name: formName.value }),
      } })
    }
    closePanel()
    await loadDirectory(directory.value, { background: true })
    const outcomes = { folder: 'Folder created.', rename: 'Video renamed.', move: 'Video moved.', delete: 'Video moved to the recycle folder.' }
    status.value = t(outcomes[kind])
  } catch (error) {
    formError.value = message(error)
  } finally {
    savingAction.value = false
  }
}

onMounted(initialize)
onBeforeUnmount(stopPreviewDrag)
</script>

<template>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="wordmark"><span class="brand-icon" aria-hidden="true"></span>{{ t('Video management') }}</div>
      <div class="topbar-actions">
        <a href="/" target="_blank" rel="noopener" class="player-link">{{ t('Open player') }} <span aria-hidden="true">↗</span></a>
        <ThemeSwitcher v-model="activeTheme" />
      </div>
    </div>
  </header>

  <main v-if="state !== 'ready'" class="access-page">
    <section class="access-card">
      <p v-if="state === 'loading'" role="status">{{ t('Connecting to the video library…') }}</p>
      <template v-else>
        <h1>{{ t('Management unavailable') }}</h1>
        <p role="alert">{{ pageError }}</p>
        <button type="button" class="secondary-button" @click="initialize">{{ t('Retry') }}</button>
      </template>
    </section>
  </main>

  <main v-else class="workspace">
    <aside class="directory-sidebar" :aria-label="t('Folders')">
      <h2>{{ t('Folders') }}</h2>
      <button v-for="folder in directories" :key="folder.path" type="button" class="tree-folder" :class="{ selected: folder.path === directory }"
        :aria-current="folder.path === directory ? 'location' : undefined" :style="{ '--depth': folder.level }" @click="loadDirectory(folder.path)">
        <span class="file-icon folder-icon" aria-hidden="true"></span><span>{{ folder.name }}</span>
      </button>
    </aside>

    <section class="library" :aria-busy="reading">
      <nav class="breadcrumbs" :aria-label="t('Current folder')">
        <template v-for="(crumb, index) in breadcrumbs" :key="crumb.path">
          <span v-if="index" aria-hidden="true">/</span>
          <span v-if="index === breadcrumbs.length - 1" aria-current="location">{{ crumb.name }}</span>
          <button v-else type="button" class="crumb" @click="loadDirectory(crumb.path)">{{ crumb.name }}</button>
        </template>
      </nav>

      <div class="library-heading">
        <div>
          <h1>{{ rootName ? breadcrumbs.at(-1).name : t('Video library') }}</h1>
          <p>{{ t('{folders} folders · {videos} videos', { folders: folderCount, videos: entries.length - folderCount }) }}</p>
        </div>
        <button type="button" class="primary-button desktop-upload" :disabled="reading || !rootName" @click="fileInput.click()"><span aria-hidden="true">↑</span>{{ t('Upload videos') }}</button>
      </div>

      <div class="toolbar">
        <label class="search-field">
          <span class="search-icon" aria-hidden="true"></span>
          <input v-model="search" type="search" :placeholder="t('Search this folder')" :aria-label="t('Search this folder')" />
        </label>
        <button type="button" class="secondary-button" :disabled="reading || !rootName" @click="openPanel('folder')"><span aria-hidden="true">＋</span>{{ t('New folder') }}</button>
        <button type="button" class="secondary-button refresh-button" :disabled="reading" :aria-label="t('Refresh folder')" :title="t('Refresh folder')" @click="loadDirectory(directory)"><span aria-hidden="true">↻</span></button>
      </div>

      <p v-if="pageError" class="notice error" role="alert">{{ pageError }}</p>
      <p v-if="status" class="notice success" role="status">{{ status }}</p>

      <div class="file-list">
        <div class="list-heading" aria-hidden="true">
          <span>{{ t('Name') }}</span><span>{{ t('Size') }}</span><span>{{ t('Modified') }}</span><span></span>
        </div>
        <ul v-if="visibleEntries.length" :aria-label="t('Files and folders')">
          <li v-for="entry in visibleEntries" :key="entry.path" class="file-row">
            <button type="button" class="file-name" :title="entry.name" @click="entry.type === 'directory' ? loadDirectory(entry.path) : openPanel('preview', entry)">
              <span class="file-icon" :class="entry.type === 'directory' ? 'folder-icon' : 'video-icon'" aria-hidden="true"></span>
              <span class="file-title">{{ entry.name }}<span v-if="entry.type === 'file'" class="mobile-size">{{ formatSize(entry.size) }}</span></span>
            </button>
            <span class="file-size">{{ entry.type === 'file' ? formatSize(entry.size) : '—' }}</span>
            <time v-if="entry.modifiedAt" class="file-date" :datetime="entry.modifiedAt">{{ date.format(new Date(entry.modifiedAt)) }}</time>
            <span v-else class="file-date">—</span>
            <button v-if="entry.type === 'file'" type="button" class="file-menu" :aria-label="t('Actions for {name}', { name: entry.name })" @click="openPanel('menu', entry)"><span aria-hidden="true">⋯</span></button>
            <span v-else class="folder-arrow" aria-hidden="true">›</span>
          </li>
        </ul>
        <div v-else-if="!pageError" class="empty-folder" role="status">
          <strong>{{ t(reading ? 'Reading folder…' : search.trim() ? 'No matching files or folders' : 'This folder is empty') }}</strong>
          <span v-if="!reading && !search.trim()">{{ t('Upload videos or create a folder here.') }}</span>
        </div>
      </div>
      <input ref="fileInput" type="file" :accept="accept" multiple hidden @change="addUploads" />
    </section>

    <div class="upload-dock">
      <UploadQueue :jobs="jobs" :root-name="rootName" @cancel="cancelUpload" @retry="retryUpload" @rename="openPanel('retry', $event)" @dismiss="dismissUpload" @clear="clearFinished" />
      <button type="button" class="primary-button mobile-upload" :disabled="reading || !rootName" @click="fileInput.click()"><span aria-hidden="true">↑</span>{{ t('Upload to this folder') }}</button>
    </div>
  </main>

  <dialog ref="dialog" class="admin-dialog" :class="{ 'preview-dialog': panel?.kind === 'preview' }" :style="previewOffset" aria-labelledby="dialog-title" @close="resetPanel" @cancel="savingAction && $event.preventDefault()">
    <template v-if="panel">
      <header class="dialog-heading" @pointerdown="startPreviewDrag">
        <h2 id="dialog-title">{{ panelTitle }}</h2>
        <button type="button" class="dialog-close" :disabled="savingAction" :aria-label="t('Close')" @pointerdown.stop @click="closePanel">×</button>
      </header>
      <div v-if="panel.kind === 'menu'" class="dialog-menu">
        <button type="button" @click="openPanel('preview', panel.entry)">{{ t('Preview video') }}</button>
        <button type="button" @click="openPanel('rename', panel.entry)">{{ t('Rename video') }}</button>
        <button type="button" @click="openPanel('move', panel.entry)">{{ t('Move video') }}</button>
        <button type="button" class="danger-text" @click="openPanel('delete', panel.entry)">{{ t('Delete video') }}</button>
      </div>
      <div v-else-if="panel.kind === 'preview'" class="video-preview">
        <video :src="previewSource" controls playsinline preload="metadata"
          @error="formError = t('Unable to play this file. Check that it is intact or try a browser-compatible MP4 or WebM video.')"></video>
        <p v-if="formError" class="notice error" role="alert">{{ formError }}</p>
      </div>
      <form v-else class="dialog-form" @submit.prevent="submitPanel">
        <template v-if="panel.kind === 'move'">
          <p>{{ t('Choose a destination for {name}.', { name: panel.entry.name }) }}</p>
          <nav class="breadcrumbs move-crumbs" :aria-label="t('Destination folder')">
            <template v-for="(crumb, index) in moveBreadcrumbs" :key="crumb.path">
              <span v-if="index" aria-hidden="true">/</span>
              <span v-if="index === moveBreadcrumbs.length - 1" aria-current="location">{{ crumb.name }}</span>
              <button v-else type="button" class="crumb" :disabled="savingAction" @click="readMoveFolder(crumb.path)">{{ crumb.name }}</button>
            </template>
          </nav>
          <div class="move-folders" :aria-busy="readingMove">
            <button v-for="folder in moveFolders" :key="folder.path" type="button" :disabled="readingMove || savingAction" @click="readMoveFolder(folder.path)"><span class="file-icon folder-icon" aria-hidden="true"></span>{{ folder.name }}</button>
            <span v-if="readingMove || !moveFolders.length">{{ t(readingMove ? 'Reading folder…' : 'No subfolders') }}</span>
          </div>
        </template>
        <p v-else-if="panel.kind === 'delete'">{{ t('Move {name} to the recycle folder?', { name: panel.entry.name }) }}</p>
        <template v-else>
          <label for="entry-name">{{ t(panel.kind === 'folder' ? 'Folder name' : 'File name') }}</label>
          <input id="entry-name" v-model="formName" type="text" maxlength="255" :disabled="savingAction" required />
        </template>
        <p v-if="formError" class="notice error" role="alert">{{ formError }}</p>
        <div class="dialog-actions">
          <button type="button" class="secondary-button" :disabled="savingAction" @click="closePanel">{{ t('Cancel') }}</button>
          <button type="submit" class="primary-button" :class="{ destructive: panel.kind === 'delete' }" :disabled="savingAction || panel.kind === 'move' && (readingMove || moveDirectory === directory)">
            {{ t(panel.kind === 'delete' ? 'Delete video' : panel.kind === 'move' ? 'Move here' : panel.kind === 'retry' ? 'Rename and retry' : 'Save') }}
          </button>
        </div>
      </form>
    </template>
  </dialog>
</template>
