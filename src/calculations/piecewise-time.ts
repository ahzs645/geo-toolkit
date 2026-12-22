/** A time axis in stretches of different scale: hours close to now, days further out, weeks at the end. */

export interface TimeSegment {
  /** Hours, on the caller's axis. */
  from: number
  to: number
  /** Share of the width it takes; the shares are normalized. */
  share: number
  /** What the stretch is called, e.g. "Next 7 days, hourly". */
  label?: string
}

export interface PiecewiseTimeScale {
  /** 0 to 1 across the axis; held at the ends. */
  position: (time: number) => number
  time: (position: number) => number
  start: number
  end: number
}

export function piecewiseTimeScale(segments: readonly TimeSegment[]): PiecewiseTimeScale {
  if (!segments.length) throw new RangeError('Expected at least one segment')
  segments.forEach((segment, i) => {
    if (!(segment.to > segment.from) || !(segment.share > 0) || (i && segment.from !== segments[i - 1].to))
      throw new RangeError('Segments must run forward and meet end to end')
  })
  const total = segments.reduce((sum, segment) => sum + segment.share, 0)
  let at = 0
  const parts = segments.map((segment) => {
    const left = at
    at += segment.share / total
    return { ...segment, left, width: segment.share / total }
  })
  const last = parts[parts.length - 1]
  return {
    start: parts[0].from,
    end: last.to,
    position(time) {
      const part = parts.find((item) => time <= item.to) ?? last
      const share = (time - part.from) / (part.to - part.from)
      return part.left + part.width * Math.min(1, Math.max(0, share))
    },
    time(position) {
      const part = parts.find((item) => position <= item.left + item.width) ?? last
      const share = (position - part.left) / part.width
      return part.from + (part.to - part.from) * Math.min(1, Math.max(0, share))
    },
  }
}
