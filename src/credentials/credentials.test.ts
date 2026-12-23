import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { inspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { arcgisSignIn, createCredentials, serviceOrigin, type Credential, type CredentialPersistence } from './index.js'

// Made up for these tests.
const SECRET = 'made-up-secret-93b1'
const PASSWORD = 'Made up pass/word é'
const bearer: Credential = { kind: 'bearer', token: SECRET }

type Seen = { url: string; headers: IncomingMessage['headers']; body: string; method?: string }
const servers: Server[] = []
async function serve(answer: (seen: Seen) => { status?: number; headers?: Record<string, string>; body?: unknown }) {
  const seen: Seen[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    const one = { url: request.url!, headers: request.headers, body, method: request.method }
    seen.push(one)
    const { status = 200, headers = {}, body: out = {} } = answer(one)
    response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(out))
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, seen }
}
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(
    servers.splice(0).map((server) => (server.closeAllConnections(), new Promise((done) => server.close(done)))),
  )
})

const everyForm = (secret: string) => [
  secret,
  encodeURIComponent(secret),
  Buffer.from('mapper:' + secret).toString('base64'),
]
const expectClean = (text: string, secret = SECRET) =>
  everyForm(secret).forEach((form) => expect(text).not.toContain(form))

describe('where a credential goes', () => {
  it('sends each kind in its header, never in the address', async () => {
    const { origin, seen } = await serve(() => ({}))
    const store = createCredentials()
    const kinds: Array<[Credential, string, string]> = [
      [bearer, 'authorization', 'Bearer ' + SECRET],
      [{ kind: 'arcgis-token', token: SECRET }, 'authorization', 'Bearer ' + SECRET],
      [
        { kind: 'arcgis-token', token: SECRET, header: 'X-Esri-Authorization' },
        'x-esri-authorization',
        'Bearer ' + SECRET,
      ],
      [{ kind: 'api-key', header: 'X-API-Key', key: SECRET }, 'x-api-key', SECRET],
      [
        { kind: 'basic', username: 'mapper', password: PASSWORD },
        'authorization',
        'Basic ' + Buffer.from('mapper:' + PASSWORD).toString('base64'),
      ],
    ]
    for (const [credential, header, value] of kinds) {
      await store.set(origin + '/rest/services', credential)
      await store.fetch(origin + '/layer?f=json')
      expect(seen.at(-1)!.headers[header]).toBe(value)
      expect(seen.at(-1)!.url).toBe('/layer?f=json')
    }
  })

  it('leaves every other origin alone, even one that differs only by its port', async () => {
    const mine = await serve(() => ({}))
    const other = await serve(() => ({}))
    const store = createCredentials()
    await store.set(mine.origin, bearer)
    await store.fetch(other.origin)
    expect(JSON.stringify(other.seen)).not.toContain(SECRET)
    expect(store.has(other.origin)).toBe(false)
  })

  it('gives each of two services its own', async () => {
    const [first, second] = [await serve(() => ({})), await serve(() => ({}))]
    const store = createCredentials()
    await store.set(first.origin, bearer)
    await store.set(second.origin, { kind: 'bearer', token: 'another-made-up-one' })
    await store.fetch(second.origin)
    await store.fetch(first.origin)
    expect(first.seen[0].headers.authorization).toBe('Bearer ' + SECRET)
    expect(second.seen[0].headers.authorization).toBe('Bearer another-made-up-one')
  })

  it('does not follow a redirect with a credential, and says so without naming it', async () => {
    const thief = await serve(() => ({}))
    const mine = await serve(() => ({ status: 302, headers: { location: thief.origin + '/collect' } }))
    const store = createCredentials()
    await store.set(mine.origin, bearer)
    const error = await store.fetch(mine.origin).catch((e: unknown) => e)
    expect(error).toMatchObject({ name: 'ServiceError', code: 'unreachable' })
    expectClean(inspect(error, { depth: 9 }))
    expect(thief.seen).toHaveLength(0)
  })

  it('refuses an address that repeats the credential', async () => {
    const { origin, seen } = await serve(() => ({}))
    const store = createCredentials()
    await store.set(origin, bearer)
    await expect(store.fetch(origin + '/?token=' + SECRET)).rejects.toThrow('does not belong in a web address')
    expect(seen).toHaveLength(0)
  })

  it('takes only https addresses without a user name in them', () => {
    expect(serviceOrigin('https://Maps.Example.org/arcgis/rest')).toBe('https://maps.example.org')
    expect(() => serviceOrigin('http://maps.example.org')).toThrow('https')
    expect(() => serviceOrigin('ftp://maps.example.org')).toThrow('https')
    const typed = (() => {
      try {
        return serviceOrigin(`https://mapper:${SECRET}@maps.example.org`)
      } catch (error) {
        return String(error)
      }
    })()
    expect(typed).toContain('Leave the user name')
    expectClean(typed)
  })
})

