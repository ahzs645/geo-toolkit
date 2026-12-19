import * as THREE from 'three'
import type { VegetationInstance } from './vegetation.js'

/** An atlas is a row of equal-size, tightly cropped upright drawings.
 * Each plane faces the camera horizontally while its trunk stays vertical.
 * The caller owns and may share the texture across layers. */
export function createVegetationLayer(points: readonly VegetationInstance[], texture: THREE.Texture, variants: number) {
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
    uniforms: { atlas: { value: texture }, count: { value: variants } },
    side: THREE.DoubleSide,
    vertexShader: `attribute vec3 root;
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
    fragmentShader: `uniform sampler2D atlas;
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
