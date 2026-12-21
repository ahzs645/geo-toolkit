import * as THREE from 'three'
import type { VegetationInstance } from './vegetation.js'

/**
 * A block per variant in row-major order, starting at the image's top left.
 * Columns within each block turn from +Z toward +X. Rows run from the
 * horizon to straight down, both inclusive. Use square tiles centred on
 * a model of unit diameter and height, with the same padding on all sides.
 */
export interface VegetationViews {
  headings: number
  elevations: number
  columns: number
  /** World units across one tile, including transparent padding. */
  span: number
}

// Project the measured height and crown diameter onto screen up. Transform
// the viewing ray into the unit model's space before choosing its elevation.
// At the pole the projected height is the diameter, so the crown stays round.
const directionalVertex = `attribute vec3 root;
  attribute vec4 shape;
  uniform vec4 layoutInfo;
  varying vec2 tileUV, frame;
  varying float shade;
  void main(){
    float diameter=shape.x, height=shape.y;
    float s=modelViewMatrix[1].y, c=modelViewMatrix[1].z;
    float span=layoutInfo.w;
    float extent=length(vec2(height*s,diameter*c));
    float azimuth=atan(-modelViewMatrix[2].x,modelViewMatrix[0].x);
    float elevation=atan(max(0.,diameter*c),max(0.,height*s));
    frame=vec2(fract(azimuth/6.2831853)*layoutInfo.x,
               elevation/1.57079633*(layoutInfo.y-1.));
    vec2 block=vec2(mod(shape.z,layoutInfo.z),floor(shape.z/layoutInfo.z));
    tileUV=block*layoutInfo.xy+vec2(uv.x,1.-uv.y);
    shade=shape.w;
    vec4 p=modelViewMatrix*vec4(root+vec3(0.,height*.5,0.),1.);
    p.xy+=position.xy*vec2(diameter,extent)*span;
    p.z+=position.y*span*s*c*(height*height-diameter*diameter)/extent;
    gl_Position=projectionMatrix*p;
  }`

const directionalFragment = `uniform sampler2D atlas;
  uniform vec4 layoutInfo;
  uniform float count;
  varying vec2 tileUV, frame;
  varying float shade;
  vec4 sampleView(vec2 cell){
    vec2 grid=layoutInfo.xy*vec2(layoutInfo.z,ceil(count/layoutInfo.z));
    cell.x=mod(cell.x,layoutInfo.x);
    cell.y=min(cell.y,layoutInfo.y-1.);
    vec2 uv=(tileUV+cell)/grid;
    vec4 color=texture2D(atlas,vec2(uv.x,1.-uv.y));
    return vec4(color.rgb*color.a,color.a);
  }
  void main(){
    vec2 base=floor(frame), t=fract(frame);
    vec4 a=mix(sampleView(base),sampleView(base+vec2(1.,0.)),t.x);
    vec4 b=mix(sampleView(base+vec2(0.,1.)),sampleView(base+vec2(1.)),t.x);
    vec4 color=mix(a,b,t.y);
    if(color.a<.34) discard;
    gl_FragColor=vec4(mix(color.rgb/color.a,vec3(.02,.11,.12),shade*.53),1.);
  }`

/** The caller owns the texture. Omit views for the original row of tightly
 * cropped, upright drawings. Supply views for an orbitable Y-up scene. */
export function createVegetationLayer(
  points: readonly VegetationInstance[],
  texture: THREE.Texture,
  variants: number,
  views?: VegetationViews,
) {
  if (
    views &&
    (![views.headings, views.elevations, views.columns, variants].every((v) => Number.isInteger(v) && v > 0) ||
      views.elevations < 2 ||
      !Number.isFinite(views.span) ||
      views.span < 1)
  )
    throw new RangeError('Invalid vegetation atlas layout')
  const geometry = new THREE.InstancedBufferGeometry()
  const plane = new THREE.PlaneGeometry(1, 1)
  geometry.setAttribute('position', plane.attributes.position)
  geometry.setAttribute('uv', plane.attributes.uv)
  geometry.setIndex(plane.index)
  geometry.instanceCount = points.length
  const roots = new Float32Array(points.length * 3)
  const sizes = new Float32Array(points.length * 4)
  points.forEach(({ x, y, z, width, height, variant, shaded }, i) => {
    roots.set([x, y, z], i * 3)
    sizes.set([width, height, variant, shaded ? 1 : 0], i * 4)
  })
  geometry.setAttribute('root', new THREE.InstancedBufferAttribute(roots, 3))
  geometry.setAttribute('shape', new THREE.InstancedBufferAttribute(sizes, 4))
  const material = new THREE.ShaderMaterial({
    uniforms: {
      atlas: { value: texture },
      count: { value: variants },
      layoutInfo: {
        value: views ? new THREE.Vector4(views.headings, views.elevations, views.columns, views.span) : null,
      },
    },
    side: THREE.DoubleSide,
    vertexShader: views
      ? directionalVertex
      : `attribute vec3 root;
      attribute vec4 shape;
      uniform float count;
      varying vec2 tex;
      varying float shade;
      void main(){
        tex=vec2((shape.z+uv.x)/count,uv.y);
        shade=shape.w;
        vec4 p=modelViewMatrix*vec4(root+vec3(0.,uv.y*shape.y,0.),1.);
        p.x+=position.x*shape.x;
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader: views
      ? directionalFragment
      : `uniform sampler2D atlas;
      varying vec2 tex;
      varying float shade;
      void main(){
        vec4 color=texture2D(atlas,tex);
        if(color.a<0.35) discard;
        gl_FragColor=vec4(mix(color.rgb,vec3(.02,.11,.12),shade*.53),1.);
      }`,
  })
  const object = new THREE.Mesh(geometry, material)
  object.frustumCulled = false
  return {
    object,
    dispose() {
      object.removeFromParent()
      geometry.dispose()
      material.dispose()
      plane.dispose()
    },
  }
}
