import { check, features, param, tool } from './shared.js'
import type { SystemTool, ToolChoice } from './types.js'

/**
 * As `topologyRules` in the editing module names them. They are written out so that a list of tools does not bring the
 * geometry with it; a test keeps the two alike.
 */
const rules =
  `Must Not Have Gaps (Area)|Must Not Overlap (Area)|Must Be Covered By Feature Class Of (Area-Area)|Must Cover Each Other (Area-Area)
Must Be Covered By (Area-Area)|Must Not Overlap With (Area-Area)|Must Be Covered By Boundary Of (Line-Area)|Must Be Covered By Boundary Of (Point-Area)
Must Be Properly Inside (Point-Area)|Must Not Overlap (Line)|Must Not Intersect (Line)|Must Not Have Dangles (Line)|Must Not Have Pseudo-Nodes (Line)
Must Be Covered By Feature Class Of (Line-Line)|Must Not Overlap With (Line-Line)|Must Be Covered By (Point-Line)|Must Be Covered By Endpoint Of (Point-Line)
Boundary Must Be Covered By (Area-Line)|Boundary Must Be Covered By Boundary Of (Area-Area)|Must Not Self-Overlap (Line)|Must Not Self-Intersect (Line)
Must Not Intersect Or Touch Interior (Line)|Endpoint Must Be Covered By (Line-Point)|Contains Point (Area-Point)|Must Be Single Part (Line)
Must Coincide With (Point-Point)|Must Be Disjoint (Point)|Must Not Intersect With (Line-Line)|Must Not Intersect or Touch Interior With (Line-Line)
Must Be Inside (Line-Area)|Contains One Point (Area-Point)`.split(/[|\n]/)
const ofTwo = rules.filter((rule) => rule.includes('-') && /\(\w+-\w+\)$/.test(rule))
const topology = () => param('in_topology', 'Input Topology', 'Topology Layer', 'The topology to work on.')

/**
 * Data Management tools for the rules of a geodatabase. `checkTopology` of the editing module does the work of a
 * topology; attribute rules are the host's own.
 */
export const topologyTools: SystemTool[] = [
  tool(
    'management.CreateTopology',
    'Create Topology',
    'Topology',
    'Makes a topology, empty until feature classes and rules are added to it.',
    [
      param('in_dataset', 'Input Feature Dataset', 'Workspace', 'Where the topology goes.'),
      param('out_name', 'Output Topology', 'String', 'The name of the new topology.'),
      param(
        'in_cluster_tolerance',
        'Cluster Tolerance',
        'Double',
        'How close corners have to be to count as one place, in the units of the coordinates. Empty for a millimetre.',
        { optional: true },
      ),
    ],
    [],
  ),
  tool(
    'management.AddFeatureClassToTopology',
    'Add Feature Class To Topology',
    'Topology',
    'Lets a feature class take part in a topology.',
    [
      topology(),
      features('in_featureclass', 'Input Feature class', 'The feature class to add.'),
      param('xy_rank', 'XY Rank', 'Long', 'How exact its places are, from 1, the best, to 50.', { default: '1' }),
      param('z_rank', 'Z Rank', 'Long', 'How exact its heights are, from 1, the best, to 50.', { default: '1' }),
    ],
    [],
  ),
  tool(
    'management.AddRuleToTopology',
    'Add Rule To Topology',
    'Topology',
    'Adds a rule that the features of a topology have to follow.',
    [
      topology(),
      param('rule_type', 'Rule Type', 'String', 'What has to hold. In brackets is what the feature classes are.', {
        choices: rules.map((label): ToolChoice => ({ value: label, label })),
      }),
      features('in_featureclass', 'Input Feature Class', 'The feature class that has to follow the rule.'),
      param('subtype', 'Input Subtype', 'Subtype', 'Only features of this subtype. Empty for all.', {
        optional: true,
        from: ['in_featureclass'],
      }),
      features('in_featureclass2', 'Destination Feature Class', 'The feature class it is compared with.', {
        when: { name: 'rule_type', is: ofTwo },
      }),
      param('subtype2', 'Destination Subtype', 'Subtype', 'Only features of this subtype. Empty for all.', {
        optional: true,
        from: ['in_featureclass2'],
        when: { name: 'rule_type', is: ofTwo },
      }),
    ],
    [],
  ),
  tool(
    'management.ValidateTopology',
    'Validate Topology',
    'Topology',
    'Finds where features break the rules of a topology.',
    [
      topology(),
      check(
        'visible_extent',
        'Use extent environment',
        ['Visible_Extent', 'Full_Extent'],
        false,
        'Looks only at the part of the map that is in view.',
      ),
    ],
    [],
  ),
  tool(
    'management.EvaluateRules',
    'Evaluate Rules',
    'Attribute Rules',
    'Finds the features that break the validation rules of their layers.',
    [
      param('in_workspace', 'Input Workspace', 'Workspace', 'The geodatabase whose rules are evaluated.'),
      param('evaluation_types', 'Evaluation Types', 'String', 'Which rules to evaluate.', {
        multiple: true,
        choices: [
          {
            value: 'CALCULATION_RULES',
            label: 'Calculation rules',
            missing: 'Batch calculation rules are not evaluated here',
          },
          { value: 'VALIDATION_RULES', label: 'Validation rules' },
        ],
      }),
      param('extent', 'Extent', 'Extent', 'Only features that touch this rectangle. Left empty, all of them.', {
        optional: true,
      }),
      check('run_async', 'Async', ['ASYNC', 'SYNC'], true, 'Lets a server work on while you do.', {
        missing: 'Only for the rules of a feature service',
      }),
    ],
    [],
  ),
].map((one) => ({ ...one, host: 'editing' }))
