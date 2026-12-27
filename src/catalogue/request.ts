import { ServiceError, isAbort, type ServiceAccess } from '../credentials/index.js'

export type RequestOptions = {
  /** A credential store, or anything else that can fetch. Defaults to the page's own `fetch`. */
  access?: ServiceAccess
  signal?: AbortSignal
  /** Per request. The BC services usually answer within seconds, now and then within a minute. */
  timeoutMs?: number
}

const anyone: ServiceAccess = { fetch: (url, init) => fetch(url, { credentials: 'omit', ...init }) }
const TIMEOUT_MS = 90_000
const BUSY = new Set([502, 503, 504])

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true })
  })

/** A server's own words, in one short line. */
const quote = (text: string, access: ServiceAccess) => {
  const line = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const clean = access.redact?.(line) ?? line
  return clean.length > 200 ? clean.slice(0, 199) + '…' : clean
}

const signIn = (host: string) => new ServiceError('sign-in', `${host} wants you to sign in for this.`, host)

/**
 * One read-only request for JSON. The three BC service families report failure in three ways: ArcGIS with an
 * `error` object in a 200 response, GeoServer with an XML exception report, their gateways with a status and a
 * message. All come out as a `ServiceError`; stopping comes out as an `AbortError`.
 */
export async function requestJson(address: string, options: RequestOptions = {}): Promise<Record<string, unknown>> {
  return (await request(address, options, false)) as Record<string, unknown>
}

/** The same for an XML answer. */
export async function requestXml(address: string, options: RequestOptions = {}): Promise<string> {
  return (await request(address, options, true)) as string
}

/** The same for a file, such as a GeoTIFF. */
export async function requestFile(address: string, options: RequestOptions = {}): Promise<ArrayBuffer> {
  return (await request(address, options, 'file')) as ArrayBuffer
}
/** The same for an answer in words of any kind. */
export async function requestText(address: string, options: RequestOptions = {}): Promise<string> {
  return (await request(address, options, 'text')) as string
}

async function request(address: string, options: RequestOptions, xml: boolean | 'file' | 'text'): Promise<unknown> {
  const { access = anyone, signal, timeoutMs = TIMEOUT_MS } = options
  const { host } = new URL(address)
  const stop = new AbortController()
  let late = false
  const abort = () => stop.abort()
  if (signal?.aborted) abort()
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => {
    late = true
    abort()
  }, timeoutMs)
  try {
    // DataBC's servers allow a page to read them by its Referer, so a page that sends none has to for these.
    const init: RequestInit = { signal: stop.signal, referrerPolicy: 'strict-origin-when-cross-origin' }
    let response = await access.fetch(address, init)
    if (BUSY.has(response.status)) {
      await pause(1000, stop.signal)
      response = await access.fetch(address, init)
    }
    // A server says in words what went wrong, under a good status too.
    if (xml === 'file' && response.ok && !/\b(xml|html|json|text)\b/i.test(response.headers.get('content-type') ?? ''))
      return await response.arrayBuffer()
    const text = await response.text()
    let body: Record<string, unknown> | undefined
    try {
      body = JSON.parse(text)
    } catch {
      // An XML exception report or an error page: read below.
    }
    if (response.status === 401) throw signIn(host)
    if (response.status === 403) throw new ServiceError('forbidden', `${host} does not let you see this.`, host)
    const failure = body?.error as { code?: number; message?: string } | string | undefined
    if (failure && typeof failure === 'object') {
      if (failure.code === 498 || failure.code === 499 || failure.code === 401) throw signIn(host)
      if (failure.code === 403) throw new ServiceError('forbidden', `${host} does not let you see this.`, host)
      throw new ServiceError(
        'service',
        `${host} said: ${quote(failure.message ?? 'error ' + failure.code, access)}`,
        host,
      )
    }
    if (response.ok && body && typeof body === 'object' && !xml) return body
    if (response.ok && xml === 'text' && !/ExceptionReport/.test(text.slice(0, 500))) return text
    if (
      response.ok &&
      xml === true &&
      /^\s*(<\?xml|<[\w:]*Capabilities)/i.test(text) &&
      !/ExceptionReport/.test(text.slice(0, 500))
    )
      return text
    const said =
      /<(?:\w+:)?ExceptionText>([\s\S]*?)<\/(?:\w+:)?ExceptionText>/.exec(text)?.[1] ??
      (body?.message as string | undefined) ??
      (typeof failure === 'string' ? failure : undefined)
    throw new ServiceError(
      'service',
      said ? `${host} said: ${quote(said, access)}` : `${host} did not answer with data (status ${response.status}).`,
      host,
    )
  } catch (error) {
    if (error instanceof ServiceError) throw error
    if (signal?.aborted) throw new DOMException('The request was stopped.', 'AbortError')
    if (late)
      throw new ServiceError(
        'timeout',
        `${host} took longer than ${Math.round(timeoutMs / 1000)} seconds to answer.`,
        host,
      )
    if (isAbort(error)) throw new ServiceError('sign-in', `You were signed out of ${host} before it answered.`, host)
    throw new ServiceError(
      'unreachable',
      `${host} gave no answer this page can read. It may be offline, or not allow reading from other sites.`,
      host,
    )
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}
