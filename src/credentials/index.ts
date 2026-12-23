/**
 * Credentials for map services that need signing in, kept in this page's memory.
 *
 * One credential belongs to one origin (`https://maps.example.org`) and is added, as a header, only to requests
 * for exactly that origin. A request carrying one never follows a redirect, so it cannot be handed on. Secrets
 * live in this function's closure: the store's text, JSON and error messages name the service, never the secret.
 *
 * Nothing is saved unless the application supplies `persistence`. A browser cannot take part in every sign-in
 * (IDIR and BCeID, or a service without CORS); for those the application supplies a `gateway`, which signs the
 * person in itself, and no credential is held here at all.
 */
import { ServiceError, isAbort } from './service-error.js'

export { ServiceError, isAbort, type ServiceErrorCode } from './service-error.js'

export type Credential =
  /**
   * An ArcGIS token or OAuth access token. Sent as `Authorization: Bearer`, which ArcGIS Server takes since
   * 10.5.1; where a web server in front of ArcGIS uses that header itself, choose `X-Esri-Authorization`.
   */
  | { kind: 'arcgis-token'; token: string; expires?: number; header?: 'Authorization' | 'X-Esri-Authorization' }
  /** An OAuth 2.0 access token for any other service, such as a protected WFS. */
  | { kind: 'bearer'; token: string; expires?: number }
  /** User name and password on every request (HTTP basic). */
  | { kind: 'basic'; username: string; password: string; expires?: number }
  /** A key in the header the service names, such as `X-API-Key`. */
  | { kind: 'api-key'; header: string; key: string; expires?: number }

export type CredentialKind = Credential['kind']

/** What may be shown about a stored credential. */
export type CredentialSummary = {
  origin: string
  kind: CredentialKind
  /** The user name, where the kind has one. */
  account: string | null
  /** Milliseconds since 1970, or null when it lasts until it is forgotten. */
  expires: number | null
}

/** The application's own storage. It is given the secrets, so it decides how they are protected. */
export type CredentialPersistence = {
  load(): Promise<Array<{ origin: string; credential: Credential }>>
  save(origin: string, credential: Credential): Promise<void>
  remove(origin: string): Promise<void>
}

/** The application's own server-side route to services a browser cannot sign in to. */
export type CredentialGateway = {
  /** The service origins it answers for. */
  origins: readonly string[]
  /** Makes the request for the page, with whatever sign-in the gateway uses. */
  fetch(url: string, init: RequestInit): Promise<Response>
}

/** What a loader needs: a way to ask, and a way to clean text before showing it. */
export type ServiceAccess = {
  fetch(url: string, init?: RequestInit): Promise<Response>
  redact?(text: string): string
}

export type CredentialOptions = {
  gateway?: CredentialGateway
  persistence?: CredentialPersistence
  /** Defaults to the page's `fetch`. */
  fetch?: typeof fetch
  now?: () => number
}

export type CredentialStore = ServiceAccess & {
  /** Keeps a credential for the origin of `serviceUrl`, replacing the one before. */
  set(serviceUrl: string, credential: Credential): Promise<void>
  has(serviceUrl: string): boolean
  /** `credential`, `gateway`, or null when requests to this origin go out as anyone's. */
  via(serviceUrl: string): 'credential' | 'gateway' | null
  list(): CredentialSummary[]
  /** Forgets one origin's credential and stops the requests still using it. */
  forget(serviceUrl: string): Promise<void>
  forgetAll(): Promise<void>
  /** Brings back what `persistence` kept. Call it once, if at all. */
  restore(): Promise<void>
  /** Called when a credential is set, forgotten or runs out. */
  subscribe(listener: () => void): () => void
  redact(text: string): string
  toJSON(): { credentials: Array<Pick<CredentialSummary, 'origin' | 'kind' | 'expires'>> }
  toString(): string
}

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/
/** Printable ASCII: what a header value can carry without surprises. */
const HEADER_VALUE = /^[\x21-\x7e]+$/
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
/** Headers a browser owns or that mean something else to every server. */
const RESERVED = /^(host|cookie|origin|referer|content-.*|connection|accept.*|proxy-.*|sec-.*)$/i
const LONGEST_TIMER = 2 ** 31 - 1

