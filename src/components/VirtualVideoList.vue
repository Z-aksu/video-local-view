<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from '../i18n.js'
import { captureListAnchor, parentDirectory, restoreListAnchor, visibleRange } from '../video-library.js'

const props = defineProps({
  rows: { type: Array, required: true },
  scope: { type: String, required: true },
  active: Boolean,
  compact: Boolean,
  expanded: { type: Set, required: true },
  selectedPath: String,
})
const emit = defineEmits(['activate'])
const { t } = useI18n()
const scroller = ref(null)
const top = ref(0)
const height = ref(0)
const currentFocus = ref(null)
const hasRowFocus = ref(false)
const anchors = new Map()
const rowHeight = computed(() => props.compact ? 56 : 36)
const indexes = computed(() => new Map(props.rows.map(({ node }, index) => [node.path, index])))
const range = computed(() => visibleRange(props.rows.length, rowHeight.value, top.value, height.value))
const focusedIndex = computed(() => indexes.value.get(currentFocus.value))
const tabIndex = computed(() => {
  const current = focusedIndex.value
  if (current != null && current >= range.value[0] && current < range.value[1]) return current
  return Math.min(props.rows.length - 1, Math.floor(top.value / rowHeight.value))
})
const rendered = computed(() => {
  if (!props.active || !height.value) return []
  const [start, end] = range.value
  const items = []
  // Keep a focused row alive even if pointer scrolling moves it offscreen.
  const pinned = hasRowFocus.value ? focusedIndex.value : undefined
  if (pinned != null && pinned < start) items.push(pinned)
  for (let index = start; index < end; index++) items.push(index)
  if (pinned != null && pinned >= end) items.push(pinned)
  return items
})
let observer
let pendingRestore = true
let restoreFocus = null

function measure() {
  const el = scroller.value
  if (!el || !props.active || !el.clientHeight) {
    height.value = 0
    return
  }
  height.value = el.clientHeight
  if (pendingRestore) {
    const anchor = anchors.get(props.scope)
    el.scrollTop = restoreListAnchor(anchor, indexes.value, rowHeight.value, height.value)
    pendingRestore = false
  }
  top.value = el.scrollTop
}

function rememberScroll() {
  const el = scroller.value
  if (props.active && !pendingRestore && el?.clientHeight) top.value = el.scrollTop
}

watch([() => props.rows, () => props.scope, rowHeight, () => props.active],
  ([, scope, , active], [previousRows, previousScope, previousRowHeight, wasActive]) => {
    if (wasActive && height.value && !pendingRestore && previousRows.length) {
      anchors.set(previousScope, captureListAnchor(previousRows, previousRowHeight, top.value))
    }
    if (scope !== previousScope || !active) {
      hasRowFocus.value = false
      currentFocus.value = null
    } else if (hasRowFocus.value && currentFocus.value && !indexes.value.has(currentFocus.value)) {
      let ancestor = parentDirectory(currentFocus.value)
      while (ancestor && !indexes.value.has(ancestor)) ancestor = parentDirectory(ancestor)
      const previousIndex = previousRows.findIndex(({ node }) => node.path === currentFocus.value)
      const nearby = props.rows[Math.max(0, Math.min(previousIndex, props.rows.length - 1))]
      restoreFocus = ancestor || nearby?.node.path || null
    }
    pendingRestore = true
  })

watch([() => props.rows, () => props.scope, rowHeight, () => props.active], () => {
  measure()
  if (restoreFocus) {
    const path = restoreFocus
    restoreFocus = null
    void focusPath(path)
  }
}, { flush: 'post' })

function rowButton(index) {
  return scroller.value?.querySelector(`[data-row-index="${index}"] button`)
}

