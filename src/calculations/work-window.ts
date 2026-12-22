/** When work can go ahead: each hour against stated limits, and the first run of hours long enough for the job. */
export interface WorkLimit {
  id: string
  /** Why an hour fails, such as "wind". */
  label: string
  /** The reading for the hour that starts at `time`, or null where there is none. */
  value: (time: number) => number | null
  max?: number
  min?: number
}
export interface WorkHour {
  time: number
  /** The limits this hour breaks. */
  broken: string[]
  /** The limits with no reading for this hour. */
  unknown: string[]
  /** True only when every limit has a reading and none is broken. */
  open: boolean
}

export const workHours = (from: number, hours: number, limits: readonly WorkLimit[]): WorkHour[] =>
  Array.from({ length: Math.max(0, Math.floor(hours)) }, (_, i) => {
    const time = from + i
    const broken: string[] = []
    const unknown: string[] = []
    for (const { id, value, max = Infinity, min = -Infinity } of limits) {
      const reading = value(time)
      if (reading === null || !Number.isFinite(reading)) unknown.push(id)
      else if (reading > max || reading < min) broken.push(id)
    }
    return { time, broken, unknown, open: !broken.length && !unknown.length }
  })

export interface WorkWindow {
  from: number
  /** Hours in a row. */
  hours: number
}

/** Runs of open hours at least `needed` long, in order. An hour without a reading ends a run. */
export function workWindows(list: readonly WorkHour[], needed = 1): WorkWindow[] {
  const runs: WorkWindow[] = []
  let from = 0
  for (let i = 0; i <= list.length; i++) {
    if (list[i]?.open) continue
    if (i > from) runs.push({ from: list[from].time, hours: i - from })
    from = i + 1
  }
  return runs.filter((run) => run.hours >= needed)
}
