/**
 * How the colours of a layer mix with what lies under it. `multiply` to `luminosity` are the modes
 * of the W3C Compositing and Blending specification, as `mix-blend-mode` draws them; the linear,
 * pin and vivid ones are those of image editors and of ArcGIS Pro.
 */
export const LAYER_BLEND_MODES = [
  { id: 'normal', name: 'Normal', group: '' },
  { id: 'screen', name: 'Screen', group: 'Lightening' },
  { id: 'color-dodge', name: 'Color Dodge', group: 'Lightening' },
  { id: 'lighten', name: 'Lighten', group: 'Lightening' },
  { id: 'linear-dodge', name: 'Linear Dodge', group: 'Lightening' },
  { id: 'multiply', name: 'Multiply', group: 'Darkening' },
  { id: 'color-burn', name: 'Color Burn', group: 'Darkening' },
  { id: 'darken', name: 'Darken', group: 'Darkening' },
  { id: 'linear-burn', name: 'Linear Burn', group: 'Darkening' },
  { id: 'difference', name: 'Difference', group: 'Comparison' },
  { id: 'exclusion', name: 'Exclusion', group: 'Comparison' },
  { id: 'overlay', name: 'Overlay', group: 'Divergent' },
  { id: 'hard-light', name: 'Hard Light', group: 'Divergent' },
  { id: 'soft-light', name: 'Soft Light', group: 'Divergent' },
  { id: 'linear-light', name: 'Linear Light', group: 'Divergent' },
  { id: 'pin-light', name: 'Pin Light', group: 'Divergent' },
  { id: 'vivid-light', name: 'Vivid Light', group: 'Divergent' },
  { id: 'luminosity', name: 'Luminosity', group: 'Color combination' },
  { id: 'saturation', name: 'Saturation', group: 'Color combination' },
  { id: 'hue', name: 'Hue', group: 'Color combination' },
  { id: 'color', name: 'Color', group: 'Color combination' },
] as const

export type LayerBlendMode = (typeof LAYER_BLEND_MODES)[number]['id']
export const isLayerBlendMode = (value: unknown): value is LayerBlendMode =>
  LAYER_BLEND_MODES.some((mode) => mode.id === value)

/** The modes that the features of one layer can mix by among themselves (`MapLayerEffect`'s `featureBlend`). */
export const FEATURE_BLEND_MODES = ['normal', 'screen', 'linear-dodge', 'multiply', 'exclusion'] as const
export type FeatureBlendMode = (typeof FEATURE_BLEND_MODES)[number]
export const isFeatureBlendMode = (value: unknown): value is FeatureBlendMode =>
  (FEATURE_BLEND_MODES as readonly unknown[]).includes(value)

type Rgb = readonly [number, number, number]

const dodge = (a: number, b: number) => (a <= 0 ? 0 : b >= 1 ? 1 : Math.min(1, a / (1 - b)))
const burn = (a: number, b: number) => (a >= 1 ? 1 : b <= 0 ? 0 : 1 - Math.min(1, (1 - a) / b))
const hard = (a: number, b: number) => (b <= 0.5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b))
const channel: Partial<Record<LayerBlendMode, (a: number, b: number) => number>> = {
  normal: (_a, b) => b,
  screen: (a, b) => a + b - a * b,
  'color-dodge': dodge,
  lighten: Math.max,
  'linear-dodge': (a, b) => a + b,
  multiply: (a, b) => a * b,
  'color-burn': burn,
  darken: Math.min,
  'linear-burn': (a, b) => a + b - 1,
  difference: (a, b) => Math.abs(a - b),
  exclusion: (a, b) => a + b - 2 * a * b,
  overlay: (a, b) => hard(b, a),
  'hard-light': hard,
  'soft-light': (a, b) =>
    b <= 0.5
      ? a - (1 - 2 * b) * a * (1 - a)
      : a + (2 * b - 1) * ((a <= 0.25 ? ((16 * a - 12) * a + 4) * a : Math.sqrt(a)) - a),
  'linear-light': (a, b) => a + 2 * b - 1,
  'pin-light': (a, b) => (b > 0.5 ? Math.max(a, 2 * b - 1) : Math.min(a, 2 * b)),
  'vivid-light': (a, b) => (b > 0.5 ? dodge(a, 2 * b - 1) : burn(a, 2 * b)),
}
const lum = (c: Rgb) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]
const sat = (c: Rgb) => Math.max(...c) - Math.min(...c)
function setLum(c: Rgb, to: number): Rgb {
  const by = to - lum(c)
  const [low, high] = [Math.min(...c) + by, Math.max(...c) + by]
  return c.map((v) => {
    let x = v + by
    if (low < 0) x = to + ((x - to) * to) / (to - low)
    if (high > 1) x = to + ((x - to) * (1 - to)) / (high - to)
    return x
  }) as unknown as Rgb
}
function setSat(c: Rgb, to: number): Rgb {
  const low = Math.min(...c)
  const span = sat(c)
  return c.map((v) => (span > 0 ? ((v - low) * to) / span : 0)) as unknown as Rgb
}

