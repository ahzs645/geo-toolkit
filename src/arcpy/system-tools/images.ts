import { choices, features, forRasters, forShapes, outTable, param, tool } from './shared.js'
import { outRaster, raster } from './shared-raster.js'
import type { SystemTool, ToolParameter } from './types.js'

const image = raster('in_raster', 'Input raster', 'The image, or the segments that Segment Mean Shift made of it.')
const second = raster(
  'in_additional_raster',
  'Additional input raster',
  'Another raster to learn from beside the image, such as heights, or the image that segments came from.',
  { optional: true },
)
const samples = features(
  'in_training_features',
  'Input training sample file',
  'Shapes on places whose class is known. The field Classvalue has its number, and Classname its name.',
)
const trained = param(
  'out_classifier_definition',
  'Output classifier definition file',
  'File',
  'What was learned, for Classify Raster.',
  { output: true, ending: 'ecd' },
)
const attributes = param(
  'used_attributes',
  'Segment attributes used',
  'String',
  'What to learn of each segment. For an image that is not segmented, the colour alone counts, whatever is left empty.',
  {
    optional: true,
    multiple: true,
    choices: choices(
      'COLOR: Converged color',
      'MEAN: Mean digital number',
      'STD: Standard deviation',
      'COUNT: Count of pixels',
      'COMPACTNESS: Compactness',
      'RECTANGULARITY: Rectangularity',
    ),
  },
)
const amount = (name: string, label: string, value: string, help: string, type: 'Long' | 'Double' = 'Long') =>
  param(name, label, type, help, { optional: true, default: value })
const most = (value: string) =>
  amount(
    'max_samples_per_class',
    'Max number of samples per class',
    value,
    'More cells than this are drawn from at random. With 0, all count.',
  )
const signature = (name: string, optional?: true): ToolParameter =>
  param(name, 'Output signature file', 'File', 'The means and covariances of the classes.', {
    output: true,
    ending: 'gsg',
    ...(optional ? { optional } : {}),
  })
const bands = (name = 'in_raster_bands') =>
  raster(name, 'Input raster bands', 'An image with several bands, or several rasters.', { multiple: true })
const segmentation = 'Segmentation and Classification'
const classData = raster(
  'in_class_data',
  'Input Raster or Feature Class Data',
  'Classes as a raster, or shapes with the field Classvalue.',
  {},
)
const either: ToolParameter = { ...classData, type: 'Raster Layer; Feature Layer' }
const target = param(
  'target_field',
  'Target Field',
  'String',
  'Whether the data is the classification, or what is truly there.',
  { optional: true, default: 'CLASSIFIED', choices: choices('CLASSIFIED: Classified', 'GROUND_TRUTH: Ground truth') },
)
const points = param('out_points', 'Output Accuracy Assessment Points', 'Feature Class', 'The new points.', {
  output: true,
})