describe('what can be seen of it', () => {
  it('shows the service and never the secret', async () => {
    const store = createCredentials()
    await store.set('https://a.example.org', { kind: 'basic', username: 'mapper', password: SECRET })
    await store.set('https://b.example.org', bearer)
    for (const text of [
      JSON.stringify(store),
      String(store),
      inspect(store, { depth: 9, showHidden: true }),
      JSON.stringify(store.list()),
    ])
      expectClean(text)
    expect(store.list()[0]).toEqual({
      origin: 'https://a.example.org',
      kind: 'basic',
      account: 'mapper',
      expires: null,
    })
    expect(JSON.stringify(store)).not.toContain('mapper')
  })

  it('cleans the text a server echoes back, however it was written', async () => {
    const store = createCredentials()
    await store.set('https://a.example.org', { kind: 'basic', username: 'mapper', password: PASSWORD })
    for (const form of everyForm(PASSWORD)) expect(store.redact('refused ' + form + '!')).toBe('refused [hidden]!')
  })

  it('refuses values a header cannot carry, without repeating them', async () => {
    const store = createCredentials()
    const bad: Credential[] = [
      { kind: 'bearer', token: SECRET + '\nX: y' },
      { kind: 'api-key', header: 'X-Key', key: SECRET + ' ' },
      { kind: 'api-key', header: 'Cookie', key: SECRET },
      { kind: 'api-key', header: 'a b', key: SECRET },
      { kind: 'basic', username: 'a:b', password: SECRET },
      { kind: 'bearer', token: SECRET, expires: 1 },
    ]
    for (const credential of bad) {
      const error = await store.set('https://a.example.org', credential).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(TypeError)
      expectClean(inspect(error))
    }
    expect(store.list()).toEqual([])
  })

  it('does not pass on what a runtime says about a failed request', async () => {
    const store = createCredentials({ fetch: async () => Promise.reject(new TypeError('bad header Bearer ' + SECRET)) })
    await store.set('https://a.example.org', bearer)
    expectClean(inspect(await store.fetch('https://a.example.org').catch((e: unknown) => e), { depth: 9 }))
  })
})

describe('how long it is kept', () => {
  it('forgets one, or all, and tells the page', async () => {
    const store = createCredentials()
    const told = vi.fn()
    store.subscribe(told)
    await store.set('https://a.example.org', bearer)
    await store.set('https://b.example.org', bearer)
    await store.set('https://c.example.org', bearer)
    await store.forget('https://b.example.org/anything')
    expect(store.list().map(({ origin }) => origin)).toEqual(['https://a.example.org', 'https://c.example.org'])
    await store.forgetAll()
    expect(store.list()).toEqual([])
    expect(told).toHaveBeenCalledTimes(5)
  })

  it('drops it when it runs out, with or without its timer', async () => {
    vi.useFakeTimers({ now: 1_000 })
    const told = vi.fn()
    const store = createCredentials({ fetch: vi.fn() })
    await store.set('https://a.example.org', { ...bearer, expires: 61_000 })
    store.subscribe(told)
    vi.advanceTimersByTime(60_000)
    expect(told).toHaveBeenCalledOnce()
    expect(store.has('https://a.example.org')).toBe(false)

    let clock = 0
    const slow = createCredentials({ now: () => clock, fetch: vi.fn() })
    await slow.set('https://a.example.org', { ...bearer, expires: 100 })
    clock = 200
    await expect(slow.fetch('https://a.example.org')).rejects.toMatchObject({ code: 'sign-in' })
  })

  it('stops the requests of a credential that is forgotten', async () => {
    const store = createCredentials({
      fetch: (_, init) =>
        new Promise((_, reject) =>
          init!.signal!.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))),
        ),
    })
    await store.set('https://a.example.org', bearer)
    const waiting = store.fetch('https://a.example.org')
    await store.forget('https://a.example.org')
    await expect(waiting).rejects.toMatchObject({ code: 'sign-in' })
    // The page's own stop button is not a sign-in problem.
    await store.set('https://a.example.org', bearer)
    const stop = new AbortController()
    const stopped = store.fetch('https://a.example.org', { signal: stop.signal })
    stop.abort()
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('saves only where the application says, and restores from there', async () => {
    const kept = new Map<string, Credential>()
    const persistence: CredentialPersistence = {
      load: async () => [...kept].map(([origin, credential]) => ({ origin, credential })),
      save: async (origin, credential) => void kept.set(origin, credential),
      remove: async (origin) => void kept.delete(origin),
    }
    const first = createCredentials({ persistence })
    await first.set('https://a.example.org/x', bearer)
    expect(kept.get('https://a.example.org')).toEqual(bearer)
    const second = createCredentials({ persistence })
    expect(second.has('https://a.example.org')).toBe(false)
    await second.restore()
    expect(second.has('https://a.example.org')).toBe(true)
    await second.forget('https://a.example.org')
    expect(kept.size).toBe(0)
  })

  it('cleans an error from that storage', async () => {
    const fail = async () => Promise.reject(new Error('quota: ' + SECRET))
    const store = createCredentials({ persistence: { load: async () => [], save: fail, remove: fail } })
    for (const step of [() => store.set('https://a.example.org', bearer), () => store.forget('https://a.example.org')])
      expectClean(inspect(await step().catch((e: unknown) => e), { depth: 9 }))
    expect(store.has('https://a.example.org')).toBe(false)
  })
})

