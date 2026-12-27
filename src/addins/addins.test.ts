// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { addInCode, fillAddInText, readableId, readDaml } from './index.js'
import { readClasses } from './csharp.js'

const usings = 'using ArcGIS.Desktop.Framework;\nusing System;\n'
const inside = (body: string) => `${usings}namespace Creek.Tools\n{\n${body}\n}`
const button = (body: string, more = '') =>
  inside(`internal class Go : Button {
  ${more}
  protected override async void OnClick() { ${body} }
}`)
const reads = (body: string, more = '') => addInCode([button(body, more)]).button({ className: 'Creek.Tools.Go' })

describe('readClasses', () => {
  it('reads classes with their members, whatever the text in them', () => {
    const [a, b] = readClasses(
      inside(`
      // class NotMe {
      [Flags] public partial class First<T> : Button where T : new() {
        private const string Name = "a } \\" b"; /* { */
        public string Path => @"C:\\x""y";
        string Said { get; set; } = $"{Name}: {{1}}";
      }
      class Second { void Run() { if (a < b && c > d) return; } }`),
    )
    expect([a.name, b.name]).toEqual(['First', 'Second'])
    expect(a.base).toContain('Button')
  })
  it('throws for a file whose brackets do not match', () => {
    expect(() => readClasses('class A { void B( { }')).toThrow()
    expect(addInCode(['class A { void B( { }']).failed).toBe(1)
  })
})

