import { expect, it } from 'vitest'
import { filesOfLasd } from './lasd.js'

const wide = (text: string) =>
  Uint8Array.from(text, (c) => c.charCodeAt(0)).reduce<number[]>((out, b) => [...out, b, 0], [])
const plain = (text: string) => [...text].map((c) => c.charCodeAt(0))

it('finds the files that a LAS dataset lists, however its text is written', () => {
  const one = Uint8Array.from([
    1,
    0,
    0,
    0,
    ...plain('.\\tiles\\bc_092g025.laz'),
    0,
    7,
    ...plain('C:\\Lidar data\\Stand 2 (west).las'),
    0,
    0,
    9,
  ])
  expect(filesOfLasd(one)).toEqual(['bc_092g025.laz', 'Stand 2 (west).las'])
  // At an odd place, and listed twice.
  const two = Uint8Array.from([
    1,
    2,
    3,
    ...wide('D:\\a\\N1.las'),
    0,
    0,
    5,
    5,
    ...wide('D:\\a\\N2.zlas'),
    0,
    0,
    ...wide('d:\\a\\n1.LAS'),
    0,
    0,
  ])
  expect(filesOfLasd(two)).toEqual(['N1.las', 'N2.zlas'])
  expect(filesOfLasd(Uint8Array.from(plain('nothing here.lasd')))).toEqual([])
})
