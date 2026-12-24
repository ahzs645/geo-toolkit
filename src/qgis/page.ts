/**
 * The windows, menus, docks and small services QGIS's widgets ask of a page. Python makes the elements; this puts them
 * where the application wants them and keeps them behaving like windows.
 */
import { call, type PyCall } from './python-proxy.js'

/** Where the parts of the QGIS window go. Leave one out and that part isn't shown. */
export interface QgisPlaces {
  /** Windows and menus are added here; it should cover the area they may move in. Default: the document's body. */
  windows?: HTMLElement
  /** The menu bar and toolbars plugins add to. */
  bars?: HTMLElement
  messages?: HTMLElement
  status?: HTMLElement
  docks?: { left?: HTMLElement; right?: HTMLElement; top?: HTMLElement; bottom?: HTMLElement }
}

export interface PageOptions {
  places: QgisPlaces
  document?: Document
  /** Opens a link a plugin asks for. Default: a new tab, for http(s) and mailto links only. */
  openUrl?(url: string): void
}

type Rect = { x: number; y: number; w: number; h: number }
const inside = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

const ALLOWED = new Set(
  'A ABBR B BLOCKQUOTE BR CENTER CODE DD DIV DL DT EM FONT H1 H2 H3 H4 H5 H6 HR I IMG KBD LI OL P PRE S SMALL SPAN STRONG SUB SUP TABLE TBODY TD TFOOT TH THEAD TR TT U UL'.split(
    ' ',
  ),
)
const KEPT = new Set([
  'href',
  'title',
  'align',
  'valign',
  'colspan',
  'rowspan',
  'width',
  'height',
  'color',
  'size',
  'src',
  'alt',
])
const STYLES = ['color', 'background-color', 'font-weight', 'font-style', 'font-size', 'font-family', 'text-decoration', 'text-align', 'margin', 'padding', 'white-space'] // prettier-ignore