/** The colour of a layer over an opaque background, both as shares of 1. */
export function blendColors(mode: LayerBlendMode, background: Rgb, layer: Rgb): [number, number, number] {
  const one = channel[mode]
  const mixed = one
    ? background.map((a, i) => one(a, layer[i]))
    : mode === 'luminosity'
      ? setLum(background, lum(layer))
      : mode === 'saturation'
        ? setLum(setSat(background, sat(layer)), lum(background))
        : mode === 'hue'
          ? setLum(setSat(layer, sat(background)), lum(background))
          : setLum(layer, lum(background))
  return mixed.map((v) => Math.min(1, Math.max(0, v))) as [number, number, number]
}

/** The same in GLSL ES 3.00: `vec3 blendColors(int mode, vec3 a, vec3 b)`, the mode by its place in the list. */
export const LAYER_BLEND_GLSL = `
float dodge(float a, float b) { return a <= 0.0 ? 0.0 : b >= 1.0 ? 1.0 : min(1.0, a / (1.0 - b)); }
float burn(float a, float b) { return a >= 1.0 ? 1.0 : b <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - a) / b); }
float hard(float a, float b) { return b <= 0.5 ? 2.0 * a * b : 1.0 - 2.0 * (1.0 - a) * (1.0 - b); }
float soft(float a, float b) {
  if (b <= 0.5) return a - (1.0 - 2.0 * b) * a * (1.0 - a);
  return a + (2.0 * b - 1.0) * ((a <= 0.25 ? ((16.0 * a - 12.0) * a + 4.0) * a : sqrt(a)) - a);
}
float channel(int mode, float a, float b) {
  if (mode == 1) return a + b - a * b;
  if (mode == 2) return dodge(a, b);
  if (mode == 3) return max(a, b);
  if (mode == 4) return a + b;
  if (mode == 5) return a * b;
  if (mode == 6) return burn(a, b);
  if (mode == 7) return min(a, b);
  if (mode == 8) return a + b - 1.0;
  if (mode == 9) return abs(a - b);
  if (mode == 10) return a + b - 2.0 * a * b;
  if (mode == 11) return hard(b, a);
  if (mode == 12) return hard(a, b);
  if (mode == 13) return soft(a, b);
  if (mode == 14) return a + 2.0 * b - 1.0;
  if (mode == 15) return b > 0.5 ? max(a, 2.0 * b - 1.0) : min(a, 2.0 * b);
  if (mode == 16) return b > 0.5 ? dodge(a, 2.0 * b - 1.0) : burn(a, 2.0 * b);
  return b;
}
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
float low(vec3 c) { return min(c.r, min(c.g, c.b)); }
float high(vec3 c) { return max(c.r, max(c.g, c.b)); }
vec3 setLum(vec3 c, float to) {
  c += to - lum(c);
  float n = low(c), x = high(c);
  if (n < 0.0) c = to + (c - to) * to / (to - n);
  if (x > 1.0) c = to + (c - to) * (1.0 - to) / (x - to);
  return c;
}
vec3 setSat(vec3 c, float to) {
  float n = low(c), span = high(c) - n;
  return span > 0.0 ? (c - n) * to / span : vec3(0.0);
}
vec3 blendColors(int mode, vec3 a, vec3 b) {
  vec3 c;
  if (mode == 17) c = setLum(a, lum(b));
  else if (mode == 18) c = setLum(setSat(a, high(b) - low(b)), lum(a));
  else if (mode == 19) c = setLum(setSat(b, high(a) - low(a)), lum(a));
  else if (mode == 20) c = setLum(b, lum(a));
  else c = vec3(channel(mode, a.r, b.r), channel(mode, a.g, b.g), channel(mode, a.b, b.b));
  return clamp(c, 0.0, 1.0);
}`
