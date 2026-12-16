import { useEffect, useRef, useState } from 'react'
import type { DomRef } from '../domRef.js'

/** Track the heading at the reading line in either editorial shell. Lazy media
 * can change the destination while a chapter jump is in flight. */
export function useChapterNavigation(scrollRoot: DomRef<HTMLDivElement>, chapters: { id: string }[]) {
  const [active, setActive] = useState('')
  const navigate = useRef<(id?: string) => void>(() => {})
  const ids = JSON.stringify(chapters.map((c) => c.id))
  useEffect(() => {
    const root = scrollRoot.current
    if (!root) return
    const wanted = new Set<string>(JSON.parse(ids))
    const headings = Array.from(root.querySelectorAll<HTMLElement>('[id]')).filter((h) => wanted.has(h.id))
    let frame = 0
    let settle = 0
    let target: HTMLElement | undefined
    const cancel = () => {
      window.clearTimeout(settle)
      target = undefined
    }
    const measure = () => {
      const line = root.getBoundingClientRect().top + (parseFloat(getComputedStyle(root).scrollPaddingTop) || 100) + 48
      const atEnd = root.scrollTop > 0 && root.scrollTop + root.clientHeight >= root.scrollHeight - 2
      let current = ''
      for (const h of headings) if (atEnd || h.getBoundingClientRect().top <= line) current = h.id
      setActive(current)
    }
    const align = () => {
      if (!target) return
      const padding = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0
      const delta = target.getBoundingClientRect().top - root.getBoundingClientRect().top - padding
      if (Math.abs(delta) > 1) root.scrollBy({ top: delta, behavior: 'instant' })
    }
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        align()
        measure()
      })
    }
    navigate.current = (id) => {
      cancel()
      target = headings.find((h) => h.id === id)
      if (target) {
        // Jump directly past intermediate maps and correct late layout shifts
        // only until the next gesture or the destination has settled.
        align()
        settle = window.setTimeout(cancel, 1000)
      } else if (!id) root.scrollTo({ top: 0, behavior: 'instant' })
      update()
    }
    const size = new ResizeObserver(() => {
      root.style.setProperty('--editorial-viewport', root.clientHeight + 'px')
      update()
    })
    size.observe(root)
    for (const block of root.children) size.observe(block)
    const interruptions = ['pointerdown', 'touchstart', 'wheel', 'keydown']
    for (const event of interruptions) root.addEventListener(event, cancel, { passive: true })
    root.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      cancel()
      cancelAnimationFrame(frame)
      size.disconnect()
      root.removeEventListener('scroll', update)
      for (const event of interruptions) root.removeEventListener(event, cancel)
    }
  }, [scrollRoot, ids])
  return { active, scroll: (id?: string) => navigate.current(id) }
}

export function StoryChapterNavigation({
  chapters,
  active,
  onSelect,
}: {
  chapters: Array<{ id: string; label: string }>
  active: string
  onSelect: (id: string) => void
}) {
  const rail = useRef<HTMLElement>(null)
  return (
    <div className="editorial-nav-shell">
      <nav ref={rail} className="editorial-chapters" data-testid="editorial-nav" aria-label="Story chapters">
        {chapters.map((chapter) => (
          <button
            type="button"
            key={chapter.id}
            aria-current={active === chapter.id ? 'location' : undefined}
            onClick={() => onSelect(chapter.id)}
          >
            {chapter.label}
          </button>
        ))}
      </nav>
      <button
        type="button"
        className="editorial-nav-next"
        aria-label="More chapters"
        onClick={() =>
          rail.current?.scrollBy({
            left: rail.current.clientWidth * 0.6,
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          })
        }
      >
        ›
      </button>
    </div>
  )
}
