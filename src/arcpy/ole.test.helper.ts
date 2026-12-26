/** Writes what the .tbx reader needs of an OLE compound file, for toolboxes made up by the tests. */
export const u32 = (...values: number[]) => Buffer.from(Uint32Array.from(values).buffer)
export const utf16 = (text: string) => Buffer.from(text + '\0', 'utf16le')
export const text = (value: string) => (value ? Buffer.concat([u32(value.length), utf16(value)]) : u32(0))
export const hex = (value: string) => Buffer.from(value, 'hex')
/** A parameter of a tool, as its stream holds it. */
export const parameter = (
  name: string,
  label: string,
  types: string[],
  { output = 0, optional = 0, multiple = false, choices = [] as string[] } = {},
) =>
  Buffer.concat([
    hex('126fd031003ff847a6573a2e4ea85fe20700'),
    text(name),
    text(label),
    u32(output),
    ...(multiple ? [hex('7033de358e67fb409b7effaf08224b990100')] : []),
    ...types.flatMap((t) => [
      hex('2ab00c96af8c2b44acf76b6256fc19f902000300'),
      text(t),
      text(t),
      hex('a17fff782ffbd11194a2080009eebecb010001'),
      Buffer.alloc(20),
    ]),
    u32(optional, 0),
    ...(choices.length
      ? [
          hex('71081ea10766d44b87d035e0189aee590100'),
          u32(choices.length),
          ...choices.flatMap((c) => [u32(utf16(c).length), utf16(c)]),
        ]
      : []),
  ])
/** A step of a model, by the number of its tool. A tool that stood before is only its number. */
export const step = (number: number, name?: string, label = '') =>
  Buffer.concat([
    hex('8223e317638d3844bbafd3c3a66918b0'),
    u32(number),
    ...(name ? [hex('0300'), text(name), text(label)] : []),
  ])
/** What a model runs, as its stream holds it: objects by a class ID and a number, whole at the first mention and only named after that. */
export type Cell = { kind: 'text' | 'field' | 'odd'; text: string }
type Value =
  | string
  | { list: Cell[] }
  | { rows: Cell[][] }
  | { distance: number; unit: number }
  | { odd: true }
  | { maps: [name: string, from: string][] }
  | { info: [name: string, seen: boolean][] }
  | { constant: number }
  | { around: [shape: number, wide: number, high: number] }
  | { algebra: string }
  | { joined: string[] }
  | { weights: [variable: string, weight: number][] }
  | { remap: [text: string, value: number][]; empty?: number }
  | { large: [low: number, high: number] }
  | { factor: number[] }
  | undefined
