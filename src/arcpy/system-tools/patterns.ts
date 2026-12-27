import { choices, features, forShapes, outFeatures, param, tool } from './shared.js'
import type { SystemTool } from './types.js'

const input = features(
  'Input_Feature_Class',
  'Input Feature Class',
  'The features. Lines and polygons count by their centers.',
)
const field = (name: string, label: string, help: string, numbers = true) =>
  param(name, label, 'Field', help, { optional: true, from: ['Input_Feature_Class'], ...(numbers ? { numbers } : {}) })
const weight = field('Weight_Field', 'Weight Field', 'How much each feature counts. Without it, all count alike.')
const cases = field('Case_Field', 'Case Field', 'Works it out for each value of this field.', false)
const size = (name: string, label: string, shape: string, about: string) =>
  param(name, label, 'String', `The size of the ${shape}. ${about}`, {
    default: '1_STANDARD_DEVIATION',
    choices: choices(
      '1_STANDARD_DEVIATION: 1 standard deviation',
      '2_STANDARD_DEVIATIONS: 2 standard deviations',
      '3_STANDARD_DEVIATIONS: 3 standard deviations',
    ),
  })
const measuring = 'Measuring Geographic Distributions'
const timely = 'Groups in time are not worked out here.'

/** Spatial Statistics tools on where features are. */
export const patternTools: SystemTool[] = [
  tool(
    'stats.MeanCenter',
    'Mean Center',
    measuring,
    'Finds the middle of features: the average of where they are.',
    [
      input,
      outFeatures('Output_Feature_Class', 'Output Feature Class', 'The new points.'),
      weight,
      cases,
      field('Dimension_Field', 'Dimension Field', 'A field whose average the output gets too.'),
    ],
    forShapes,
  ),
  tool(
    'stats.StandardDistance',
    'Standard Distance',
    measuring,
    'Draws a circle round the middle of features, the wider the more they are spread out.',
    [
      input,
      outFeatures(
        'Output_Standard_Distance_Feature_Class',
        'Output Standard Distance Feature Class',
        'The new circles.',
      ),
      size(
        'Circle_Size',
        'Circle Size',
        'circles',
        'One holds about 63 percent of features that are thickest in the middle.',
      ),
      weight,
      cases,
    ],
    forShapes,
  ),
  tool(
    'stats.DirectionalDistribution',
    'Directional Distribution (Standard Deviational Ellipse)',
    measuring,
    'Draws an ellipse round the middle of features that shows how far they spread and in which direction.',
    [
      input,
      outFeatures('Output_Ellipse_Feature_Class', 'Output Ellipse Feature Class', 'The new ellipses.'),
      size(
        'Ellipse_Size',
        'Ellipse Size',
        'ellipses',
        'They hold about 68, 95 and 99 percent of features that are thickest in the middle.',
      ),
      weight,
      cases,
    ],
    forShapes,
    { page: 'directional-distribution' },
  ),
  tool(
    'stats.DensityBasedClustering',
    'Density-based Clustering',
    'Mapping Clusters',
    'Finds groups of points that lie close together, and points that belong to none.',
    [
      features('in_features', 'Input Point Features', 'The points.', { geometry: ['Point'] }),
      outFeatures(
        'output_features',
        'Output Features',
        'The new points, with the group of each in CLUSTER_ID: -1 for none.',
      ),
      param(
        'cluster_method',
        'Clustering Method',
        'String',
        'By one distance for all groups, or by one that fits each.',
        {
          default: 'DBSCAN',
          choices: choices(
            'DBSCAN: Defined distance (DBSCAN)',
            'HDBSCAN: Self-adjusting (HDBSCAN)',
            'OPTICS: Multi-scale (OPTICS) !DBSCAN and HDBSCAN run here.',
          ),
        },
      ),
      param('min_features_cluster', 'Minimum Features per Cluster', 'Long', 'The fewest points that make a group.'),
      param(
        'search_distance',
        'Search Distance',
        'Linear Unit',
        'How near a point needs its neighbors. Without it, the farthest that any point has to go for them, but for the highest 1 percent.',
        { optional: true, when: { name: 'cluster_method', is: ['DBSCAN'] } },
      ),
      param('cluster_sensitivity', 'Cluster Sensitivity', 'Long', 'How readily OPTICS splits groups.', {
        optional: true,
        missing: 'It belongs to OPTICS.',
        when: { name: 'cluster_method', is: ['OPTICS'] },
      }),
      param('time_field', 'Time Field', 'Field', 'The date of each point, to find groups in time too.', {
        optional: true,
        from: ['in_features'],
        missing: timely,
      }),
      param('search_time_interval', 'Search Time Interval', 'String', 'How near in time.', {
        optional: true,
        missing: timely,
      }),
    ],
    forShapes,
    { page: 'densitybasedclustering', grids: true },
  ),
  tool(
    'stats.CollectEvents',
    'Collect Events',
    'Utilities',
    'Makes one point where several lie, with how many there were in ICOUNT.',
    [
      features('Input_Incident_Features', 'Input Incident Features', 'The events, one point each.'),
      outFeatures('Output_Weighted_Point_Feature_Class', 'Output Weighted Point Feature Class', 'The new points.'),
    ],
    forShapes,
  ),
]
