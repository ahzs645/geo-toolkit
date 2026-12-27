/**
 * Sums that an add-in does with what is only known when its command is used, such as the zoom of a web map from the
 * scale of the view. A text holds one as `{=(log (/ 591657550.5 scale))}`: an operation with what it works on, numbers and names.
 */
const operations: Record<string, (...n: number[]) => number> = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
  log: (a, base) => (base === undefined ? Math.log(a) : Math.log(a) / Math.log(base)),
  log2: Math.log2,
  log10: Math.log10,
  pow: Math.pow,
  sqrt: Math.sqrt,
  exp: Math.exp,
  abs: Math.abs,
  floor: Math.floor,
  ceiling: Math.ceil,
  truncate: Math.trunc,
  min: Math.min,
  max: Math.max,
  // .NET rounds a half to the even number.
  round: (a, digits = 0) => {
    const by = 10 ** digits
    const low = Math.floor(a * by)
    const over = a * by - low
    return (over > 0.5 || (over === 0.5 && low % 2 !== 0) ? low + 1 : low) / by
  },
}
const has = (of: object, name: string) => Object.prototype.hasOwnProperty.call(of, name)
/** The name here of one of .NET's Math functions. */
export const operationOf = (name: string) => (has(operations, name.toLowerCase()) ? name.toLowerCase() : undefined)
/** Works an operation out when all it takes are numbers, and otherwise writes it down. */
export function operationWith(name: string, args: (number | string)[]): number | string {
  return args.every((each) => typeof each === 'number')
    ? operations[name](...(args as number[]))
    : `(${name} ${args.join(' ')})`
}
function worked(formula: string, values: Record<string, string>): number {
  const words = formula.match(/[()]|[^\s()]+/g) ?? []
  let at = 0
  const next = (): number => {
    const word = words[at++]
    if (word !== '(') return Number(values[word] ?? word)
    const operation = operations[words[at++]]
    const args: number[] = []
    while (at < words.length && words[at] !== ')') args.push(next())
    at++
    return operation ? operation(...args) : NaN
  }
  return next()
}
/** A text of a step with what is known now in the place of `{lat}`, `{value}` and sums. What is not known stays as it is. */
export const fillAddInText = (text: string, values: Record<string, string>) =>
  text
    .replace(/\{=([^{}]*)\}/g, (all, formula: string) => {
      const n = worked(formula, values)
      return Number.isFinite(n) ? String(n) : all
    })
    .replace(/\{(\w+)\}/g, (all, name: string) => (has(values, name) ? values[name] : all))
