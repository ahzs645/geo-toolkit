import { describe, expect, it } from 'vitest'
import { isSevenZip, sevenZipEntries, unpackSevenZip } from './seven-zip'
import { stored, writeSevenZip, type Block } from './seven-zip.test.helper'

// Packed by liblzma, as raw streams, from the data the functions below make again.
const packed = {
  lzma: 'ACgYSkZFC27nfQVcjLvAfogLbqVYnQScDWtSx9dHsEqVmh2x3dO6IY5c48ie/zD4h78v6TyckSfP4CvWWvWIWZHTxUXn5xKL6V1iPgmELa6roIz4hKMbDL8R3Xqn5HY3r5iN3xYLcT996qK9zJ/lLtvT3NWZvlc/6L8FINgLPstjG8Mz9b/2BEwuxk8zUqVhOKUCD9e9ySI9K8bpnZYw746p2pS9oRLTcLg+P9+G1Y3XECS8FJeWdPl/SQlscKrH8SjdVXNdoWywOgrk4Bnov0dt/E48JmLNGn4g97k+8VhzFajSxHyZXPiodEaopaz8igQ8feSf6OVu/2+dD8GWNLLcMM1Jm8ZLZJnZUh9HsbhZ0Z+atQ1Ml1/9O8SFH/jdq28hFw6TudjuOFOc9Kt4oho/DcbSKWPPz4txFo7qnnZc7TeMH2/GlGaduPvATNp75fVGWvoFlipCI7WH3WrwYjahaGJdHzrJHaJKG0O51RHyI1Z5najP4LCuSz0Ha4GtUug3K8LRRefcvqy7pvyVBaO3fjl7A6GUIaBiMcZih/B6i5hSI10Nf2w6oE2GJoEQi8FFUd36VI1RxPTOelepAED34Auxfla8XVhmoll6M6On5tbWyVgB/PpeGPs4SCzE4lLtfqjJXURI7VsElg7g7RMnalQ+DymQ2YbU9pMK4Wn7947Artr9cX6yrgn4hl+nWHDUshTv0cmz9aX+AktWlM8yc0w/j0foBAMF5mn9Glt1Vh/g9wXnH5A/YXXN54mKHbq7ZFZ63DZowNC9toqfWcSVot2C3BI1uKBf0zP5QISMx6t3MwM2N3u4IxKdgTHbm1JL51QDzQsk+nuI4TCAlyAbONTSBalNPU/CRaj05caDOFsPYN8X9DDtpkDRecFtGbzM/sdKfxuAaV5hTwZypSVpDt401rDPJnbimVIsi2L1tjOM0tgfqEMkFcpdAbLMTfRrcPXFex3EmsFDYZa+NxFQVcbyH8mcFzCyzuvtJoCwyHzos7bmS7UL81z3VRhWyi/qT/uXRaF7XpXHL7qs0ftJnzZ8lIFi00auX4/EnvrozcakQ89v0o0V2655lCye8GqQdCTpxkdgs915scVVs+q8TWqtp3KSNSD9o0++F9Jwl3welzrEIZrs3Y/e3HEJWWhHlDxjqGsogaMPSk6uysbfgxkE9DMtAlPFtRmaE5F4TytdXNgdaq6zsZ1YxNZZC5oKjzekoeHoAHOQLCx81X6bx1dTUaHDUzgne7asvfRweG8euVb8Qsjg3PVFNnqVLuDguzXFffTp/7gpiyQ6uFbKt4N7HxUwpJs0Uv8zIPt1WXQJtpwSzjhuIxdvi4kouvUxPdu5c2hwBgjhydBDW8sztatbtjhYUzs2njM3AK34GNSNduKbqMIZU10/mqdR1pJic29WGz4zHe8gvmCqNlaCt+JzPuIh4y/1f+bxDwWAhHUk2cstfjk4LreBo72V+K2u2TsIV+DE3MPc2YNDtiYxjQ0WvQ2HImR42ExI9mfKclET42LNBCM6NrCjAfBWRtUcOjUVfMNtTdRye3/zgfa1K1ihGgri51clwMAAlqpxBclvMSDiyhdU957CkqvQgQkQmJxU2RjLd+vbGOpauhXOIlo0UIhnpJxs9UT8xRUfcm5SvimyMr8bN+yFTjmPNommcrV4FBYmz7GIJgTD5NaAq25WbYqIN0HMjkvrAzikOIf/4A1sc3HVrMLfgwG8sIYmrfwh+j5oHxMDf7dGv7Cyxbtubb72t6VK6Zj7luKiZ/QCOCvePKSs2/58V5F4Pri2wgVhJUdnHCHKHfS49BHmqz4vkV7z9U2Me46kLqUUUET22EnS0LRSkwqzz/XvCx9SWQrfeZ+sf0WsHylLgWSyjoM/ldb48pLcXXALgl5yOZp2aQgO/WeXMlou9S6tquZCcAE5hDE1UECylKi/LbckQCBjgQNh4lGta6q7tFM6P//vPcl1',
  lzma2:
    '4BnHBIFAACgYSriYOwW3yzYJ/JoOv3KI2UIVawOaFn5eUJ98BsJ3JwZ3VFEUlJi+Bwa1fHdsYRixwlZfE4RCsat85jSy0ai4LdYE1ebVOIgsZP+vDSjsmZhIb7jsL6QFQ4E9Qr72swX0vqdogoehAb11e+qpvaLXtnVLIN/pS4hc8WDNqBVHaUx/0AG4CBohCL3O4jwtZDK7TVsXlCbae+7GWWiSqg/qlM9Kteke/AollxvXzTLMepbO802U4WvnpiGwvGRJZx8wSvjvGAeBVujpgsgzvC3cN29SHbL3Dko7DadZ2w4CqmGJzj+/ZBC01J7VAeNRuvUXma9GNB0EL3UFW1n+71EzKw2nvHagaj74Vs/jHvHNLnL+Yk08hcIlD8PbMBhp7GTEWps3HSQ0mbuRI/bGIHYJvnnrErFMcq8oksP9T/SQrOq3fE+pkAlS1MzTJS1q5zw2hO26EHBQHtu2SQeWnAmHpgMXoDJLDqcfZ+2n8yBctj2gd3lCGeLnG6XQMxVCmqxoKZoY5JxARp7cR4Zg6ecm+ZWJ4FSweIZeMa5PchkqTsSeVv4v7Q6CUoYS+vclv2FTULBzS/PogNQjgqZSlhFceHK4GV0DzwYGRGzVI8piUjevt0TCP1nnX8vvCJwkG4qheB9TTe9SEX7c8pMVqyncsuZzCou7Z46Y/hGhYlEGGjbahFGQ98H63iJYx/k2m9yn1w216NTbLJT8t9GiaB3UCV3LMSf2e8pXJLkVJo7WSF208j+rngoQqtAw8ccPqXBBQkKsS9xnelxqCYZBSZyWjHJHTajkxnMKJnTSa+UQ1v6I9ytFKi2L11Ng6Wr4oe7onIQbyFd8XgQNs2EhfymoAM5ECZc1Z7bST3TdIsQZHhhK4a6vAWL45Cy0HFLhV5K88UmCEbxt5FyuT7fY/HtCD5EyKcycV69mhJY8YrYFXHXjPLwjvPPF9Z7pG9zTygMepsS9YgHwQ8YyoyyLuHfa3gUPPRGxQXl5q64ColWhQnA54/2YAhpmgwFH+JqFSP8/280Sz48Y3ig1bzJGKVPjUiF86Xxop/2HoW3eAKWikkrM3MkyexWsIjr4GdRnjIdNZIEqKSjU9SWbL30IHZR4iYvTB85lqr3Ot1qXCqIXr53JZUWXXdXJLnW6mM6iyXspNzWo3nYQSSnVLjjUXSn/oM8CLesf/u7kNLNy8an7/weCuldAfmPgOTjRgmioi+zqzQYX+fBaHmh8uj/T59Zu1IqKGVWWJduvbgYmKvJqhJLOY7atbVNgE3Q3FCk/tu7Hcl6wzz2IiKB8+zD78HWIbpLOwqaUCPVSzM5iwiYzB7MzNvMSz3WYKa0AtgxIBm4gXPHKvYfvhGyN/xho46ZS29NmTs0pyEhPIdefGspEkbg6MmOmTs3fVXs/WN5PVF4ucwf7G8yopMFnnvl0KKpBp67Xx0K8oWGVxUklhd3nZcJhR8SQUvCs1GegGWf+nkXXrHIB15BSgevu/AChdmyKOK5xuWMQgofFE5GNgB9tLPfhY7Kr074lV0h/QsU22BQA',
  x86: '4AFuAFFAAEhqEV0JPnyZF9OT3T9ZeQZpmUZd3hW8Jt2EKYr1InqIM7nLDkK8CHGwkyKmgcz6345AcOF7xIhN7k7YPyeV2fYWXJSrm+aoNrOY5a9UVFYGQAA=',
  delta: '4AJXAAxAAAAZwHv6DAQeQF3PAAA=',
}
const unbase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
const bytes = (text: string) => new TextEncoder().encode(text)
const lines = bytes(
  Array.from({ length: 400 }, (_, i) => `Parcel ${i} covers ${(i * i) % 977} ha of zone ${'ABCD'[i % 4]}\n`).join(''),
)
const noise = (() => {
  let x = 7
  return Uint8Array.from(
    { length: 600 },
    () => ((x = Number((BigInt(x) * 1103515245n + 12345n) & 0x7fffffffn)) >> 16) & 255,
  )
})()
const program = (() => {
  const code = Array<number>(7).fill(0x90)
  for (let i = 0; i < 40; i++) {
    const to = 5000 - code.length - 6
    code.push(0x55, 0xe8, to & 255, (to >> 8) & 255, (to >> 16) & 255, to >>> 24, 0x89, 0xe5, i)
  }
  return Uint8Array.from(code)
})()
const steps = Uint8Array.from({ length: 600 }, (_, i) => (i * 3 + (i % 2) * 100) & 255)
const mixed = Uint8Array.from([...lines.slice(0, 3000), ...noise, ...lines.slice(0, 3000)])

