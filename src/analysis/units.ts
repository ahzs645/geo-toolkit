/** Metres in each linear unit, by the names ArcGIS lists and its Python commands take. */
export const linearUnits = {
  Kilometers: 1000,
  Meters: 1,
  Centimeters: 0.01,
  Miles: 1609.344,
  Yards: 0.9144,
  Feet: 0.3048,
} as const
/** Square metres in each area unit. */
export const areaUnits = {
  'Square kilometers': 1e6, Hectares: 1e4, 'Square meters': 1, 'Square miles': 2589988.110336, Acres: 4046.8564224, 'Square yards': 0.83612736, 'Square feet': 0.09290304,
} as const; // prettier-ignore
export type LinearUnit = keyof typeof linearUnits
export type AreaUnit = keyof typeof areaUnits
export const isLinearUnit = (unit: unknown): unit is LinearUnit =>
  typeof unit === 'string' && Object.keys(linearUnits).includes(unit)
export const isAreaUnit = (unit: unknown): unit is AreaUnit =>
  typeof unit === 'string' && Object.keys(areaUnits).includes(unit)
/** `Square kilometers` as field names and Python write it: `SQUAREKILOMETERS`. */
export const unitKeyword = (unit: string) => unit.replace(/ /g, '').toUpperCase()

/** Whether a layer's coordinates are metres on a plane, or longitude and latitude. */
export type Coordinates = 'metres' | 'degrees'
