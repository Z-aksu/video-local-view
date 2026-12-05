import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout } from 'node:timers/promises'

import { createVideoApp } from '../server/app.js'

const VIDEO = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex')

async function fixture(t, options = {}) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'video-admin-test-'))
  const root = path.join(temp, 'library')
  const staticDir = path.join(temp, 'dist')
  await Promise.all([mkdir(path.join(root, '空目录'), { recursive: true }), mkdir(path.join(staticDir, 'admin'), { recursive: true })])
  await Promise.all([
    writeFile(path.join(staticDir, 'index.html'), '<title>player entry</title>'),
    writeFile(path.join(staticDir, 'admin', 'index.html'), '<title>admin entry</title>'),
  ])
  const app = createVideoApp({ rootDir: root, staticDir, adminMaxUploadBytes: 4096, ...options })
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener))
  })
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await rm(temp, { recursive: true, force: true })
  })

  const base = `http://127.0.0.1:${server.address().port}`
  function admin(route, { headers, method = 'GET', body } = {}) {
    const url = `${base}/api/admin${route}`
    const options = {
      method, body: Buffer.isBuffer(body) || body === undefined ? body : JSON.stringify(body),
      headers: {
        ...(method !== 'GET' && { Origin: base }),
        ...(body !== undefined && { 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }),
        ...headers,
      },
    }
    if (!headers?.Host) return fetch(url, options)

    // Use the HTTP client for proxy tests so the public Host reaches Express unchanged.
    return new Promise((resolve, reject) => {
      const request = http.request(url, { method, headers: options.headers }, (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('error', reject)
        response.on('end', () => {
          resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, {
            status: response.statusCode, headers: response.headers,
          }))
        })
      })
      request.on('error', reject)
      request.end(options.body)
    })
  }

  return { base, root, temp, admin }
}

function params(route, values) {
  return `${route}?${new URLSearchParams(values)}`
}

async function waitUntil(check) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await check()) return
    await setTimeout(20)
  }
  assert.fail('Condition did not become true before the timeout')
}

test('the management HTML and API are available directly without a password', async (t) => {
  const { base, admin } = await fixture(t)
  for (const route of ['/admin', '/admin/']) {
    const page = await fetch(`${base}${route}`)
    assert.equal(await page.text(), '<title>admin entry</title>')
  }
  assert.equal((await fetch(`${base}/admin/missing`)).status, 404)
  assert.equal(await (await fetch(`${base}/`)).text(), '<title>player entry</title>')
  const config = await admin('/config')
  assert.equal(config.headers.get('Set-Cookie'), null)
  assert.equal((await config.json()).language, 'en')
  assert.equal((await admin('/session')).status, 404)
  assert.equal((await admin('/folders', { method: 'POST', body: { path: '', name: 'New' } })).status, 201)
})

test('management accepts same-origin writes on a LAN IP and rejects requests from other origins', async (t) => {
  const { admin } = await fixture(t, { adminTrustProxy: true })
  assert.equal((await admin('/files')).status, 200)
  assert.equal((await admin('/folders', {
    method: 'POST', body: { path: '', name: 'blocked' }, headers: { Origin: 'http://other.example' },
  })).status, 403)
  const lanHeaders = { Host: '192.168.1.10:31221', Origin: 'http://192.168.1.10:31221' }
  assert.equal((await admin('/folders', { method: 'POST', body: { path: '', name: 'LAN' }, headers: lanHeaders })).status, 201)
  assert.equal((await admin('/files', { headers: { Host: 'media.example' } })).status, 403)
  const proxyHeaders = { Host: 'media.example', Origin: 'https://media.example', 'X-Forwarded-Proto': 'https' }
  assert.equal((await admin('/folders', { method: 'POST', body: { path: '', name: 'Proxy' }, headers: proxyHeaders })).status, 201)
})

test('empty folders can receive uploads shared with the player and videos can be renamed, moved and recycled', async (t) => {
  const { admin, base, root } = await fixture(t)
  const current = await (await admin('/files')).json()
  assert.deepEqual(current.items, [{ type: 'directory', name: '空目录', path: '空目录' }])
  assert.equal((await (await fetch(`${base}/api/tree`)).json()).count, 0)
  assert.equal((await admin('/folders', { method: 'POST', body: { path: '', name: '课程' } })).status, 201)
  const uploadRoute = params('/uploads', { path: '课程', name: '片段.mp4' })
  const upload = () => admin(uploadRoute, { method: 'POST', body: VIDEO })
  const responses = await Promise.all([upload(), upload()])
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409])
  assert.deepEqual(await readdir(path.join(root, '课程')), ['片段.mp4'])
  assert.equal((await (await fetch(`${base}/api/tree`)).json()).tree[0].children[0].path, '课程/片段.mp4')

  const fileSize = (await (await admin(params('/files', { path: '课程' }))).json()).items[0].size
  assert.equal(fileSize, VIDEO.length)
  const change = (body) => admin('/files', { method: 'PATCH', body })
  assert.equal((await change({ path: '课程/片段.mp4', name: '第一课.mp4' })).status, 204)
  assert.equal((await change({ path: '课程/第一课.mp4', destination: '空目录' })).status, 204)
  assert.deepEqual(await readFile(path.join(root, '空目录', '第一课.mp4')), VIDEO)
  assert.equal((await admin(params('/files', { path: '空目录/第一课.mp4' }), { method: 'DELETE' })).status, 204)
  const [slot] = await readdir(path.join(root, '.video', 'trash'))
  assert.deepEqual(await readFile(path.join(root, '.video', 'trash', slot, '第一课.mp4')), VIDEO)
  assert.equal((await fetch(`${base}${params('/api/video', { path: `.video/trash/${slot}/第一课.mp4` })}`)).status, 403)
  assert.equal((await (await fetch(`${base}/api/tree`)).json()).count, 0)
})

test('invalid uploads leave no partial files and management skips linked directories', async (t) => {
  const { admin, root, temp } = await fixture(t)
  const outside = path.join(temp, 'outside')
  await mkdir(outside)
  await symlink(outside, path.join(root, 'linked'), 'junction')
  assert.equal((await admin(params('/files', { path: 'linked' }))).status, 400)
  assert.equal((await admin(params('/files', { path: '../outside' }))).status, 400)
  for (const [file, body, status] of [
    ['bad.mp4', Buffer.from('not a video'), 415],
    ['big.mp4', Buffer.alloc(4097), 413],
    ['bad.txt', VIDEO, 400],
  ]) {
    const response = await admin(params('/uploads', { path: '空目录', name: file }), { method: 'POST', body })
    assert.equal(response.status, status)
  }
  assert.deepEqual(await readdir(path.join(root, '空目录')), [])
})

test('disconnecting an in-progress upload removes its staged file and permits a retry', async (t) => {
  const { admin, base, root } = await fixture(t)
  const route = params('/uploads', { path: '空目录', name: 'retry.mp4' })
  const destination = path.join(root, '空目录')
  const request = http.request(`${base}/api/admin${route}`, {
    method: 'POST', headers: {
      Origin: base, 'Content-Type': 'application/octet-stream', 'Content-Length': '4000',
    },
  })
  request.on('error', () => {})
  t.after(() => request.destroy())
  try {
    request.write(VIDEO)
    await waitUntil(async () => (await readdir(destination)).some((name) => name.endsWith('.part')))
  } finally {
    request.destroy()
  }
  await waitUntil(async () => (await readdir(destination)).length === 0)
  assert.equal((await admin(route, { method: 'POST', body: VIDEO })).status, 201)
  assert.deepEqual(await readdir(destination), ['retry.mp4'])
})