async function focusPath(path, { scroll = true } = {}) {
  const index = indexes.value.get(path)
  const el = scroller.value
  if (index == null || !el || !props.active) return false
  measure()
  if (!height.value) return false
  if (scroll) {
    const start = index * rowHeight.value
    const end = start + rowHeight.value
    if (start < el.scrollTop) el.scrollTop = start
    else if (end > el.scrollTop + height.value) el.scrollTop = end - height.value
    top.value = el.scrollTop
  } else if (index * rowHeight.value >= el.scrollTop + height.value
    || (index + 1) * rowHeight.value <= el.scrollTop) return false
  await nextTick()
  if (!props.active || indexes.value.get(path) !== index) return false
  const button = rowButton(index)
  button?.focus({ preventScroll: true })
  return document.activeElement === button
}

defineExpose({ focusPath })

function onKey(event, index) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const { node } = props.rows[index]
  const page = Math.max(1, Math.floor(height.value / rowHeight.value) - 1)
  let target
  switch (event.key) {
    case 'ArrowDown': target = index + 1; break
    case 'ArrowUp': target = index - 1; break
    case 'Home': target = 0; break
    case 'End': target = props.rows.length - 1; break
    case 'PageDown': target = index + page; break
    case 'PageUp': target = index - page; break
    case 'ArrowRight':
      if (props.compact || node.type !== 'directory') return
      if (!props.expanded.has(node.path)) emit('activate', node)
      else if (node.children.length) target = index + 1
      break
    case 'ArrowLeft':
      if (props.compact) return
      if (props.expanded.has(node.path)) emit('activate', node)
      else target = indexes.value.get(parentDirectory(node.path))
      break
    default: return
  }
  event.preventDefault()
  if (target != null) void focusPath(props.rows[Math.max(0, Math.min(props.rows.length - 1, target))].node.path)
}

onMounted(() => {
  observer = new ResizeObserver(measure)
  observer.observe(scroller.value)
  measure()
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="scroller" class="tree-scroll" @scroll.passive="rememberScroll"
    @focusout="hasRowFocus = scroller?.contains($event.relatedTarget) ?? false">
    <ul v-if="rows.length" class="virtual-library" :aria-label="t('Video files')"
      :style="{ height: `${rows.length * rowHeight}px` }">
      <li v-for="index in rendered" :key="rows[index].node.path" class="virtual-library-row"
        :data-row-index="index" :data-path="rows[index].node.path" :aria-setsize="rows.length" :aria-posinset="index + 1"
        :style="{ top: `${index * rowHeight}px`, height: `${rowHeight}px`, '--tree-depth': Math.min(rows[index].depth, 10) }">
        <button v-if="rows[index].node.type === 'directory'" type="button" class="folder-row"
          :title="rows[index].node.name" :tabindex="index === tabIndex ? 0 : -1"
          :aria-expanded="compact ? undefined : expanded.has(rows[index].node.path)"
          @click="emit('activate', rows[index].node)" @keydown="onKey($event, index)"
          @focus="currentFocus = rows[index].node.path; hasRowFocus = true">
          <svg class="folder-icon" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M2.5 5.2c0-.7.6-1.2 1.3-1.2h4l1.7 1.8h6.7c.7 0 1.3.6 1.3 1.3v7.6c0 .7-.6 1.3-1.3 1.3H3.8c-.7 0-1.3-.6-1.3-1.3V5.2Z" />
            <path class="folder-line" d="M2.8 8h14.4" />
          </svg>
          <span class="tree-name">{{ rows[index].node.name }}</span>
          <svg class="folder-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
        </button>
        <button v-else type="button" class="video-row" :title="rows[index].node.name" :tabindex="index === tabIndex ? 0 : -1"
          :aria-current="selectedPath === rows[index].node.path ? 'true' : undefined"
          @click="emit('activate', rows[index].node)" @keydown="onKey($event, index)"
          @focus="currentFocus = rows[index].node.path; hasRowFocus = true">
          <svg class="video-icon" viewBox="0 0 20 20" aria-hidden="true">
            <rect x="3" y="4" width="14" height="12" rx="2" /><path d="m8 7 5 3-5 3V7Z" />
          </svg>
          <span class="tree-name">{{ rows[index].node.name }}</span>
          <span class="video-extension" aria-hidden="true">{{ rows[index].node.name.split('.').pop().toUpperCase() }}</span>
        </button>
      </li>
    </ul>
    <slot v-else />
  </div>
</template>