/** The origin a credential for this address belongs to. Refuses addresses that are unsafe to send one to. */
export function serviceOrigin(serviceUrl: string): string {
  let url: URL
  try {
    url = new URL(serviceUrl)
  } catch {
    throw new TypeError('Enter the full address of the service, starting with https://.')
  }
  if (url.username || url.password)
    throw new TypeError('Leave the user name and password out of the address. Enter them in their own boxes.')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL.test(url.hostname)))
    throw new TypeError('A credential is only sent over https.')
  return url.origin
}

const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)))

/** The header for a credential, or a complaint that does not repeat it. */
function headerFor(credential: Credential): [name: string, value: string] {
  if (credential.kind === 'basic') {
    if (!credential.username || !credential.password) throw new TypeError('Enter a user name and a password.')
    if (credential.username.includes(':')) throw new TypeError('A user name for this kind of sign-in has no colon.')
    return ['Authorization', 'Basic ' + base64(credential.username + ':' + credential.password)]
  }
  if (credential.kind === 'api-key') {
    if (!HEADER_NAME.test(credential.header) || RESERVED.test(credential.header))
      throw new TypeError('Enter the name of the header the service expects its key in.')
    if (!HEADER_VALUE.test(credential.key)) throw new TypeError('The key is empty or has a space or line break in it.')
    return [credential.header, credential.key]
  }
  if (!HEADER_VALUE.test(credential.token))
    throw new TypeError('The token is empty or has a space or line break in it.')
  const header = credential.kind === 'arcgis-token' ? (credential.header ?? 'Authorization') : 'Authorization'
  return [header, 'Bearer ' + credential.token]
}

const secretsOf = (credential: Credential, headerValue: string) => {
  const raw =
    credential.kind === 'basic'
      ? credential.password
      : credential.kind === 'api-key'
        ? credential.key
        : credential.token
  const encoded = headerValue.slice(headerValue.indexOf(' ') + 1)
  // Longest first, so that one form containing another is hidden whole.
  return [...new Set([raw, encodeURIComponent(raw), encoded])].sort((a, b) => b.length - a.length)
}

type Entry = {
  credential: Credential
  header: [string, string]
  secrets: string[]
  expires: number | null
  /** Aborted when the credential goes, so that nothing it started finishes after. */
  life: AbortController
  timer?: ReturnType<typeof setTimeout>
}

