/** The data types a parameter of a script tool can have, by the names ArcGIS Pro shows and keeps. */
export const parameterTypes: readonly { type: string; label: string }[] = [
  ['GPType', 'Any Value'],
  ['GPArealUnit', 'Areal Unit'],
  ['GPBoolean', 'Boolean'],
  ['GPCoordinateSystem', 'Coordinate System'],
  ['GPDate', 'Date'],
  ['GPDouble', 'Double'],
  ['GPExtent', 'Extent'],
  ['DEFeatureClass', 'Feature Class'],
  ['DEFeatureDataset', 'Feature Dataset'],
  ['GPFeatureLayer', 'Feature Layer'],
  ['GPFeatureRecordSetLayer', 'Feature Set'],
  ['Field', 'Field'],
  ['DEFile', 'File'],
  ['DEFolder', 'Folder'],
  ['GPLinearUnit', 'Linear Unit'],
  ['GPLong', 'Long'],
  ['GPSANeighborhood', 'Neighborhood'],
  ['DERasterDataset', 'Raster Dataset'],
  ['GPRasterLayer', 'Raster Layer'],
  ['GPRecordSet', 'Record Set'],
  ['GPSARemap', 'Remap'],
  ['DEShapeFile', 'Shapefile'],
  ['GPSpatialReference', 'Spatial Reference'],
  ['GPSQLExpression', 'SQL Expression'],
  ['GPString', 'String'],
  ['GPStringHidden', 'String Hidden'],
  ['DETable', 'Table'],
  ['GPTableView', 'Table View'],
  ['DETextfile', 'Text File'],
  ['DEWorkspace', 'Workspace'],
].map(([type, label]) => ({ type, label }))

/** A parameter's name from its label, as ArcGIS Pro makes it: "Clip Polygons" is Clip_Polygons. */
export function parameterName(label: string, taken: string[] = []) {
  const plain = label.trim().replace(/[^\p{L}\p{N}_]+/gu, '_')
  const name = /^\p{N}/u.test(plain) ? '_' + plain : plain || 'param'
  const used = new Set(taken.map((n) => n.toLowerCase()))
  let own = name
  for (let n = 2; used.has(own.toLowerCase()); n++) own = name + '_' + n
  return own
}
