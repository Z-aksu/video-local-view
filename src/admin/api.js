const PREFIX = '/api/admin'

export function adminRoute(segment, query) {
  return `${segment}${query ? `?${new URLSearchParams(query)}` : ''}`
}

function responseError(status, data) {
  const error = new Error(data?.error)
  error.status = status
  return error
}

export async function requestAdmin(route, { method = 'GET', body, signal } = {}) {
  const response = await fetch(`${PREFIX}${route}`, {
    method, signal,
    ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const data = response.headers.get('Content-Type')?.startsWith('application/json') ? await response.json() : null
  if (!response.ok) throw responseError(response.status, data)
  return data
}

export function sendVideo({ file, name, path }, { progress, transferred }) {
  const request = new XMLHttpRequest()
  const complete = new Promise((resolve, reject) => {
    request.upload.addEventListener('progress', (event) => progress(event.loaded / file.size))
    request.upload.addEventListener('load', transferred)
    request.addEventListener('load', () => {
      if (request.status === 201) resolve()
      else reject(responseError(request.status, request.response))
    })
    request.addEventListener('error', () => reject(new Error()))
    request.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))
    request.open('POST', `${PREFIX}${adminRoute('/uploads', { path, name })}`)
    request.responseType = 'json'
    request.setRequestHeader('Content-Type', 'application/octet-stream')
    request.send(file)
  })
  return { complete, abort: () => request.abort() }
}
