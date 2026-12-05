<script setup>
import { computed, ref } from 'vue'

import { useI18n } from '../i18n.js'

const props = defineProps({ jobs: { type: Array, required: true }, rootName: { type: String, required: true } })
defineEmits(['cancel', 'retry', 'rename', 'dismiss', 'clear'])

const { t } = useI18n()
const expanded = ref(true)
const active = computed(() => props.jobs.filter(({ state }) => ['queued', 'uploading', 'saving'].includes(state)).length)
const hasFinished = computed(() => props.jobs.some(({ state }) => state === 'complete' || state === 'cancelled'))
const labels = {
  queued: 'Waiting', uploading: 'Uploading', saving: 'Saving video…', complete: 'Uploaded',
  cancelled: 'Cancelled', failed: 'Upload failed',
}
</script>

<template>
  <section v-if="jobs.length" class="upload-queue" :aria-label="t('Uploads')">
    <header class="queue-heading">
      <button type="button" class="queue-toggle" :aria-expanded="expanded" aria-controls="upload-jobs" @click="expanded = !expanded">
        <strong>{{ t('Uploads') }}</strong>
        <span v-if="active">{{ t('{count} active', { count: active }) }}</span>
        <span class="queue-chevron" aria-hidden="true">{{ expanded ? '−' : '+' }}</span>
      </button>
      <button v-if="hasFinished && expanded" type="button" class="quiet-button" @click="$emit('clear')">{{ t('Clear finished') }}</button>
    </header>
    <ul v-show="expanded" id="upload-jobs" class="queue-jobs">
      <li v-for="job in jobs" :key="job.id" class="queue-job">
        <div class="job-body">
          <strong>{{ job.name }}</strong>
          <span class="job-destination">{{ job.path || rootName }}</span>
          <span v-if="job.state === 'uploading'">{{ t('Uploading') }} · {{ job.progress }}%</span>
          <span v-else :class="{ 'job-error': job.state === 'failed' }">{{ job.error || t(labels[job.state]) }}</span>
          <progress v-if="job.state === 'uploading'" :value="job.progress" max="100" :aria-label="t('Upload progress')" />
          <progress v-else-if="job.state === 'saving'" :aria-label="t('Saving video…')" />
        </div>
        <div class="job-actions">
          <button v-if="job.state === 'queued' || job.state === 'uploading'" type="button" class="quiet-button" @click="$emit('cancel', job)">{{ t('Cancel') }}</button>
          <template v-else-if="job.state === 'failed' || job.state === 'cancelled'">
            <button v-if="job.conflict || job.invalidName" type="button" class="quiet-button" @click="$emit('rename', job)">{{ t('Rename and retry') }}</button>
            <button v-else type="button" class="quiet-button" @click="$emit('retry', job)">{{ t('Retry') }}</button>
            <button type="button" class="quiet-button" @click="$emit('dismiss', job)">{{ t('Dismiss') }}</button>
          </template>
        </div>
      </li>
    </ul>
  </section>
</template>
