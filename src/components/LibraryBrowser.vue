<script setup>
import { ref } from 'vue'
import VirtualVideoList from './VirtualVideoList.vue'
import { useI18n } from '../i18n.js'

defineProps({
  rows: { type: Array, required: true },
  scope: { type: String, required: true },
  active: Boolean,
  expanded: { type: Set, required: true },
  compact: Boolean,
  selectedPath: String,
  count: Number,
  loading: Boolean,
  refreshing: Boolean,
  error: String,
})
defineEmits(['activate', 'refresh'])
const { t } = useI18n()
const list = ref(null)
defineExpose({ focusPath: (path, options) => list.value?.focusPath(path, options) })
</script>

<template>
  <section class="sidebar-menu" :aria-label="t('Video menu')" :aria-busy="loading || refreshing">
    <slot />
    <div class="list-heading">
      <span v-if="compact" class="library-section-label">{{ t('Files and folders') }}</span>
      <span v-if="!loading" class="count-badge" :aria-label="t(compact
        ? (count === 1 ? '{count} item' : '{count} items') : (count === 1 ? '{count} video' : '{count} videos'), { count })">
        {{ count }}
      </span>
      <button class="refresh-button" type="button" :disabled="loading || refreshing"
        :title="t('Rescan videos')" :aria-label="t('Rescan videos')" @click="$emit('refresh')">
        <svg viewBox="0 0 20 20" aria-hidden="true" :class="{ 'is-spinning': refreshing }">
          <path d="M15.5 8a6 6 0 0 0-10-2.5L3 8m0 0V4m0 4h4m-2.5 4a6 6 0 0 0 10 2.5L17 12m0 0v4m0-4h-4" />
        </svg>
      </button>
    </div>
    <div v-if="error" class="sidebar-state state-error" role="alert">{{ error }}</div>
    <VirtualVideoList ref="list" :rows="rows" :scope="scope" :active="active" :compact="compact"
      :expanded="expanded" :selected-path="selectedPath" @activate="$emit('activate', $event)">
      <div v-if="loading" class="sidebar-state" role="status">
        <span class="state-spinner"></span>{{ t('Loading video library…') }}
      </div>
      <div v-else-if="!error" class="sidebar-state empty-tree">
        <span class="empty-folder" aria-hidden="true">—</span>
        <strong>{{ t('No videos found') }}</strong>
        <span>{{ t('Supports MP4, MOV, MKV, WebM, and other common formats') }}</span>
      </div>
    </VirtualVideoList>
  </section>
</template>