describe('commands', () => {
  it("runs one of ArcGIS Pro's commands by its id", () => {
    expect(
      reads(`var cmd = FrameworkApplication.GetPlugInWrapper("esri_editing_ShowAttributes") as ICommand;
        if (cmd != null && cmd.CanExecute(null)) cmd.Execute(null);`),
    ).toEqual({ steps: [{ do: 'command', id: 'esri_editing_ShowAttributes' }], unread: [] })
  })
  it('runs and opens a geoprocessing tool with its values', () => {
    const { steps, unread } = reads(`
      string distance = "250 Meters";
      var layer = MapView.Active.Map.GetLayersAsFlattenedList().OfType<FeatureLayer>().FirstOrDefault(l => l.Name == "Creeks");
      var values = Geoprocessing.MakeValueArray(layer, "", distance);
      await Geoprocessing.ExecuteToolAsync("analysis.Buffer", values);
      Geoprocessing.OpenToolDialog("management.AddField", null);`)!
    expect(unread).toEqual([])
    expect(steps).toEqual([
      { do: 'tool', tool: 'analysis.Buffer', values: ['Creeks', '', '250 Meters'], run: true },
      { do: 'tool', tool: 'management.AddField', values: [], run: false },
    ])
  })
  it('reads selections, definition queries, zooms and messages', () => {
    const { steps, unread } = reads(`
      await QueuedTask.Run(() => {
        var creeks = MapView.Active.Map.FindLayers("Creeks").First() as FeatureLayer;
        creeks.Select(new QueryFilter { WhereClause = Module1.Where }, SelectionCombinationMethod.New);
        creeks.SetDefinitionQuery("ORDER > 2");
      });
      await MapView.Active.ZoomToSelectedAsync();
      MessageBox.Show("Done", "Creeks");`, 'static class Module1 { public const string Where = "ORDER = 3"; }')! // prettier-ignore
    expect(unread).toEqual([])
    expect(steps).toEqual([
      { do: 'select', layer: { name: 'Creeks' }, how: 'new', where: 'ORDER = 3' },
      { do: 'query', layer: { name: 'Creeks' }, where: 'ORDER > 2' },
      { do: 'command', id: 'esri_mapping_zoomToSelectionButton' },
      { do: 'message', text: 'Done', title: 'Creeks' },
    ])
  })
  it('names what it could not read rather than leaving it out', () => {
    const { steps, unread } = reads(`
      FrameworkApplication.SetCurrentToolAsync("esri_mapping_exploreTool");
      var op = new EditOperation(); op.Create(layer, shape); op.Execute();
      if (MessageBox.Show("Sure?", "", MessageBoxButton.YesNo) == MessageBoxResult.Yes) Project.Current.SaveAsync();`)!
    expect(steps[0]).toEqual({ do: 'command', id: 'esri_mapping_exploreTool' })
    expect(unread).toContain('EditOperation.Create')
    expect(unread).toContain('the answer to Sure?')
  })
  it('opens panes through their view model, and windows', () => {
    const code = addInCode(
      [
        button(`CreekPaneViewModel.Show();
          if (_window != null) return;
          _window = new Settings { Owner = FrameworkApplication.Current.MainWindow };
          _window.Closed += (o, e) => { _window = null; };
          _window.ShowDialog();`, 'private Settings _window = null;'), // prettier-ignore
        inside(`class CreekPaneViewModel : DockPane {
          private const string _dockPaneID = "Creek_Pane";
          internal static void Show() { var pane = FrameworkApplication.DockPaneManager.Find(_dockPaneID); if (pane == null) return; pane.Activate(); }
        }`),
        inside('public partial class Settings : ProWindow { }'),
      ],
      { panes: new Map([['CreekPaneViewModel', 'Creek_Pane']]) },
    )
    expect(code.button({ className: 'Go' })).toEqual({
      steps: [
        { do: 'pane', id: 'Creek_Pane' },
        { do: 'window', name: 'Settings' },
      ],
      unread: [],
    })
    expect(code.has('Creek.Tools.Settings')).toBe(true)
    expect(code.button({ className: 'Missing' })).toBeUndefined()
  })
  it('reads a command that is a method of the module', () => {
    const code = addInCode([
      inside('class Module1 : Module { internal static void Tidy() { MessageBox.Show("Tidy"); } }'),
    ])
    expect(code.button({ className: 'Creek_Module:Tidy' })!.steps).toEqual([{ do: 'message', text: 'Tidy' }])
  })
  it('switches a state on and off', () => {
    const { steps } = reads(`
      if (FrameworkApplication.State.Contains("creek_on")) FrameworkApplication.State.Deactivate("creek_on");
      else FrameworkApplication.State.Activate("creek_on");`)!
    expect(steps).toEqual([{ do: 'state', id: 'creek_on', on: 'toggle' }])
  })
  it('gives the web page of a map tool with where the map was clicked', () => {
    const code = addInCode([
      inside(`class Street : MapTool {
        public Street() { IsSketchTool = true; SketchType = SketchGeometryType.Point; }
        protected override Task<bool> OnSketchCompleteAsync(Geometry geometry) {
          return QueuedTask.Run(() => {
            var p = GeometryEngine.Instance.Project(geometry, SpatialReferences.WGS84) as MapPoint;
            Process.Start(new ProcessStartInfo($"https://maps.example.org/?at={p.Y},{p.X}") { UseShellExecute = true });
            return true;
          });
        }
      }`),
    ])
    expect(code.tool({ className: 'Street' })).toEqual({
      steps: [{ do: 'web', url: 'https://maps.example.org/?at={lat},{lng}' }],
      unread: [],
      sketch: 'Point',
    })
  })
  it('takes the press on the map for a map tool without a sketch', () => {
    const code = addInCode([
      inside(`class Look : MapTool {
        protected override void OnToolMouseDown(MapViewMouseButtonEventArgs e) { if (e.ChangedButton == MouseButton.Left) e.Handled = true; }
        protected override Task HandleMouseDownAsync(MapViewMouseButtonEventArgs e) {
          return QueuedTask.Run(() => {
            var p = (MapPoint)GeometryEngine.Instance.Project(MapView.Active.ClientToMap(e.ClientPoint), SpatialReferences.WGS84);
            Process.Start(string.Format("https://maps.example.org/" + "{0},{1}", p.Y, p.X));
          });
        }
      }`),
    ])
    expect(code.tool({ className: 'Look' })).toEqual({
      steps: [{ do: 'web', url: 'https://maps.example.org/{lat},{lng}' }],
      unread: [],
      sketch: 'Point',
    })
  })
  it('works out a web page from the middle and the scale of the view', () => {
    const { steps, unread } = reads(`
      var view = MapView.Active;
      MapPoint at = (MapPoint)GeometryEngine.Instance.Project(view.Extent.Center, SpatialReferences.WGS84);
      double scale = view.Camera.Scale;
      double zoom = Math.Round(4 * (Math.Log(591657550.5 / (scale / 2)) / Math.Log(2)), MidpointRounding.ToEven) / 4;
      Process.Start($"https://maps.example.org/@{at.Y},{at.X},{zoom}z");`)!
    expect(unread).toEqual([])
    const [{ url }] = steps as { url: string }[]
    const zoom = Math.round((4 * Math.log(591657550.5 / (24_000 / 2))) / Math.log(2)) / 4
    expect(fillAddInText(url, { viewLat: '49.25', viewLng: '-123.1', scale: '24000' })).toBe(
      `https://maps.example.org/@49.25,-123.1,${zoom}z`,
    )
    expect(zoom).toBe(15.5)
    expect(fillAddInText(url, {})).toBe(url)
    expect(fillAddInText('{value} {=(round 2.5)} {=(round 3.5)} {=(round (/ n 3) 2)}', { n: '7' })).toBe('{value} 2 4 2.33') // prettier-ignore
  })
  it('knows a file of the add-in beside its program', () => {
    const { steps } = reads(`
      string folder = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
      string tool = Path.Combine(folder, "Creeks.pyt\\\\Trace");
      Geoprocessing.OpenToolDialog(tool, null);`)!
    expect(steps).toEqual([{ do: 'tool', tool: 'Creeks.pyt\\Trace', values: [], run: false }])
  })
  it('gives the items of a combo box and what choosing one does', () => {
    const code = addInCode([
      inside(`class Seasons : ComboBox {
        public Seasons() { Clear(); foreach (var s in new[] { "Spring", "Fall" }) Add(new ComboBoxItem(s)); for (int i = 1; i <= 2; i++) Add(new ComboBoxItem($"Week {i}")); }
        protected override void OnSelectionChange(ComboBoxItem item) { if (item == null) return; MessageBox.Show("It is " + item.Text); }
      }
      class Layers : ComboBox {
        protected override void OnDropDownOpened() { foreach (var l in MapView.Active.Map.GetLayersAsFlattenedList()) Add(new ComboBoxItem(l.Name)); }
      }`),
    ])
    expect(code.list({ className: 'Seasons' })).toEqual({ items: ['Spring', 'Fall', 'Week 1', 'Week 2'], refs: [] })
    expect(code.choice({ className: 'Seasons' })!.steps).toEqual([{ do: 'message', text: 'It is {value}' }])
    expect(code.list({ className: 'Layers' })!.from).toBe('layers')
  })
  it('stops at a loop that does not end', () => {
    expect(reads('while (true) { Go2(); } ', 'void Go2() { Go2(); }')!.steps).toEqual([])
  })
})