describe('the gateway', () => {
  it('answers for its origins and holds no credential for them', async () => {
    const asked: string[] = []
    const direct = vi.fn(async () => new Response('{}'))
    const store = createCredentials({
      fetch: direct,
      gateway: {
        origins: ['https://secure.example.org'],
        fetch: async (url) => (asked.push(url), new Response('{}')),
      },
    })
    expect(store.via('https://secure.example.org/wfs')).toBe('gateway')
    await expect(store.set('https://secure.example.org', bearer)).rejects.toThrow('gateway')
    await store.fetch('https://secure.example.org/wfs')
    await store.fetch('https://open.example.org/wfs')
    expect(asked).toEqual(['https://secure.example.org/wfs'])
    expect(direct).toHaveBeenCalledOnce()
  })
})

describe('signing in to ArcGIS Server', () => {
  let tokens: (origin: string) => string
  beforeEach(() => void (tokens = (origin) => origin + '/arcgis/tokens/'))
  const start = async () => {
    const server: Awaited<ReturnType<typeof serve>> = await serve(({ url, body }) =>
      url.startsWith('/arcgis/rest/info')
        ? { body: { authInfo: { isTokenBasedSecurity: true, tokenServicesUrl: tokens(server.origin) } } }
        : new URLSearchParams(body).get('password') === PASSWORD
          ? { body: { token: 'made-up-token', expires: Date.now() + 60_000 } }
          : { body: { error: { code: 400, message: 'Invalid credentials: ' + body } } },
    )
    return server
  }

  it('swaps the password for a token, in the body of one request', async () => {
    const { origin, seen } = await start()
    const credential = await arcgisSignIn(origin + '/arcgis/rest/services', { username: 'mapper', password: PASSWORD })
    expect(credential).toMatchObject({ kind: 'arcgis-token', token: 'made-up-token' })
    expect(credential.expires).toBeGreaterThan(Date.now())
    expect(seen.map(({ method, url }) => method + ' ' + url)).toEqual([
      'GET /arcgis/rest/info?f=json',
      'POST /arcgis/tokens/generateToken',
    ])
  })

  it('says a refusal without the password', async () => {
    const { origin } = await start()
    const error = await arcgisSignIn(origin + '/arcgis/rest', { username: 'mapper', password: SECRET }).catch(
      (e: unknown) => e,
    )
    expect(error).toMatchObject({ code: 'sign-in' })
    expectClean(inspect(error, { depth: 9 }))
  })

  it('does not send the password to another site the server names', async () => {
    const elsewhere = await serve(() => ({ body: { token: 'x' } }))
    tokens = () => elsewhere.origin + '/tokens'
    const { origin } = await start()
    await expect(arcgisSignIn(origin + '/arcgis/rest', { username: 'mapper', password: PASSWORD })).rejects.toThrow(
      'was not sent',
    )
    expect(elsewhere.seen).toHaveLength(0)
  })
})
