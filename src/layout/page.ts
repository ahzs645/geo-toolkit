/** Everything on a page is in points, 1/72 of an inch, from its top left corner. */
export const POINTS_PER_INCH = 72
export type PageUnit = 'in' | 'mm'
export const pointsPer: Record<PageUnit, number> = { in: 72, mm: 72 / 25.4 }

export interface PageSize {
  name: string
  group: 'ANSI' | 'Architectural' | 'ISO'
  /** Portrait, in the unit the size is defined in. */
  width: number
  height: number
  unit: PageUnit
}
const size = (group: PageSize['group'], unit: PageUnit, name: string, width: number, height: number): PageSize => ({
  name,
  group,
  width,
  height,
  unit,
})
/** The paper sizes a print layout is usually made for. */
export const PAGE_SIZES: readonly PageSize[] = [
  size('ANSI', 'in', 'Letter', 8.5, 11),
  size('ANSI', 'in', 'Legal', 8.5, 14),
  size('ANSI', 'in', 'Tabloid', 11, 17),
  size('ANSI', 'in', 'ANSI C', 17, 22),
  size('ANSI', 'in', 'ANSI D', 22, 34),
  size('ANSI', 'in', 'ANSI E', 34, 44),
  size('Architectural', 'in', 'ARCH A', 9, 12),
  size('Architectural', 'in', 'ARCH B', 12, 18),
  size('Architectural', 'in', 'ARCH C', 18, 24),
  size('Architectural', 'in', 'ARCH D', 24, 36),
  size('Architectural', 'in', 'ARCH E', 36, 48),
  size('ISO', 'mm', 'A5', 148, 210),
  size('ISO', 'mm', 'A4', 210, 297),
  size('ISO', 'mm', 'A3', 297, 420),
  size('ISO', 'mm', 'A2', 420, 594),
  size('ISO', 'mm', 'A1', 594, 841),
  size('ISO', 'mm', 'A0', 841, 1189),
]
export const pagePoints = ({ width, height, unit }: Pick<PageSize, 'width' | 'height' | 'unit'>, landscape = false) => {
  const [w, h] = [width * pointsPer[unit], height * pointsPer[unit]]
  return landscape ? { width: h, height: w } : { width: w, height: h }
}