describe('readDaml', () => {
  const daml = readDaml(
    new DOMParser().parseFromString(
      `<ArcGIS defaultAssembly="Creek.dll"><AddInInfo id="{1}" version="1"><Name>Creek</Name></AddInInfo>
      <conditions><insertCondition id="creek_ready" caption="Ready"><and><state id="esri_mapping_mapPane"/><not><state id="busy"/></not></and></insertCondition></conditions>
      <modules><insertModule id="Creek_Module"><tabs><tab id="Creek_Tab" caption="Creek" keytip="K"><group refID="Creek_Group"/><group refID="esri_mapping_navigateGroup"/></tab></tabs>
      <groups><group id="Creek_Group" caption="Creek
 tools" appearsOnAddInTab="true" launcherButtonID="Creek_More"><button refID="Creek_Go" size="large"/><button refID="esri_core_saveProjectButton" size="small" separator="true"/><splitButton refID="Creek_Split"/></group></groups>
      <controls><button id="Creek_Go" caption="Go" className="Go" condition="creek_ready" keytip="G"><tooltip heading="Go far">To the creek<disabledText>Not ready</disabledText></tooltip></button><button id="Creek_ShowStreamOrderBtn" className="Order"/></controls>
      <toolbars><toolbar id="Creek_Bar"><group><button refID="Creek_Go"/></group><group><button refID="Creek_ShowStreamOrderBtn"/></group></toolbar></toolbars>
      <splitButtons><splitButton id="Creek_Split"><button refID="Creek_Go"/></splitButton></splitButtons>
      <dockPanes><dockPane id="Creek_Pane" caption="Creek" className="PaneVM"><content className="PaneView"/></dockPane></dockPanes></insertModule>
      <updateModule refID="esri_mapping"><menus><updateMenu refID="esri_mapping_layerContextMenu"><insertButton refID="Creek_Go" placeWith="esri_mapping_zoomToLayerButton" insert="before"/></updateMenu></menus></updateModule></modules>
      <propertySheets><updateSheet refID="esri_core_optionsPropertySheet"><insertPage id="Creek_Page" caption="Creek settings" group="Application" className="PageVM"><content className="PageView"/></insertPage></updateSheet></propertySheets>
      <dropHandlers><insertHandler className="Drop"/></dropHandlers></ArcGIS>`,
      'text/xml',
    ).documentElement,
  )
  it('reads groups, controls and conditions', () => {
    expect(daml.tabs[0]).toMatchObject({ caption: 'Creek', keytip: 'K', groups: ['Creek_Group', 'esri_mapping_navigateGroup'] }) // prettier-ignore
    expect(daml.groups[0]).toMatchObject({ caption: 'Creek tools', onAddInTab: true, launcher: 'Creek_More' })
    expect(daml.groups[0].items).toEqual([
      { ref: 'Creek_Go', kind: 'button', size: 'large' },
      { ref: 'esri_core_saveProjectButton', kind: 'button', size: 'small', separator: true },
      { ref: 'Creek_Split', kind: 'splitButton' },
    ])
    expect(daml.controls.get('Creek_Go')).toMatchObject({ heading: 'Go far', tip: 'To the creek', disabledText: 'Not ready', keytip: 'G' }) // prettier-ignore
    expect(daml.controls.get('Creek_Bar')!.items).toEqual([
      { ref: 'Creek_Go', kind: 'button' },
      { ref: 'Creek_ShowStreamOrderBtn', kind: 'button', separator: true },
    ])
    expect(daml.controls.get('Creek_ShowStreamOrderBtn')).toMatchObject({ caption: 'Show Stream Order', captioned: false }) // prettier-ignore
    expect(daml.conditions.get('creek_ready')!.test).toEqual({ all: [{ state: 'esri_mapping_mapPane' }, { not: { state: 'busy' } }] }) // prettier-ignore
  })
  it("reads what goes into ArcGIS Pro's own parts, and what else there is", () => {
    expect(daml.insertions).toEqual([
      { into: 'esri_mapping_layerContextMenu', part: 'menu', item: { ref: 'Creek_Go', kind: 'button' }, before: 'esri_mapping_zoomToLayerButton' }, // prettier-ignore
    ])
    expect(daml.pages[0]).toMatchObject({ sheet: 'esri_core_optionsPropertySheet', caption: 'Creek settings', view: 'PageView' }) // prettier-ignore
    expect(daml.panes[0]).toMatchObject({ id: 'Creek_Pane', view: 'PaneView', docked: true })
    expect(daml.others.map((o) => o.name)).toEqual(['dropHandlers'])
  })
  it('keeps a tab that has a caption and no id', () => {
    const { tabs } = readDaml(
      new DOMParser().parseFromString('<ArcGIS><modules><insertModule id="m"><tabs><tab caption="Brook"/></tabs></insertModule></modules></ArcGIS>', 'text/xml').documentElement, // prettier-ignore
    )
    expect(tabs).toMatchObject([{ id: 'Brook', caption: 'Brook' }])
  })
  it('makes a name from an id', () => {
    expect(readableId('Creek_ZoomToBtn')).toBe('Zoom To')
    expect(readableId('esri_mapping_navigateGroup')).toBe('navigate Group')
  })
})
