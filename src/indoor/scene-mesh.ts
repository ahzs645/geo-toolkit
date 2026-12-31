// SPDX-License-Identifier: Apache-2.0
import * as THREE from 'three'
import { createLocalMesh } from '../local-scene.js'
import { indicesPerBlock, type IndoorDrawing } from './geometry.js'

export function createMesh(data: IndoorDrawing) {
  const mesh = createLocalMesh(data)
  const g = mesh.object.geometry
  const blocks: THREE.Box3[] = []
  if (data.bounds && data.bounds.length === 6 * Math.ceil(data.indices.length / indicesPerBlock)) {
    for (let i = 0; i < data.bounds.length; i += 6) {
      const box = new THREE.Box3()
      box.min.fromArray(data.bounds, i)
      box.max.fromArray(data.bounds, i + 3)
      blocks.push(box.expandByScalar(0.01))
    }
  }
  const frustum = new THREE.Frustum()
  const matrix = new THREE.Matrix4()
  // Submit adjacent visible blocks as one draw, without copying indices.
  // Clip both ends against the chosen theatre mode, even inside one block.
  function submit(start: number, end: number) {
    if (start >= end) return
    if (!blocks.length) {
      g.addGroup(start, end - start)
      return
    }
    let run = -1
    for (let i = Math.floor(start / indicesPerBlock); i * indicesPerBlock < end; i++) {
      const offset = i * indicesPerBlock
      if (frustum.intersectsBox(blocks[i])) {
        if (run < 0) run = Math.max(start, offset)
      } else if (run >= 0) {
        g.addGroup(run, offset - run)
        run = -1
      }
    }
    if (run >= 0) g.addGroup(run, end - run)
  }
  function prepare(camera: THREE.Camera, steps: boolean) {
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    g.clearGroups()
    if (steps && data.solidEnd < data.indices.length) {
      submit(0, data.common)
      submit(data.solidEnd, data.indices.length)
    } else submit(0, data.solidEnd)
  }

  g.clearGroups()
  g.addGroup(0, data.solidEnd)
  return { ...mesh, labels: data.labels, prepare }
}
