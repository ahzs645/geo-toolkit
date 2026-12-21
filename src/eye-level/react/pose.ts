'use client'

import { useCallback, useRef, useState } from 'react'

import type { EyeLevelPose } from '../controller.js'

/** The pose as React state keeps it: rounded, so a moving camera re-renders a few times a second, not every report. */
export type EyeLevelShownPose = {
  lng: number
  lat: number
  bearing: number
  stationIndex: number
  distanceMeters: number
}
export type UseEyeLevelPoseOptions = {
  /** Decimal places kept of longitude and latitude: 4 is about 10 m. */
  positionDecimals?: number
  /** The shown bearing changes only once the camera has turned this far from it, degrees. */
  bearingGrainDegrees?: number
  /** The shown distance along the line changes only by this much, metres. */
  distanceGrainMeters?: number
}
export type EyeLevelPoseHandle = {
  /** The rounded pose, null before the first report. */
  pose: EyeLevelShownPose | null
  /** Pass to the camera's `onPosition`. Stable while the options are. */
  onPosition: (pose: EyeLevelPose) => void
  /** The last pose reported, unrounded, for code that needs it exactly (a capture at the camera); never render it. */
  readonly poseRef: { readonly current: EyeLevelPose | null }
}

/**
 * Keeps an eye-level camera's pose for React: `onPosition` takes every report (up to ten a second), `pose` changes
 * only when the rounded position, bearing, station or distance does. A raw pose in state re-renders the page on every
 * report.
 */
export function useEyeLevelPose({
  positionDecimals = 4,
  bearingGrainDegrees = 5,
  distanceGrainMeters = 10,
}: UseEyeLevelPoseOptions = {}): EyeLevelPoseHandle {
  const [pose, setPose] = useState<EyeLevelShownPose | null>(null)
  const poseRef = useRef<EyeLevelPose | null>(null)
  const onPosition = useCallback(
    (raw: EyeLevelPose) => {
      poseRef.current = raw
      setPose((current) => roundPose(current, raw, { positionDecimals, bearingGrainDegrees, distanceGrainMeters }))
    },
    [positionDecimals, bearingGrainDegrees, distanceGrainMeters],
  )
  return { pose, onPosition, poseRef }
}

/** The shown pose after a report: the same object when nothing shown has changed. */
export function roundPose(
  current: EyeLevelShownPose | null,
  raw: EyeLevelPose,
  { positionDecimals = 4, bearingGrainDegrees = 5, distanceGrainMeters = 10 }: UseEyeLevelPoseOptions = {},
): EyeLevelShownPose {
  const scale = 10 ** positionDecimals
  const lng = Math.round(raw.lng * scale) / scale,
    lat = Math.round(raw.lat * scale) / scale
  const bearing =
    current && Math.abs(((raw.bearing - current.bearing + 540) % 360) - 180) < bearingGrainDegrees
      ? current.bearing
      : Math.round(raw.bearing)
  const distanceMeters = Math.round(raw.distanceMeters / distanceGrainMeters) * distanceGrainMeters
  if (
    current &&
    current.lng === lng &&
    current.lat === lat &&
    current.bearing === bearing &&
    current.stationIndex === raw.stationIndex &&
    current.distanceMeters === distanceMeters
  )
    return current
  return { lng, lat, bearing, stationIndex: raw.stationIndex, distanceMeters }
}