/** Image classification: segments, training, classes and how right they are. */
export const imageTools: SystemTool[] = [
  tool(
    'sa.SegmentMeanShift',
    'Segment Mean Shift',
    segmentation,
    'Joins cells next to each other that look alike into segments.',
    [
      raster('in_raster', 'Input raster', 'The image.'),
      outRaster('out_raster_dataset', 'Output raster dataset'),
      amount(
        'spectral_detail',
        'Spectral detail',
        '15.5',
        'From 1 to 20. The higher, the smaller the differences in colour that part two segments.',
        'Double',
      ),
      amount('spatial_detail', 'Spatial detail', '15', 'From 1 to 20. The lower, the smoother the segments.', 'Double'),
      amount(
        'min_segment_size',
        'Minimum segment size in pixels',
        '20',
        'Smaller segments go with the neighbour most like them.',
      ),
      param(
        'band_indexes',
        'Band indexes',
        'String',
        'One to three bands by number: 4 3 2. Otherwise the first three.',
        {
          optional: true,
        },
      ),
      param('max_segment_size', 'Maximum segment size in pixels', 'Long', 'Larger segments are divided.', {
        optional: true,
        missing: 'Segments are not divided here.',
      }),
    ],
    forRasters,
  ),
  tool(
    'sa.TrainMaximumLikelihoodClassifier',
    'Train Maximum Likelihood Classifier',
    segmentation,
    'Learns the mean and the spread of each class from samples.',
    [image, samples, trained, second, attributes],
    forRasters,
    { grids: true },
  ),
  tool(
    'sa.TrainRandomTreesClassifier',
    'Train Random Trees Classifier',
    segmentation,
    'Learns many trees of simple questions from samples. The class most trees give wins.',
    [
      image,
      samples,
      trained,
      second,
      amount('max_num_trees', 'Max number of trees', '50', 'More trees take longer and vary less.'),
      amount('max_tree_depth', 'Max tree depth', '30', 'How many questions one after the other a tree may ask.'),
      most('1000'),
      attributes,
    ],
    forRasters,
    { grids: true },
  ),
  tool(
    'sa.TrainSupportVectorMachineClassifier',
    'Train Support Vector Machine Classifier',
    segmentation,
    'Learns the widest margins between the classes from samples. It needs few of them.',
    [image, samples, trained, second, most('500'), attributes],
    forRasters,
    { grids: true },
  ),
  tool(
    'sa.TrainKNearestNeighborClassifier',
    'Train K-Nearest Neighbor Classifier',
    segmentation,
    'Gives each cell the class that most of the samples like it have.',
    [
      image,
      samples,
      trained,
      second,
      amount('kNN', 'K-Nearest Neighbors', '1', 'How many of the nearest samples vote.'),
      most('1000'),
      attributes,
    ],
    forRasters,
    { grids: true },
  ),
  tool(
    'sa.TrainIsoClusterClassifier',
    'Train ISO Cluster Classifier',
    segmentation,
    'Finds groups of like cells without samples.',
    [
      image,
      param(
        'max_classes',
        'Max Number Of Classes / Clusters',
        'Long',
        'As many groups are looked for, and fewer may stay.',
      ),
      trained,
      second,
      amount('max_iterations', 'Max Number Of Iterations', '20', 'How often the groups are improved.'),
      amount('min_samples_per_cluster', 'Min Number of Samples Per Cluster', '20', 'Smaller groups are given up.'),
      amount('skip_factor', 'Skip Factor', '10', 'Reads the cells of every tenth row and column.'),
      attributes,
      amount(
        'max_merge_per_iter',
        'Max Number of Cluster Merges per Iteration',
        '5',
        'How many like groups may join each time.',
      ),
      amount('max_merge_distance', 'Max Merge Distance', '0.5', 'The higher, the more groups join.', 'Double'),
    ],
    forRasters,
    { grids: true },
  ),
  tool(
    'sa.ClassifyRaster',
    'Classify Raster',
    segmentation,
    'Gives each cell its class by what a classifier has learned.',
    [
      image,
      param(
        'in_classifier_definition',
        'Input classifier definition file',
        'File',
        'What one of the Train tools made. Files of ArcGIS Pro cannot be read.',
        { ending: 'ecd' },
      ),
      outRaster('out_raster_dataset', 'Output classified dataset'),
      second,
    ],
    forRasters,
  ),
  tool(
    'sa.CreateAccuracyAssessmentPoints',
    'Create Accuracy Assessment Points',
    segmentation,
    'Draws random places to check a classification at.',
    [
      either,
      points,
      target,
      amount('num_random_points', 'Number of Random Points', '500', 'In all. Each class has 10 at least.'),
      param('sampling', 'Sampling Strategy', 'String', 'How the points are shared among the classes.', {
        optional: true,
        default: 'STRATIFIED_RANDOM',
        choices: choices(
          'STRATIFIED_RANDOM: Stratified random',
          'EQUALIZED_STRATIFIED_RANDOM: Equalized stratified random',
          'RANDOM: Random',
        ),
      }),
    ],
    forShapes,
    { grids: true },
  ),
  tool(
    'sa.UpdateAccuracyAssessmentPoints',
    'Update Accuracy Assessment Points',
    segmentation,
    'Fills in the other class of the points from a second source.',
    [
      either,
      features('in_points', 'Input Accuracy Assessment Points', 'Points with Classified and GrndTruth.', {
        geometry: ['Point'],
      }),
      points,
      target,
    ],
    forShapes,
    { grids: true },
  ),
  tool(
    'sa.ComputeConfusionMatrix',
    'Compute Confusion Matrix',
    segmentation,
    'Counts how often each class was taken for another, and how good the whole is (kappa).',
    [
      features('in_accuracy_assessment_points', 'Input Accuracy Assessment Points', 'Points with both classes.', {
        geometry: ['Point'],
      }),
      {
        ...outTable('A row for each class, with the shares that are right.'),
        name: 'out_confusion_matrix',
        label: 'Output Confusion Matrix',
      },
    ],
    [],
    { grids: true },
  ),
  tool(
    'sa.IsoClusterUnsupervisedClassification',
    'Iso Cluster Unsupervised Classification',
    'Multivariate',
    'Finds classes in the bands of an image without samples.',
    [
      bands('Input_raster_bands'),
      param('Number_of_classes', 'Number of classes', 'Long', 'As many are looked for, and fewer may stay.'),
      outRaster('Output_classified_raster', 'Output classified raster'),
      amount('Minimum_class_size', 'Minimum class size', '20', 'Cells that a class has to have at least.'),
      amount('Sample_interval', 'Sample interval', '10', 'Reads the cells of every tenth row and column.'),
      signature('Output_signature_file', true),
    ],
    forRasters,
  ),
  tool(
    'sa.IsoCluster',
    'Iso Cluster',
    'Multivariate',
    'Finds groups of like cells and keeps their means and covariances.',
    [
      bands(),
      signature('out_signature_file'),
      param('number_classes', 'Number of classes', 'Long', 'As many are looked for, and fewer may stay.'),
      amount('number_iterations', 'Number of iterations', '20', 'How often the groups are improved.'),
      amount('min_class_size', 'Minimum class size', '20', 'Cells that a class has to have at least.'),
      amount('sample_interval', 'Sample interval', '10', 'Reads the cells of every tenth row and column.'),
    ],
    forRasters,
    { grids: true },
  ),
  tool(
    'sa.CreateSignatures',
    'Create Signatures',
    'Multivariate',
    'Works out the mean and covariance of each class from samples.',
    [
      bands(),
      param(
        'in_samples',
        'Input raster or feature sample data',
        'Raster Layer; Feature Layer',
        'Places whose class is known.',
      ),
      signature('out_signature_file'),
      param('compute_covariance', 'Compute covariance matrices', 'Boolean', 'Works out how the bands vary together.', {
        optional: true,
        default: 'true',
        keywords: ['COVARIANCE', 'MEAN_ONLY'],
        missing: 'The covariances are always worked out here.',
      }),
      param('sample_field', 'Sample field', 'Field', 'What names the class of a sample.', {
        optional: true,
        from: ['in_samples'],
      }),
    ],
    forRasters,
    { grids: true },
  ),
  tool(
    'sa.MLClassify',
    'Maximum Likelihood Classification',
    'Multivariate',
    'Gives each cell the class it most likely belongs to, by a signature file.',
    [
      bands(),
      param('in_signature_file', 'Input signature file', 'File', 'The means and covariances of the classes.', {
        ending: 'gsg',
      }),
      outRaster('out_classified_raster', 'Output classified raster'),
      param(
        'reject_fraction',
        'Reject fraction',
        'Double',
        'Cells further from their class than this share of it stay without a value.',
        { optional: true, default: '0.0' },
      ),
      param(
        'a_priori_probabilities',
        'A priori probability weighting',
        'String',
        'How likely each class is beforehand.',
        {
          optional: true,
          default: 'EQUAL',
          choices: choices(
            'EQUAL: Equal probability weighting',
            'SAMPLE: Sample size proportional weighting',
            'FILE: File weighting !Files of probabilities cannot be read.',
          ),
        },
      ),
      param('in_a_priori_file', 'Input a priori probability file', 'File', 'How likely each class is.', {
        optional: true,
        missing: 'Files of probabilities cannot be read.',
      }),
      param(
        'out_confidence_raster',
        'Output confidence raster',
        'Raster Dataset',
        'How sure each cell is: 1 is the surest, 14 the least.',
        { output: true, optional: true },
      ),
    ],
    forRasters,
    { page: 'maximum-likelihood-classification' },
  ),
]
