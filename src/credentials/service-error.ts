/**
 * What went wrong with an outside service, in terms a page can act on:
 * - `sign-in`: the service wants a credential, or no longer accepts the one it was given
 * - `forbidden`: it knows who is asking and still says no
 * - `unreachable`: the browser got no answer it may read (offline, blocked by CORS, or redirected)
 * - `timeout`: it took too long
 * - `service`: it answered with an error of its own
 * - `unsupported`: it has nothing this package can load
 */
export type ServiceErrorCode = 'sign-in' | 'forbidden' | 'unreachable' | 'timeout' | 'service' | 'unsupported'

/** Carries a code, the host and a sentence. Never the request, which could hold a credential. */
export class ServiceError extends Error {
  readonly code: ServiceErrorCode
  readonly host: string | null
  constructor(code: ServiceErrorCode, message: string, host: string | null = null) {
    super(message)
    this.name = 'ServiceError'
    this.code = code
    this.host = host
  }
}

export const isAbort = (error: unknown) => error instanceof Error && error.name === 'AbortError'
