declare module 'earcut' {
  /** The corners of the triangles of a polygon, by their place in a flat list of x and y; `holes` says where each hole starts. */
  export default function earcut(corners: ArrayLike<number>, holes?: ArrayLike<number>, dimensions?: number): number[]
}
