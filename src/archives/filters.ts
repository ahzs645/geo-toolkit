/** The filters 7-Zip puts before packing, undone in place. */

/** Each byte was kept as the difference from the one `distance` before it. */
export function unDelta(data: Uint8Array, distance: number) {
  for (let i = distance; i < data.length; i++) data[i] += data[i - distance]
}

/** Calls and jumps of x86 programs were kept with absolute places, so that calls of one function look alike. */
export function unX86(data: Uint8Array) {
  const allowed = [1, 1, 1, 0, 1, 0, 0, 0]
  const bits = [0, 1, 2, 2, 3, 3, 3, 3]
  const outer = (byte: number) => byte === 0 || byte === 0xff
  let mask = 0
  let before = -5
  for (let at = 0; at + 5 <= data.length; ) {
    if ((data[at] & 0xfe) !== 0xe8) {
      at++
      continue
    }
    const gap = at - before
    before = at
    if (gap > 5) mask = 0
    else for (let i = 0; i < gap; i++) mask = (mask & 0x77) << 1
    const last = data[at + 4]
    if (outer(last) && allowed[(mask >> 1) & 7] && mask >> 1 < 0x10) {
      let from = (data[at + 1] | (data[at + 2] << 8) | (data[at + 3] << 16) | (last << 24)) >>> 0
      let to: number
      for (;;) {
        to = (from - (at + 5)) >>> 0
        if (mask === 0) break
        const shift = bits[mask >> 1] * 8
        if (!outer((to >>> (24 - shift)) & 0xff)) break
        from = (to ^ ((1 << (32 - shift)) - 1)) >>> 0
      }
      to = to & 0x1000000 ? (to | 0xff000000) >>> 0 : to & 0x1ffffff
      data[at + 1] = to
      data[at + 2] = to >>> 8
      data[at + 3] = to >>> 16
      data[at + 4] = to >>> 24
      at += 5
      mask = 0
    } else {
      at++
      mask |= 1
      if (outer(last)) mask |= 0x10
    }
  }
}