export function createCredentials(options: CredentialOptions = {}): CredentialStore {
  const { gateway, persistence, now = Date.now } = options
  const send = options.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init))
  const entries = new Map<string, Entry>()
  const listeners = new Set<() => void>()
  const gatewayOrigins = new Set((gateway?.origins ?? []).map(serviceOrigin))
  const changed = () => listeners.forEach((listener) => listener())

  const redact = (text: string) => {
    let clean = text
    for (const { secrets } of entries.values())
      for (const secret of secrets) clean = clean.split(secret).join('[hidden]')
    return clean
  }
  function drop(origin: string) {
    const entry = entries.get(origin)
    if (!entry) return false
    entries.delete(origin)
    clearTimeout(entry.timer)
    entry.life.abort()
    return true
  }
  function watch(origin: string, entry: Entry) {
    if (entry.expires === null) return
    const left = entry.expires - now()
    entry.timer = setTimeout(
      () => {
        if (entries.get(origin) !== entry) return
        if (entry.expires! > now()) watch(origin, entry)
        else void remove(origin).catch(() => {})
      },
      Math.max(0, Math.min(left, LONGEST_TIMER)),
    )
    // Node only: a waiting expiry should not keep a script running.
    ;(entry.timer as { unref?: () => void }).unref?.()
  }
  function keep(origin: string, credential: Credential) {
    if (gatewayOrigins.has(origin))
      throw new TypeError(origin + ' is reached through this application’s gateway, which has its own sign-in.')
    const header = headerFor(credential)
    const expires = credential.expires ?? null
    if (expires !== null && !(expires > now())) throw new TypeError('This credential has already run out.')
    drop(origin)
    const entry: Entry = {
      credential: { ...credential },
      header,
      secrets: secretsOf(credential, header[1]),
      expires,
      life: new AbortController(),
    }
    entries.set(origin, entry)
    watch(origin, entry)
  }
  /** Storage is the application's: its errors may quote what it was given. */
  async function stored<T>(work: Promise<T>, secrets: string[] = []): Promise<T> {
    try {
      return await work
    } catch (error) {
      let text = redact(error instanceof Error ? error.message : String(error))
      for (const secret of secrets) text = text.split(secret).join('[hidden]')
      throw new Error('The saved sign-in could not be changed: ' + text)
    }
  }
  async function remove(origin: string) {
    const secrets = entries.get(origin)?.secrets
    if (drop(origin)) changed()
    if (persistence) await stored(persistence.remove(origin), secrets)
  }
  /** The live entry for an origin; one that has run out is dropped here, whatever the timer is doing. */
  function live(origin: string) {
    const entry = entries.get(origin)
    if (entry && entry.expires !== null && entry.expires <= now()) {
      void remove(origin).catch(() => {})
      return 'expired' as const
    }
    return entry
  }
  const known = (origin: string) => {
    const entry = live(origin)
    return entry === 'expired' ? undefined : entry
  }

  const store: CredentialStore = {
    async set(serviceUrl, credential) {
      const origin = serviceOrigin(serviceUrl)
      keep(origin, credential)
      changed()
      if (persistence) await stored(persistence.save(origin, { ...credential }))
    },
    has: (serviceUrl) => !!known(serviceOrigin(serviceUrl)),
    via(serviceUrl) {
      const origin = serviceOrigin(serviceUrl)
      return gatewayOrigins.has(origin) ? 'gateway' : known(origin) ? 'credential' : null
    },
    list: () =>
      [...entries.keys()].flatMap((origin) => {
        const entry = known(origin)
        if (!entry) return []
        const { credential, expires } = entry
        return [
          { origin, kind: credential.kind, account: credential.kind === 'basic' ? credential.username : null, expires },
        ]
      }),
    forget: (serviceUrl) => remove(serviceOrigin(serviceUrl)),
    async forgetAll() {
      const origins = [...entries.keys()]
      // Out of memory first: a storage that fails must not leave the rest behind.
      const secrets = origins.flatMap((origin) => entries.get(origin)!.secrets)
      origins.forEach(drop)
      if (origins.length) changed()
      if (persistence) await stored(Promise.all(origins.map((origin) => persistence.remove(origin))), secrets)
    },
    async restore() {
      if (!persistence) return
      for (const { origin, credential } of await stored(persistence.load())) {
        if (credential.expires !== undefined && credential.expires <= now()) await stored(persistence.remove(origin))
        else keep(serviceOrigin(origin), credential)
      }
      changed()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    redact,
    async fetch(address, init = {}) {
      const url = new URL(address)
      if (gateway && gatewayOrigins.has(url.origin)) return gateway.fetch(url.href, init)
      const entry = live(url.origin)
      if (entry === 'expired')
        throw new ServiceError('sign-in', `Your sign-in to ${url.host} has run out. Sign in again.`, url.host)
      // Cookies stay behind either way: a page's other sign-ins are not this request's business.
      if (!entry) return send(url.href, { credentials: 'omit', ...init })
      if ([...url.searchParams.values()].some((value) => entry.secrets.includes(value)))
        throw new ServiceError(
          'unsupported',
          'A credential does not belong in a web address, so nothing was sent.',
          url.host,
        )
      const headers = new Headers(init.headers)
      headers.set(...entry.header)
      const stop = new AbortController()
      const abort = () => stop.abort()
      if (init.signal?.aborted || entry.life.signal.aborted) abort()
      init.signal?.addEventListener('abort', abort, { once: true })
      entry.life.signal.addEventListener('abort', abort, { once: true })
      try {
        return await send(url.href, {
          ...init,
          headers,
          signal: stop.signal,
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
        })
      } catch (error) {
        // The original error stays here: some runtimes quote header values in theirs.
        if (entry.life.signal.aborted)
          throw new ServiceError('sign-in', `You were signed out of ${url.host} before it answered.`, url.host)
        if (isAbort(error)) throw new DOMException('The request was stopped.', 'AbortError')
        throw new ServiceError(
          'unreachable',
          `${url.host} gave no answer this page can read. It may be offline, send the request elsewhere, or not allow sign-in from a browser.`,
          url.host,
        )
      }
    },
    toJSON: () => ({ credentials: store.list().map(({ origin, kind, expires }) => ({ origin, kind, expires })) }),
    toString: () => `Credentials for ${entries.size} service${entries.size === 1 ? '' : 's'}`,
  }
  return Object.freeze(store)
}