const dictionary = [0, 0, 1, 0]
const lzma = { method: [3, 1, 1], properties: [(2 * 5 + 0) * 9 + 3, ...dictionary] }
const lzma2 = { method: [0x21], properties: [8] }
const read = async (blob: Blob, options?: Parameters<typeof unpackSevenZip>[1]) =>
  Promise.all((await unpackSevenZip(blob, options)).map(async (f) => [f.name, new Uint8Array(await f.file.arrayBuffer())] as const)) // prettier-ignore

describe('7z files', () => {
  it('lists files and empty folders with their sizes and accents', async () => {
    const zip = writeSevenZip([stored({ 'p30/Rondônia.aprx': 'abc', 'commondata\\a.gdb\\gdb': 'de' })], {
      emptyFolders: ['p30/Index'],
    })
    expect(await isSevenZip(zip)).toBe(true)
    expect(await isSevenZip(new Blob(['PK\x03\x04 and more']))).toBe(false)
    expect(await sevenZipEntries(zip)).toEqual([
      { name: 'p30/Rondônia.aprx', size: 3, directory: false },
      { name: 'commondata/a.gdb/gdb', size: 2, directory: false },
      { name: 'p30/Index', size: 0, directory: true },
    ])
  })
  it('unpacks LZMA, many files in one block', async () => {
    const files = [
      { name: 'a.txt', data: lines.slice(0, 5000) },
      { name: 'none.txt', data: new Uint8Array() },
      { name: 'b.txt', data: lines.slice(5000) },
    ]
    expect(await read(writeSevenZip([{ packed: unbase64(packed.lzma), coders: [lzma], files }]))).toEqual(
      files.map((f) => [f.name, f.data]),
    )
  })
  it('unpacks LZMA2 with other settings, and its stored pieces', async () => {
    const piece = Uint8Array.from([
      1,
      noise.length >> 8 ? (noise.length - 1) >> 8 : 0,
      (noise.length - 1) & 255,
      ...noise,
      0,
    ])
    const out = await read(
      writeSevenZip([
        { packed: unbase64(packed.lzma2), coders: [lzma2], files: [{ name: 'mixed', data: mixed }] },
        { packed: piece, coders: [lzma2], files: [{ name: 'noise', data: noise }] },
      ]),
    )
    expect(out).toEqual([['mixed', mixed], ['noise', noise]]) // prettier-ignore
  })
  it('undoes the filters for programs and for steps', async () => {
    const out = await read(
      writeSevenZip([
        {
          packed: unbase64(packed.x86),
          coders: [{ method: [3, 3, 1, 3] }, lzma2],
          files: [{ name: 'a.exe', data: program }],
        },
        {
          packed: unbase64(packed.delta),
          coders: [{ method: [3], properties: [1] }, lzma2],
          files: [{ name: 'b.wav', data: steps }],
        },
      ]),
    )
    expect(out).toEqual([['a.exe', program], ['b.wav', steps]]) // prettier-ignore
  })
  it('unpacks Deflate', async () => {
    const deflated = new Uint8Array(await new Response(new Blob([lines]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()) // prettier-ignore
    const block: Block = { packed: deflated, coders: [{ method: [4, 1, 8] }], files: [{ name: 'a', data: lines }] }
    expect(await read(writeSevenZip([block]))).toEqual([['a', lines]])
  })
  it('unpacks only what is wanted, with its progress', async () => {
    const files = [
      { name: 'a.txt', data: lines.slice(0, 5000) },
      { name: 'b.txt', data: lines.slice(5000) },
    ]
    const seen: [number, number][] = []
    const zip = writeSevenZip([{ packed: unbase64(packed.lzma), coders: [lzma], files }])
    const out = await read(zip, {
      wanted: (name) => name === 'a.txt',
      onProgress: (done, total) => seen.push([done, total]),
    })
    expect(out).toEqual([['a.txt', files[0].data]])
    expect(seen[seen.length - 1]).toEqual([5000, 5000])
  })
  it('stops when asked to', async () => {
    const stop = new AbortController()
    stop.abort()
    await expect(unpackSevenZip(writeSevenZip([stored({ a: 'a' })]), { signal: stop.signal })).rejects.toThrow(/abort/i)
  })

  it('says when a file inside is damaged', async () => {
    const block = stored({ 'a.txt': 'as it was' })
    block.packed[3] ^= 1
    await expect(unpackSevenZip(writeSevenZip([block]))).rejects.toThrow('a.txt is damaged')
  })
  it('never hangs or gives wrong data for a broken stream', async () => {
    const good = unbase64(packed.lzma)
    for (let i = 0; i < good.length; i += 97) {
      const bad = good.slice()
      bad[i] ^= 0x55
      const zip = writeSevenZip([{ packed: bad, coders: [lzma], files: [{ name: 'a', data: lines }] }])
      await expect(unpackSevenZip(zip)).rejects.toThrow(/damaged/)
    }
  })
  it('says when the archive is cut short or its list is changed', async () => {
    const zip = writeSevenZip([stored({ a: 'a file' })])
    await expect(sevenZipEntries(zip.slice(0, zip.size - 3))).rejects.toThrow('cut short')
    const changed = new Uint8Array(await zip.arrayBuffer())
    changed[changed.length - 5] ^= 1
    await expect(sevenZipEntries(new Blob([changed]))).rejects.toThrow('damaged')
    await expect(sevenZipEntries(new Blob(['something else']))).rejects.toThrow('not a 7z file')
  })
  it('names what it cannot unpack', async () => {
    const one = (method: number[]) => writeSevenZip([{ ...stored({ a: 'a' }), coders: [{ method }] }])
    await expect(unpackSevenZip(one([6, 0xf1, 7, 1]))).rejects.toThrow('protected by a password')
    await expect(unpackSevenZip(one([3, 4, 1]))).rejects.toThrow('PPMd')
  })
  it('refuses paths outside the archive and sizes past the limits', async () => {
    for (const name of ['../up.txt', 'a/../../b', '/etc/a', 'C:\\a', '..\\a'])
      await expect(sevenZipEntries(writeSevenZip([stored({ [name]: 'x' })]))).rejects.toThrow('outside its own folder')
    const zip = writeSevenZip([stored({ a: '0123456789', b: '1' })])
    await expect(sevenZipEntries(zip, { bytes: 10 })).rejects.toThrow('more than can be opened')
    await expect(sevenZipEntries(zip, { files: 1 })).rejects.toThrow('2 files, more than')
  })
})