/** Text with formatting and links only: no scripts, handlers, frames, forms or remote pictures. */
export function richText(target: HTMLElement, html: string) {
  const document = target.ownerDocument
  if (!/<\/?[a-z!][^>]*>/i.test(html)) {
    target.textContent = html
    return
  }
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const copy = (from: Node, to: Node) => {
    for (const node of Array.from(from.childNodes)) {
      if (node.nodeType === 3) to.appendChild(document.createTextNode(node.textContent ?? ''))
      if (node.nodeType !== 1) continue
      const source = node as HTMLElement
      if (/^(SCRIPT|STYLE|TITLE|HEAD|TEMPLATE|NOSCRIPT)$/.test(source.tagName)) continue
      if (!ALLOWED.has(source.tagName)) {
        copy(source, to)
        continue
      }
      const made = document.createElement(source.tagName)
      for (const { name, value } of Array.from(source.attributes)) {
        if (!KEPT.has(name)) continue
        if (name === 'href' && !/^(https?:|mailto:|#)/i.test(value.trim())) {
          made.dataset.href = value
          made.setAttribute('role', 'link')
          made.tabIndex = 0
          continue
        }
        if (name === 'src' && !/^(data:image\/|blob:)/i.test(value.trim())) continue
        made.setAttribute(name, value)
      }
      for (const name of STYLES) {
        const value = source.style.getPropertyValue(name)
        if (value && !/url\(/i.test(value)) made.style.setProperty(name, value)
      }
      if (made.tagName === 'A' && made.hasAttribute('href')) {
        made.setAttribute('target', '_blank')
        made.setAttribute('rel', 'noopener noreferrer')
      }
      copy(source, made)
      to.appendChild(made)
    }
  }
  const out = document.createDocumentFragment()
  copy(parsed.body, out)
  target.replaceChildren(out)
}

/** Reads Qt's shortcut text ("Ctrl+Shift+R") against a key press. */
export function matchesKeys(
  keys: string,
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>,
) {
  return keys.split(', ').some((one) => {
    const parts = one.split('+')
    const last = one.endsWith('++') ? '+' : parts[parts.length - 1]
    const has = (name: string) => parts.slice(0, -1).some((p) => p.toLowerCase() === name)
    const names: Record<string, string> = { esc: 'escape', del: 'delete', ins: 'insert', return: 'enter', space: ' ', left: 'arrowleft', right: 'arrowright', up: 'arrowup', down: 'arrowdown', pgup: 'pageup', pgdown: 'pagedown' } // prettier-ignore
    const want = names[last.toLowerCase()] ?? last.toLowerCase()
    return (
      want !== '' &&
      e.key.toLowerCase() === want &&
      has('ctrl') === (e.ctrlKey || e.metaKey) &&
      has('alt') === e.altKey &&
      (has('shift') === e.shiftKey || (want.length === 1 && !/[a-z0-9]/.test(want)))
    )
  })
}

export function createPage({ places, document = globalThis.document, openUrl }: PageOptions) {
  const view = document.defaultView!
  const layer = places.windows ?? document.body
  const undo: (() => void)[] = []
  const windows: { frame: HTMLElement; veil: HTMLElement | null; close: PyCall }[] = []
  let top = 0
  const area = (): Rect => {
    if (layer === document.body) return { x: 0, y: 0, w: view.innerWidth, h: view.innerHeight }
    const r = layer.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height }
  }
  const on = <K extends keyof DocumentEventMap>(kind: K, fn: (e: DocumentEventMap[K]) => void, capture = false) => {
    document.addEventListener(kind, fn, capture)
    undo.push(() => document.removeEventListener(kind, fn, capture))
  }
  const place = (el: HTMLElement, x: number, y: number) => {
    el.style.left = `${Math.round(x)}px`
    el.style.top = `${Math.round(y)}px`
  }
  /** Follows a drag from a press until the button is let go. */
  const drag = (e: PointerEvent, el: HTMLElement, move: (dx: number, dy: number) => void) => {
    el.setPointerCapture(e.pointerId)
    const [x, y] = [e.clientX, e.clientY]
    const moved = (m: PointerEvent) => move(m.clientX - x, m.clientY - y)
    const done = () => {
      el.removeEventListener('pointermove', moved)
      el.removeEventListener('pointerup', done)
      el.removeEventListener('pointercancel', done)
    }
    el.addEventListener('pointermove', moved)
    el.addEventListener('pointerup', done)
    el.addEventListener('pointercancel', done)
  }

  const titled = (title: string, icon: string, close: PyCall) => {
    const bar = document.createElement('div')
    bar.className = 'qt-titlebar'
    if (icon) {
      const picture = document.createElement('img')
      picture.src = icon
      picture.alt = ''
      bar.append(picture)
    }
    const text = document.createElement('span')
    text.className = 'qt-title'
    text.textContent = title
    const shut = document.createElement('button')
    shut.type = 'button'
    shut.className = 'qt-close'
    shut.setAttribute('aria-label', 'Close')
    shut.textContent = '×'
    shut.addEventListener('click', () => void call(close))
    bar.append(text, shut)
    return { bar, text }
  }

  function openWindow(
    el: HTMLElement,
    title: string,
    icon: string,
    w: number,
    h: number,
    modal: boolean,
    close: PyCall,
  ) {
    const before = document.activeElement as HTMLElement | null
    const frame = document.createElement('div')
    frame.className = 'qt-window'
    frame.setAttribute('role', 'dialog')
    frame.setAttribute('aria-label', title || 'Window')
    if (modal) frame.setAttribute('aria-modal', 'true')
    frame.tabIndex = -1
    // The dialog itself answers Escape and Enter, so it has the focus where none of its fields do.
    if (el.tabIndex < 0) el.tabIndex = -1
    frame.addEventListener('focus', () => el.focus({ preventScroll: true }))
    const { bar, text } = titled(title, icon, close)
    const grip = document.createElement('div')
    grip.className = 'qt-grip'
    frame.append(bar, el, grip)
    el.style.display = ''
    let veil: HTMLElement | null = null
    if (modal) {
      veil = document.createElement('div')
      veil.className = 'qt-veil'
      layer.append(veil)
    }
    layer.append(frame)
    const mine = { frame, veil, close }
    windows.push(mine)
    const raise = () => {
      top += 2
      if (veil) veil.style.zIndex = `calc(var(--qt-layer, 1000) + ${top - 1})`
      frame.style.zIndex = `calc(var(--qt-layer, 1000) + ${top})`
    }
    const resize = (width: number, height: number) => {
      const room = area()
      if (width > 0) frame.style.width = `${Math.min(width, room.w - 8)}px`
      if (height > 0) frame.style.height = `${Math.min(height + bar.offsetHeight, room.h - 8)}px`
      // A window is never shorter than its contents need: what is written in a form may be, with other fonts.
      if (!frame.style.height) return
      const layouts = Array.from(el.querySelectorAll<HTMLElement>('.qt-layout'))
      for (let turn = 0; turn < 3; turn++) {
        const short = Math.max(0, ...layouts.map((l) => l.scrollHeight - l.clientHeight))
        if (short < 2 || frame.offsetHeight >= room.h - 8) break
        frame.style.height = `${Math.min(frame.offsetHeight + short, room.h - 8)}px`
      }
    }
    raise()
    const room = area()
    frame.style.maxWidth = `${room.w - 8}px`
    frame.style.maxHeight = `${room.h - 8}px`
    resize(w, h)
    const step = (windows.length - 1) * 24
    const size = frame.getBoundingClientRect()
    place(
      frame,
      room.x + inside((room.w - size.width) / 2 + step, 4, Math.max(4, room.w - size.width - 4)),
      room.y + inside((room.h - size.height) / 3 + step, 4, Math.max(4, room.h - size.height - 4)),
    )
    frame.addEventListener('pointerdown', raise, true)
    bar.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button')) return
      const at = frame.getBoundingClientRect()
      const r = area()
      drag(e, bar, (dx, dy) =>
        place(
          frame,
          inside(at.left + dx, r.x + 40 - at.width, r.x + r.w - 40),
          inside(at.top + dy, r.y, r.y + r.h - 30),
        ),
      )
    })
    grip.addEventListener('pointerdown', (e) => {
      const at = frame.getBoundingClientRect()
      drag(e, grip, (dx, dy) => {
        frame.style.width = `${Math.max(120, at.width + dx)}px`
        frame.style.height = `${Math.max(60, at.height + dy)}px`
      })
    })
    if (modal)
      frame.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return
        const stops = Array.from(
          frame.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex="0"]'),
        ).filter((s) => !(s as HTMLButtonElement).disabled && s.offsetParent)
        const [first, last] = [stops[0], stops[stops.length - 1]]
        if (!first) return
        const at = document.activeElement
        if (e.shiftKey ? at === first || at === frame : at === last) {
          e.preventDefault()
          ;(e.shiftKey ? last : first).focus()
        }
      })
    if (!frame.contains(document.activeElement))
      (el.querySelector<HTMLElement>('input, select, textarea') ?? frame).focus()
    return {
      raise,
      resize,
      move: (x: number, y: number) => place(frame, x, y),
      title(t: string) {
        text.textContent = t
        frame.setAttribute('aria-label', t || 'Window')
      },
      close() {
        const i = windows.indexOf(mine)
        if (i < 0) return
        windows.splice(i, 1)
        el.remove()
        frame.remove()
        veil?.remove()
        if (before?.isConnected) before.focus()
      },
    }
  }

  // Menus: one chain at a time, closed by a press or a key outside it.
  const menus: { el: HTMLElement; close: PyCall }[] = []
  on(
    'pointerdown',
    (e) => {
      const target = e.target as HTMLElement
      if (!menus.length || menus.some((m) => m.el.contains(target))) return
      for (const m of [...menus].reverse()) void call(m.close)
    },
    true,
  )
  function popup(el: HTMLElement, x: number, y: number, close: PyCall) {
    const mine = { el, close }
    layer.append(el)
    el.style.display = ''
    el.style.position = 'fixed'
    el.style.zIndex = 'calc(var(--qt-layer, 1000) + 100000)'
    menus.push(mine)
    const [r, room] = [el.getBoundingClientRect(), area()]
    place(el, inside(x, room.x, Math.max(room.x, room.x + room.w - r.width)), inside(y, room.y, Math.max(room.y, room.y + room.h - r.height))) // prettier-ignore
    return {
      close() {
        const i = menus.indexOf(mine)
        if (i >= 0) menus.splice(i, 1)
        el.remove()
      },
    }
  }

  const keys: { keys: string; run: PyCall }[] = []
  on('keydown', (e) => {
    const typing = (e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]')
    for (const k of keys)
      if (matchesKeys(k.keys, e) && (!typing || e.ctrlKey || e.metaKey || /^F\d+$/.test(e.key))) {
        e.preventDefault()
        void call(k.run)
        return
      }
  })

  let tip: HTMLElement | null = null
  let cursorStyle: HTMLStyleElement | null = null
  let measure: CanvasRenderingContext2D | null = null
  let lists = 0
  const watchers = new Set<ResizeObserver>()
  const frames = new Map<string, { frame: HTMLIFrameElement; run: PyCall }>()
  const heard = (e: MessageEvent<{ qt?: unknown } | null>) => {
    const from = typeof e.data?.qt === 'string' ? frames.get(e.data.qt) : undefined
    if (from && e.source === from.frame.contentWindow) void call(from.run, JSON.stringify(e.data))
  }
  document.defaultView?.addEventListener('message', heard)
  undo.push(() => document.defaultView?.removeEventListener('message', heard))

  const page = {
    document,
    richText,
    openWindow,
    popup,
    /**
     * `run` may wait, so it only starts once the event is over. Whether the browser still does its own part is decided
     * by `first`, which runs at once and can't wait; when it returns true, `run` isn't needed.
     */
    listen(el: HTMLElement, kind: string, run?: PyCall, first?: PyCall) {
      const act = (e: Event) => {
        if (first?.(e) !== true && run) void call(run, e)
      }
      el.addEventListener(kind, act, { passive: false })
    },
    /** What a plugin's web page in a frame says: `key` is the frame's own. */
    hear(key: string, frame: HTMLIFrameElement, run: PyCall) {
      frames.set(key, { frame, run })
    },
    /** Another site's page in a frame. It keeps its own storage; one from our own address gets none, or it could reach this page. */
    visit(frame: HTMLIFrameElement, url: string) {
      const to = new URL(url, location.href)
      const rights = 'allow-scripts allow-forms allow-popups allow-downloads'
      frame.removeAttribute('srcdoc')
      frame.setAttribute('sandbox', to.origin === location.origin ? rights : `${rights} allow-same-origin`)
      frame.src = to.href
    },
    tell(frame: HTMLIFrameElement, message: string) {
      frame.contentWindow?.postMessage(JSON.parse(message), '*')
    },
    capture(el: HTMLElement, e: PointerEvent) {
      if (e.pointerId !== undefined && !(e.target as HTMLElement).closest('button, input, select, textarea'))
        el.setPointerCapture(e.pointerId)
    },
    addDock(el: HTMLElement, title: string, side: number, close: PyCall, within?: HTMLElement) {
      const docks = places.docks ?? {}
      const home =
        within ??
        { 1: docks.left, 2: docks.right, 4: docks.top, 8: docks.bottom }[side] ??
        docks.right ??
        docks.left ??
        layer
      const frame = document.createElement('section')
      frame.className = 'qt-dock-frame'
      frame.setAttribute('aria-label', title)
      const { bar, text } = titled(title, '', close)
      frame.append(bar, el)
      home.append(frame)
      return {
        remove: () => frame.remove(),
        show: (visible: boolean) => {
          frame.hidden = !visible
        },
        title(t: string) {
          text.textContent = t
          frame.setAttribute('aria-label', t)
        },
      }
    },
    place(part: 'window' | 'messages' | 'status', el: HTMLElement) {
      const home = { window: places.bars, messages: places.messages, status: places.status }[part]
      home?.replaceChildren(el)
    },
    shortcut(text: string, run: PyCall) {
      if (text) keys.push({ keys: text, run })
    },
    offer(input: HTMLInputElement, words: string[]) {
      const id = input.getAttribute('list') ?? `qt-words-${++lists}`
      let list = document.getElementById(id)
      if (!list) {
        list = document.createElement('datalist')
        list.id = id
        input.after(list)
        input.setAttribute('list', id)
      }
      list.replaceChildren(
        ...words.slice(0, 1000).map((w) => Object.assign(document.createElement('option'), { value: w })),
      )
    },
    /** Which row of a table the pointer is over, and how far down it (0 to 1). */
    cellAt(body: HTMLElement, e: DragEvent) {
      const row = (e.target as HTMLElement).closest('tr')
      if (!row || row.parentElement !== body) return null
      const box = row.getBoundingClientRect()
      return [[...body.children].indexOf(row), (e.clientY - box.top) / box.height]
    },
    /** What comes from outside the page: its text and its files, which can only be read once they are let go. */
    dropped(e: DragEvent) {
      const t = e.dataTransfer
      const some = t?.types.includes('Files')
      if (!t || !(some || t.types.includes('text/plain'))) return null
      return { text: t.getData('text/plain'), some, files: [...t.files] }
    },
    /** A bar between two panes: dragging it moves the space from one to the other. */
    splitter(bar: HTMLElement) {
      bar.addEventListener('pointerdown', (e) => {
        const [a, b] = [bar.previousElementSibling as HTMLElement, bar.nextElementSibling as HTMLElement]
        if (!a || !b) return
        const across = a.getBoundingClientRect().left !== b.getBoundingClientRect().left
        const of = (n: HTMLElement) => (across ? n.offsetWidth : n.offsetHeight)
        const [x, y] = [of(a), of(b)]
        drag(e, bar, (dx, dy) => {
          const d = inside(across ? dx : dy, 24 - x, y - 24)
          a.style.flex = `${x + d} 1 0px`
          b.style.flex = `${y - d} 1 0px`
        })
      })
    },
    reveal: (row: HTMLElement | undefined) => row?.scrollIntoView({ block: 'nearest' }),
    fitCanvas(canvas: HTMLCanvasElement, el: HTMLElement) {
      const ratio = view.devicePixelRatio || 1
      const [w, h] = [Math.max(1, Math.round(el.clientWidth * ratio)), Math.max(1, Math.round(el.clientHeight * ratio))]
      if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h })
      const c = canvas.getContext('2d')!
      c.setTransform(1, 0, 0, 1, 0, 0)
      c.clearRect(0, 0, w, h)
      c.setTransform(ratio, 0, 0, ratio, 0, 0)
      return ratio
    },
    watchSize(el: HTMLElement, changed: PyCall) {
      const seen = new ResizeObserver(
        ([entry]) => void call(changed, entry.contentRect.width, entry.contentRect.height),
      )
      seen.observe(el)
      watchers.add(seen)
    },
    measureText(font: string, text: string) {
      measure ??= document.createElement('canvas').getContext('2d')!
      measure.font = font
      return measure.measureText(text).width
    },
    setDash: (c: CanvasRenderingContext2D, ...dash: number[]) => c.setLineDash(dash),
    async image(url: string) {
      const picture = new Image()
      picture.src = url
      await picture.decode()
      return picture
    },
    cursor(css: string) {
      cursorStyle?.remove()
      cursorStyle = null
      if (!css) return
      cursorStyle = document.createElement('style')
      cursorStyle.textContent = `* { cursor: ${css.replace(/[{}<]/g, '')} !important }`
      document.head.append(cursorStyle)
    },
    tip(x: number, y: number, text: string) {
      tip?.remove()
      tip = null
      if (!text) return
      tip = document.createElement('div')
      tip.className = 'qt-tip'
      tip.setAttribute('role', 'tooltip')
      tip.textContent = text
      layer.append(tip)
      place(tip, x + 12, y + 16)
    },
    openUrl(url: string) {
      if (openUrl) openUrl(url)
      else if (/^(https?|mailto):/i.test(url)) view.open(url, '_blank', 'noopener,noreferrer')
    },
    copyText: (text: string) => void view.navigator.clipboard?.writeText(text).catch(() => undefined),

    // Time
    later: (ms: number, run: PyCall) => view.setTimeout(() => void call(run), ms),
    cancel: (id: number) => view.clearTimeout(id),
    gate() {
      let open = () => {}
      const promise = new Promise<void>((resolve) => (open = resolve))
      return { promise, open }
    },
    breathe: () => new Promise<void>((resolve) => view.setTimeout(resolve, 0)),
  }
  return {
    page,
    close() {
      for (const w of [...windows]) {
        w.frame.remove()
        w.veil?.remove()
      }
      for (const m of [...menus]) m.el.remove()
      watchers.forEach((w) => w.disconnect())
      page.cursor('')
      page.tip(0, 0, '')
      undo.forEach((fn) => fn())
    },
  }
}
