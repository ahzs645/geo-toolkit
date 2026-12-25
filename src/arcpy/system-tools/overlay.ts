import {
  check,
  choices,
  features,
  forOverlays,
  forShapes,
  outFeatures,
  param,
  planar,
  tolerance,
  tool,
} from './shared.js'
import type { SystemTool, ToolParameter } from './types.js'

const attributes = param(
  'join_attributes',
  'Attributes To Join',
  'String',
  'Which fields of the inputs the output gets.',
  {
    optional: true,
    default: 'ALL',
    choices: choices('ALL: All attributes', 'NO_FID: All attributes except feature IDs', 'ONLY_FID: Only feature IDs'),
  },
)
const buffered = [
  features('in_features', 'Input Features', 'The features to draw areas round.'),
  outFeatures(),
  param(
    'buffer_distance_or_field',
    'Distance [value or field]',
    'Linear Unit',
    'How wide, or the field that says so.',
    {
      from: ['in_features'],
    },
  ),
]
const dissolve: ToolParameter[] = [
  param('dissolve_option', 'Dissolve Type', 'String', 'Whether areas that overlap become one.', {
    optional: true,
    default: 'NONE',
    choices: choices(
      'NONE: No Dissolve',
      'ALL: Dissolve all output features into a single feature',
      'LIST: Dissolve features using the listed fields’ unique values or combinations of values',
    ),
  }),
  param('dissolve_field', 'Dissolve Field(s)', 'Field', 'Areas of features with equal values here become one.', {
    optional: true,
    multiple: true,
    from: ['in_features'],
    when: { name: 'dissolve_option', is: ['LIST'] },
  }),
]
const pair = (name: string, label: string, help: string) => [
  features('in_features', 'Input Features', 'The features to work on.'),
  features(name, label, help, { geometry: ['Polygon'] }),
  outFeatures(),
]
/** The overlays and buffers that nearly every analysis starts with. */
export const overlayTools: SystemTool[] = [
  tool(
    'analysis.Clip',
    'Clip',
    'Extract',
    'Keeps what lies inside the clip features.',
    [...pair('clip_features', 'Clip Features', 'The areas to keep.'), tolerance()],
    forShapes,
  ),
  tool(
    'analysis.Erase',
    'Erase',
    'Overlay',
    'Keeps what lies outside the erase features.',
    [...pair('erase_features', 'Erase Features', 'The areas to take out.'), tolerance()],
    forOverlays,
  ),
  tool(
    'analysis.Identity',
    'Identity',
    'Overlay',
    'Cuts features where they meet others, and gives the shared pieces the attributes of both.',
    [
      ...pair('identity_features', 'Identity Features', 'The areas to cut by.'),
      attributes,
      tolerance(),
      check(
        'relationship',
        'Keep relationships',
        ['KEEP_RELATIONSHIPS', 'NO_RELATIONSHIPS'],
        false,
        'For lines, also notes the areas on either side.',
        {
          missing: 'The areas beside a line are not worked out here.',
        },
      ),
    ],
    forOverlays,
  ),
  tool(
    'analysis.Intersect',
    'Intersect',
    'Overlay',
    'Keeps the pieces that all layers share, with the attributes of each.',
    [
      features('in_features', 'Input Features', 'The layers to compare.', { multiple: true }),
      outFeatures(),
      attributes,
      tolerance(),
      param('output_type', 'Output Type', 'String', 'Areas, or only where edges or corners meet.', {
        optional: true,
        default: 'INPUT',
        choices: choices('INPUT: Same as input', 'LINE: Line', 'POINT: Point'),
      }),
    ],
    forOverlays,
  ),
  tool(
    'analysis.Union',
    'Union',
    'Overlay',
    'Keeps every piece of all layers, cut where they meet.',
    [
      features('in_features', 'Input Features', 'The layers to put together.', {
        multiple: true,
        geometry: ['Polygon'],
      }),
      outFeatures(),
      attributes,
      tolerance(),
      check('gaps', 'Gaps Allowed', ['GAPS', 'NO_GAPS'], true, 'Off, holes between the areas become features too.'),
    ],
    forOverlays,
  ),
  tool(
    'analysis.Update',
    'Update',
    'Overlay',
    'Replaces the parts of a layer that another one covers.',
    [
      ...pair('update_features', 'Update Features', 'What takes the place of the input.'),
      check('keep_borders', 'Borders', ['BORDERS', 'NO_BORDERS'], true, 'Keeps the edges of the update features.', {
        missing: 'Their edges are always kept here.',
      }),
      tolerance(),
    ],
    forOverlays,
  ),
  tool(
    'analysis.PairwiseBuffer',
    'Pairwise Buffer',
    'Pairwise Overlay',
    'Draws an area of a set width round each feature, one feature at a time.',
    [
      ...buffered,
      planar(),
      ...dissolve,
      param(
        'max_deviation',
        'Maximum Offset Deviation',
        'Linear Unit',
        'How far a curve may be from the true circle.',
        {
          optional: true,
          missing: 'Curves here have a set number of corners.',
        },
      ),
    ],
    forShapes,
  ),
  tool(
    'analysis.Buffer',
    'Buffer',
    'Proximity',
    'Draws an area of a set width round each feature.',
    [
      ...buffered,
      param('line_side', 'Side Type', 'String', 'On which side of a feature.', {
        optional: true,
        default: 'FULL',
        choices: choices(
          'FULL: Full',
          'LEFT: Left !Lines get both sides here.',
          'RIGHT: Right !Lines get both sides here.',
          'OUTSIDE_ONLY: Exclude the input polygon from buffer',
        ),
      }),
      param('line_end_type', 'End Type', 'String', 'The ends of the area round a line.', {
        optional: true,
        default: 'ROUND',
        choices: choices('ROUND: Round', 'FLAT: Flat'),
      }),
      planar(),
      ...dissolve,
    ],
    forShapes,
  ),
]