export type ArcgisSignIn = {
  username: string
  password: string
  /** Minutes. The server may give less. */
  minutes?: number
  /** Only if the server's token service is on another host, and the person agreed to send the password there. */
  tokenUrl?: string
  signal?: AbortSignal
  fetch?: typeof fetch
}

/**
 * Exchanges a user name and password for a short-lived ArcGIS token, as ArcGIS Server's own token service
 * works. The password goes in the body of one request, to the host the person named, and is not kept.
 */
export async function arcgisSignIn(serviceUrl: string, options: ArcgisSignIn): Promise<Credential> {
  const { username, password, minutes = 60, signal } = options
  const send = options.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init))
  const origin = serviceOrigin(serviceUrl)
  const { host, pathname } = new URL(serviceUrl)
  if (!username || !password) throw new TypeError('Enter a user name and a password.')
  const ask = async (url: string, init: RequestInit): Promise<Record<string, unknown>> => {
    try {
      const response = await send(url, { ...init, signal, credentials: 'omit', redirect: 'error', cache: 'no-store' })
      return (await response.json()) as Record<string, unknown>
    } catch (error) {
      if (isAbort(error)) throw new DOMException('The request was stopped.', 'AbortError')
      throw new ServiceError('unreachable', `${new URL(url).host} gave no answer this page can read.`, host)
    }
  }
  let tokenUrl = options.tokenUrl
  if (!tokenUrl) {
    const root = /^(.*?)\/rest(\/|$)/.exec(pathname)?.[1]
    if (root === undefined)
      throw new TypeError('Enter an ArcGIS Server address with /rest in it, such as https://host/arcgis/rest/services.')
    const info = (await ask(`${origin}${root}/rest/info?f=json`, {})).authInfo as
      | { isTokenBasedSecurity?: boolean; tokenServicesUrl?: string }
      | undefined
    if (!info?.isTokenBasedSecurity || !info.tokenServicesUrl)
      throw new ServiceError('unsupported', `${host} does not sign people in with ArcGIS tokens.`, host)
    tokenUrl = info.tokenServicesUrl
    if (serviceOrigin(tokenUrl) !== origin)
      throw new ServiceError(
        'unsupported',
        `${host} signs people in at ${new URL(tokenUrl).host}, a different site, so the password was not sent.`,
        host,
      )
  }
  serviceOrigin(tokenUrl)
  const page = typeof location === 'undefined' ? null : location.origin
  const answer = await ask(tokenUrl.replace(/\/?(generateToken)?\/?$/, '/generateToken'), {
    method: 'POST',
    // Bound to this site where there is one, so that the token is no use elsewhere.
    body: new URLSearchParams({
      username,
      password,
      ...(page ? { client: 'referer', referer: page } : { client: 'requestip' }),
      expiration: String(minutes),
      f: 'json',
    }),
  })
  if (typeof answer.token !== 'string' || !answer.token)
    throw new ServiceError('sign-in', `${host} did not accept this user name and password.`, host)
  const expires = Number(answer.expires)
  return { kind: 'arcgis-token', token: answer.token, ...(Number.isFinite(expires) && expires > 0 ? { expires } : {}) }
}
