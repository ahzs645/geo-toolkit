/** Bytes a geodatabase is read from: a file on disk, or one unpacked from a zip. */
export interface ByteSource {
  size: number
  read(offset: number, length: number): Promise<Uint8Array>
}

export function blobSource(blob: Blob): ByteSource {
  return {
    size: blob.size,
    read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
  }
}

export class DamagedGeodatabase extends Error {
  override name = 'DamagedGeodatabase'
}

const utf8 = new TextDecoder('utf-8')
const utf16 = new TextDecoder('utf-16le')

/** Reads little-endian values one after another. Reading past the end throws instead of giving zeros. */
export class Cursor {
  private view: DataView
  constructor(
    public bytes: Uint8Array,
    public at = 0,
    public end = bytes.length,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  private take(length: number): number {
    const from = this.at
    if (length < 0 || from + length > this.end) throw new DamagedGeodatabase('A record ends before its values do.')
    this.at = from + length
    return from
  }
  skip(length: number) {
    this.take(length)
  }
  u8 = () => this.bytes[this.take(1)]
  i16 = () => this.view.getInt16(this.take(2), true)
  u16 = () => this.view.getUint16(this.take(2), true)
  i32 = () => this.view.getInt32(this.take(4), true)
  u32 = () => this.view.getUint32(this.take(4), true)
  f32 = () => this.view.getFloat32(this.take(4), true)
  f64 = () => this.view.getFloat64(this.take(8), true)
  i64 = () => this.view.getBigInt64(this.take(8), true)
  /** A 64-bit count or offset; every real one fits in a double. */
  count64 = () => Number(this.i64())
  slice(length: number): Uint8Array {
    const from = this.take(length)
    return this.bytes.subarray(from, from + length)
  }
  utf8 = (length: number) => utf8.decode(this.slice(length))
  utf16 = (length: number) => utf16.decode(this.slice(length))

  /** Unsigned variable-length integer: seven bits a byte, lowest first. */
  varuint(): number {
    let byte = this.u8()
    let value = byte & 0x7f
    let scale = 128
    while (byte & 0x80) {
      byte = this.u8()
      value += (byte & 0x7f) * scale
      scale *= 128
      if (scale > 2 ** 70) throw new DamagedGeodatabase('A number in a record is too long.')
    }
    return value
  }
  /** Signed: the first byte's second-highest bit is the sign, so it holds six bits. */
  varint(): number {
    let byte = this.u8()
    const negative = byte & 0x40
    let value = byte & 0x3f
    let scale = 64
    while (byte & 0x80) {
      byte = this.u8()
      value += (byte & 0x7f) * scale
      scale *= 128
      if (scale > 2 ** 70) throw new DamagedGeodatabase('A number in a record is too long.')
    }
    return negative ? -value : value
  }
}
