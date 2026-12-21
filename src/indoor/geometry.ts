export type IndoorLabel = [text: string, xMm: number, yMm: number, zMm: number]
/** Metre coordinates, RGB bytes, triangle indices. The shared prefix
 * of indices is followed by solid and then optional stepped surfaces. */
export interface IndoorDrawing {
  positions: Float32Array
  colors: Uint8Array
  indices: Uint32Array
  common: number
  solidEnd: number
  labels: IndoorLabel[]
}
