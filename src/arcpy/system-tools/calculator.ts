/** The names in quotes in a map algebra expression: its rasters, and the expressions on values within it. */
export const rastersIn = (expression: string): string[] => [
  ...new Set([...expression.matchAll(/(["'])(.*?)\1/g)].map((m) => m[2]).filter(Boolean)),
]

/** Something to put into a map algebra expression: an operator, or a tool with a place for its inputs. */
export type CalculatorPart = {
  label: string
  /** What goes into the expression. The cursor belongs at `at`. */
  text: string
  at: number
  tool?: true
}
const operators = (all: string) =>
  all.split(' ').map((text): CalculatorPart => ({ label: text, text, at: text.length }))
/** Tools by name, with the number of inputs they need. */
const functions = (all: string, inputs = 1) =>
  all.split(' ').map((label): CalculatorPart => {
    const text = `${label}(${Array(inputs).fill('').join(', ')})`
    return { label, text, at: label.length + 1, tool: true }
  })
/** The Tools list of the Raster Calculator, under its headings. */
export const calculatorParts: { title: string; items: CalculatorPart[] }[] = [
  { title: 'Operators', items: operators('+ - * / // % ** == != < <= > >= & | ^ ~ ( )') },
  {
    title: 'Conditional',
    items: [...functions('Con', 3), ...functions('Pick SetNull', 2)],
  },
  { title: 'Math', items: functions('Abs Exp Exp10 Exp2 Float Int Ln Log10 Log2 RoundDown RoundUp Square SquareRoot') },
  {
    title: 'Math Trigonometric',
    items: [...functions('ACos ASin ATan'), ...functions('ATan2', 2), ...functions('Cos Sin Tan')],
  },
  { title: 'Math Logical', items: functions('IsNull') },
]