export type ModelStep = {
  label: string
  tool: string
  box: string
  ports: [name: string, label: string, from: { variable: string } | { value: Value }, out?: boolean][]
  after?: string[]
}
export function modelSteps(variables: [label: string, value?: Value][], steps: ModelStep[]) {
  let last = 0
  const object = (id: string, ...content: Buffer[]) => Buffer.concat([hex(id), u32(last++), ...content])
  const double = (v: number) => Buffer.from(Float64Array.of(v).buffer)
  const number = (v: number) => object('74454c376e5d774d9a675489c6bbe932', hex('010001000000'), double(v))
  // A list whose rows can be of several types. Its values only name the types by the number they have in the parameter.
  const MIXED = 'e674af49056a7449bc0bd44fe8c35fdf'
  const CHOICE = hex('5f906f616d75c146a5e9a77076c8c740')
  let choice = 0
  const mixed = () => {
    choice = last++
    return [
      object('7033de358e67fb409b7effaf08224b99', hex('0100')),
      object(MIXED, hex('0200'), CHOICE, u32(choice), hex('0100'), u32(1)),
      ...type('GPRasterLayer'),
    ]
  }
  const sized = (v: string) => Buffer.concat([u32(utf16(v).length), utf16(v)])
  const type = (name: string) => [
    object('2ab00c96af8c2b44acf76b6256fc19f9', hex('02000300'), text(name), text(name), text(name), text('Data Type')),
    object('a17fff782ffbd11194a2080009eebecb', Buffer.alloc(23)),
  ]
  const cell = ({ kind, text: v }: Cell) =>
    kind === 'field'
      ? object(
          '34754ff9df9fd011bec700805f7c4268',
          hex('02000100ffff'),
          sized(v),
          hex('01'),
          sized(v),
          hex('01'),
          sized(v),
          sized(v),
          Buffer.alloc(53),
        )
      : object(
          kind === 'odd' ? '00112233445566778899aabbccddeeff' : '3385346a67b6054aabb00024110d17f0',
          hex('010001000000'),
          sized(v),
        )
  const valued = (v: Value) => {
    if (v === undefined) return [Buffer.alloc(20)]
    if (typeof v === 'string') return [cell({ kind: 'text', text: v })]
    if ('odd' in v) return [cell({ kind: 'odd', text: 'x' })]
    if ('distance' in v)
      return [object('c7e52d84fb80414c862169dead3cc024', hex('010001000000'), double(v.distance), u32(v.unit))]
    if ('info' in v)
      return [
        object(
          'd75cce2e6785c744a6a3c86faf2b5550',
          hex('02000100ffff'),
          u32(v.info.length),
          ...v.info.map(([name, seen], i) =>
            Buffer.concat([
              u32(i),
              text(name),
              text(name),
              u32(0),
              hex(seen ? 'ffff' : '0000'),
              text(name),
              u32(0, 0),
              hex('ffffffffffffffff'),
            ]),
          ),
        ),
      ]
    if ('constant' in v)
      return [
        object(
          '938ea5ff9a055f43af2b5a348a882c29',
          u32(0x10002, 1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0x10000, 0x50000),
          double(v.constant),
        ),
      ]
    if ('around' in v)
      return [
        object(
          'f735a46f46902b4886cc089e1682ea3f',
          hex('02000100ffff'),
          u32(1, v.around[0], 2),
          double(v.around[1]),
          double(v.around[2]),
        ),
      ]
    if ('algebra' in v) return [object('44beeaac4c325b45b635c8764fdb0029', hex('020001000000'), text(v.algebra))]
    if ('joined' in v)
      return [
        object('94bc346ab2061b48b1046663c4a344ef', hex('010001000000')),
        object(MIXED, hex('0200'), CHOICE, u32(choice)),
        u32(v.joined.length),
        ...v.joined.map(named),
      ]
    if ('weights' in v)
      return [
        object('99b61d1f5cd0504cb951b7969e0397e3', hex('01000100ffff'), u32(v.weights.length)),
        ...v.weights.flatMap(([name, weight]) => [named(name), cell({ kind: 'field', text: 'VALUE' }), number(weight)]),
      ]
    if ('remap' in v) {
      const plain = (words: string) => Buffer.concat([u32(words.length), Buffer.from(words, 'latin1')])
      return [
        object(
          'a9d002f432f06a47bcbbd48cf041c24e',
          hex('070001000000'),
          u32(2, v.remap.length),
          hex(v.empty === undefined ? '0000' : 'ffff'),
          u32(v.empty ?? 0),
          ...v.remap.flatMap(([old, now]) => [plain(old), u32(now), plain('ValueToValue')]),
          Buffer.alloc(14),
        ),
      ]
    }
    if ('large' in v) {
      const beyond = () => [
        hex('01'),
        object('5eff825b1531e440bac8e62105ca2811', hex('01000100ffff'), Buffer.alloc(16)),
        hex('01'),
      ]
      return [
        object('3fb22fd50fc4334e8bd70784221df5ee', hex('010001000000')),
        cell({ kind: 'text', text: 'MSLARGE' }),
        ...v.large.flatMap((end) => [number(end), ...beyond()]),
        number(1),
        number(1),
        hex('0101'),
      ]
    }
    if ('factor' in v) {
      const [outer, inner] =
        v.factor.length === 3
          ? ['107d12a28d810b44bd0efa76cf75c35b', 'ccfe4e1d5cb8b94eb09bcef8c225b5a3']
          : ['2370d274e749ee4cb769074615e809bd', 'bcfbda9f91a4d7439d41d288bba568e1']
      return [object(outer, hex('010001000000')), object(inner, hex('010001000000'), ...v.factor.map(double))]
    }
    if ('maps' in v) {
      // Whole numbers of four bytes, each made by the first value of one field of one table.
      const field = (name: string) =>
        object(
          '34754ff9df9fd011bec700805f7c4268',
          hex('02000100ffff'),
          sized(name),
          hex('01'),
          sized(name),
          hex('01'),
          sized(name),
          sized(name),
          hex('000100'),
          u32(1, 4, 0, 0),
          hex('00010100'),
          Buffer.alloc(33),
        )
      const table = last++
      const place = (i: number) =>
        Buffer.concat([
          hex('407fbb00513e6448a66c7f0c8ee9a842'),
          u32(table),
          i
            ? Buffer.alloc(0)
            : Buffer.concat([hex('010002000200020001000000'), sized('C:\\Trees\\work.gdb\\older'), Buffer.alloc(40)]),
        ])
      return [
        object(
          'b92d27d93cf084448fd28a5047b2cbb6',
          hex('02000100ffff'),
          u32(v.maps.length),
          ...v.maps.flatMap(([name, from], i) => [
            object('a743cfde8a57ca48bca24b11148e2009', hex('0200'), u32(8), sized('')),
            field(name),
            u32(1),
            field(from),
            place(i),
            hex('ffffffffffffffff'),
          ]),
        ),
      ]
    }
    const rows = 'list' in v ? v.list.map((c) => [c]) : v.rows
    const head =
      'list' in v
        ? [hex('94bc346ab2061b48b1046663c4a344ef'), u32(last++), hex('010001000000')]
        : [hex('cda0a7988232cd4490b74f39cdb85b84'), u32(last++), hex('010001000000'), u32(rows[0].length)]
    return [...head, ...rows[0].flatMap(() => type('GPString')), u32(rows.length), ...rows.flat().map(cell)]
  }
  const VARIABLE = '87f3653a321e2e459201a3d104868d06'
  const numbers = new Map<string, number>()
  const variable = (label: string, value: Value, element: number) => {
    const own = last++
    if (element) numbers.set(label, own)
    const messages = element ? object('7c95596dd2ea1b49963c2c41feb79c2f', hex('0300'), u32(0, 0)) : Buffer.alloc(20)
    return Buffer.concat([
      hex(VARIABLE),
      u32(own),
      hex('0a000300'),
      u32(element),
      text(label),
      Buffer.alloc(6),
      messages,
      ...valued(value),
      ...type('GPString'),
    ])
  }
  const named = (label: string) => Buffer.concat([hex(VARIABLE), u32(numbers.get(label)!)])
  const end = (after: string[]) =>
    object('972baf2a81839b46a2a7fbd19ae43688', Buffer.alloc(42), u32(after.length), ...after.map(named))
  const parts = variables.map(([label, value], i) => variable(label, value, i + 2))
  const tools = new Map<string, Buffer[]>()
  for (const [i, s] of steps.entries()) {
    parts.push(
      object('8c67da3a4d037c49b8937ed9e40ca9d0', hex('04000300'), u32(100 + i), text(s.label), Buffer.alloc(6)),
    )
    // A tool that an earlier step runs as well is only its number.
    const known = tools.get(s.tool)
    const tool = known ?? [
      object('8223e317638d3844bbafd3c3a66918b0', hex('0300'), text(s.tool), text(s.label), text(''), text(''), u32(1)),
      object(
        s.box === 'Model Tools' ? 'e36f1edafa786049a8f4e3120dff9dfb' : 'b2def8fd91eb9d47a410854ba8ef6349',
        hex('0300'),
        text(s.box),
      ),
    ]
    tools.set(s.tool, tool)
    parts.push(...(known ? [known[0].subarray(0, 20)] : tool), u32(s.ports.length))
    for (const [name, label, from, out] of s.ports)
      parts.push(
        Buffer.concat([
          object('4974bf9aef72124fa5475eda6161b52d', hex('01000700'), text(name), text(label), u32(out ? 1 : 0)),
          ...(name === 'in_data'
            ? mixed()
            : /raster/.test(name)
              ? [...type('GPRasterLayer'), ...(/constant/.test(name) ? type('GPRasterFormulated') : [])]
              : type(/^(in|out)_(table|features|feature_class)$/.test(name) ? 'GPFeatureLayer' : 'GPString')),
          'variable' in from ? named(from.variable) : variable('', from.value, 0),
        ]),
      )
    parts.push(end(s.after ?? []))
  }
  return Buffer.concat([...parts, end([])])
}
/** An OLE compound file whose streams are all small enough for its mini stream. */
export function compound(files: Record<string, Buffer>) {
  const END = 0xfffffffe
  const pad = (b: Buffer, size: number, fill = 0) =>
    Buffer.concat([b, Buffer.alloc((size - (b.length % size)) % size, fill)])
  const entry = (name: string, type: number, first: number, size: number) => {
    const e = Buffer.alloc(128)
    utf16(name).copy(e)
    e.writeUInt16LE(name.length * 2 + 2, 64)
    e[66] = type
    e.writeUInt32LE(first, 116)
    e.writeUInt32LE(size, 120)
    return e
  }
  let mini = Buffer.alloc(0)
  const miniFat: number[] = []
  const entries = Object.entries(files).map(([name, data]) => {
    const first = miniFat.length
    mini = Buffer.concat([mini, pad(data, 64)])
    const count = mini.length / 64 - first
    for (let i = 1; i <= count; i++) miniFat.push(i === count ? END : first + i)
    return entry(name, 2, first, data.length)
  })
  mini = pad(mini, 512)
  // Sectors: the sector table, then the directory, the mini table and the mini stream.
  const table = pad(u32(...miniFat), 512, 255)
  const directory = (first: number) => pad(Buffer.concat([entry('Root Entry', 5, first, mini.length), ...entries]), 512)
  const tableAt = 1 + directory(0).length / 512
  const miniAt = tableAt + table.length / 512
  const last = miniAt + mini.length / 512 - 1
  const chain = Array.from({ length: last + 1 }, (_, s) =>
    s === 0 ? 0xfffffffd : [tableAt - 1, miniAt - 1, last].includes(s) ? END : s + 1,
  )
  const header = Buffer.alloc(512, 255)
  Buffer.concat([
    hex('d0cf11e0a1b11ae1'),
    Buffer.alloc(16),
    hex('3e000300feff09000600'),
    Buffer.alloc(10),
    u32(1, 1, 0, 0x10000, tableAt, table.length / 512, END, 0, 0),
  ]).copy(header)
  return Buffer.concat([header, pad(u32(...chain), 512, 255), directory(miniAt), table, mini])
}
