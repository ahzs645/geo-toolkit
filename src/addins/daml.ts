/** ArcGIS Pro's three sizes of a control on the ribbon. */
export type DamlSize = 'large' | 'middle' | 'small'
export type DamlKind =
  | 'button'
  | 'tool'
  | 'checkBox'
  | 'editBox'
  | 'spinner'
  | 'comboBox'
  | 'label'
  | 'menu'
  | 'dynamicMenu'
  | 'splitButton'
  | 'palette'
  | 'gallery'
  | 'subgroup'
  | 'toolbar'
  | 'custom'
/** A control in a group, menu or palette. It can be one of ArcGIS Pro's own, which the package does not describe. */
export type DamlItem = { ref: string; kind: DamlKind; size?: DamlSize; separator?: true }
export type DamlControl = {
  id: string
  kind: DamlKind
  caption: string
  /** Whether the caption is the package's own, not made from the id. */
  captioned: boolean
  className: string
  image: string
  smallImage: string
  heading: string
  tip: string
  disabledText: string
  condition: string
  keytip: string
  items: DamlItem[]
  /** For palettes and galleries. */
  columns?: number
  showCaptions?: boolean
  /** A split button or palette that shows the item used last. */
  attributes: Record<string, string>
}
export type DamlGroup = {
  id: string
  caption: string
  keytip: string
  condition: string
  image: string
  items: DamlItem[]
  /** On ArcGIS Pro's shared Add-In tab. */
  onAddInTab: boolean
  /** The command of the small arrow in its corner. */
  launcher: string
}
export type DamlTab = { id: string; caption: string; keytip: string; condition: string; groups: string[] }
/** Something put into, or taken out of, a part of ArcGIS Pro (or of another add-in) by its id. */
export type DamlInsertion = {
  into: string
  part: 'tab' | 'group' | 'menu' | 'other'
  item: DamlItem | { group: string }
  before?: string
  after?: string
  removed?: true
}
/** A page of ArcGIS Pro's Options or a property sheet (`sheet` is its id), or of the Project menu (`backstage`). */
export type DamlPage = { id: string; sheet: string; caption: string; group: string; className: string; view: string }
export type DamlPane = { id: string; caption: string; className: string; view: string; docked: boolean }
export type DamlTest = { state: string } | { not: DamlTest } | { all: DamlTest[] } | { any: DamlTest[] }
export type Daml = {
  tabs: DamlTab[]
  groups: DamlGroup[]
  controls: Map<string, DamlControl>
  panes: DamlPane[]
  insertions: DamlInsertion[]
  pages: DamlPage[]
  conditions: Map<string, { caption: string; test: DamlTest }>
  /** What else the file declares, by the name of its element. */
  others: { name: string; ids: string[] }[]
}

const attr = (e: Element | undefined, name: string) => e?.getAttribute(name)?.trim() ?? ''
const children = (e: Element | undefined) => (e ? Array.from(e.children) : [])
const child = (e: Element, name: string) => children(e).find((c) => c.localName === name)
const kinds: Record<string, DamlKind> = {
  button: 'button',
  tool: 'tool',
  checkBox: 'checkBox',
  editBox: 'editBox',
  spinner: 'spinner',
  comboBox: 'comboBox',
  labelControl: 'label',
  menu: 'menu',
  dynamicMenu: 'dynamicMenu',
  splitButton: 'splitButton',
  toolPalette: 'palette',
  buttonPalette: 'palette',
  gallery: 'gallery',
  subgroup: 'subgroup',
  toolbar: 'toolbar',
  customControl: 'custom',
}
/** The control that insertButton, updateMenu and deleteTool name. */
const kindOf = (name: string): DamlKind | undefined => {
  const plain = name.replace(/^(insert|update|delete)/, '')
  return kinds[plain[0].toLowerCase() + plain.slice(1)]
}
/** MyAddIn_ZoomToBtn is "Zoom To". */
export const readableId = (id: string) =>
  id
    .split(/[_.]/)
    .filter(Boolean)
    .at(-1)
    ?.replace(/^(?:btn|win|cbo|lbl)(?=[A-Z])/i, '')
    .replace(/(?<=.)(?:Button|Btn|Command|Cmd)$/, '')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2') || id

function itemOf(e: Element): DamlItem | undefined {
  const kind = kindOf(e.localName)
  const ref = attr(e, 'refID') || attr(e, 'id')
  if (!kind || !ref) return
  const size = attr(e, 'size')
  return {
    ref,
    kind,
    ...((['large', 'middle', 'small'] as const).some((s) => s === size) && { size: size as DamlSize }),
    ...(attr(e, 'separator') === 'true' && { separator: true as const }),
  }
}
/** A toolbar holds its controls in groups without names, with a line between them. */
const itemsOf = (e: Element): DamlItem[] =>
  children(e).flatMap((c, n) => {
    if (c.localName !== 'group' || e.localName !== 'toolbar') return itemOf(c) ?? []
    return itemsOf(c).map((item, i) => (n && !i ? { ...item, separator: true as const } : item))
  })

function controlOf(e: Element, kind: DamlKind): DamlControl {
  const id = attr(e, 'id')
  const tip = child(e, 'tooltip')
  const caption = attr(e, 'caption').replace(/\s+/g, ' ') || attr(e, 'name')
  const words = Array.from(tip?.childNodes ?? [])
    .filter((n) => n.nodeType === 3)
    .map((n) => n.textContent!.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join(' ')
  const columns = Number(attr(e, 'itemsInRow'))
  const showCaptions = attr(e, 'showItemCaption')
  return {
    id,
    kind,
    caption: caption || readableId(id),
    captioned: !!caption,
    className: attr(e, 'className'),
    image: attr(e, 'largeImage') || attr(e, 'smallImage'),
    smallImage: attr(e, 'smallImage') || attr(e, 'largeImage'),
    heading: attr(tip, 'heading'),
    tip: words,
    disabledText: tip ? (child(tip, 'disabledText')?.textContent?.trim().replace(/\s+/g, ' ') ?? '') : '',
    condition: attr(e, 'condition'),
    keytip: attr(e, 'keytip'),
    items: itemsOf(e),
    ...(columns > 0 && { columns }),
    ...(showCaptions && { showCaptions: showCaptions === 'true' }),
    attributes: Object.fromEntries(Array.from(e.attributes).map((a) => [a.localName, a.value])),
  }
}
function groupOf(e: Element): DamlGroup {
  const id = attr(e, 'id')
  return {
    id,
    caption: attr(e, 'caption').replace(/\s+/g, ' ') || readableId(id),
    keytip: attr(e, 'keytip'),
    condition: attr(e, 'condition'),
    image: attr(e, 'largeImage') || attr(e, 'smallImage'),
    items: itemsOf(e),
    onAddInTab: attr(e, 'appearsOnAddInTab') === 'true',
    launcher: attr(e, 'launcherButtonID'),
  }
}
function testOf(e: Element): DamlTest {
  const parts = () => children(e).map(testOf)
  switch (e.localName) {
    case 'state':
      return { state: attr(e, 'id') || attr(e, 'refID') }
    case 'not':
      return { not: parts()[0] ?? { all: [] } }
    case 'or':
      return { any: parts() }
    default: {
      const all = parts()
      return all.length === 1 ? all[0] : { all }
    }
  }
}

/** Reads what an ArcGIS Pro add-in declares in its Config.daml: `root` is the document's first element. */
export function readDaml(root: Element): Daml {
  const daml: Daml = { tabs: [], groups: [], controls: new Map(), panes: [], insertions: [], pages: [], conditions: new Map(), others: [] } // prettier-ignore
  const others = new Map<string, string[]>()
  const other = (e: Element, name = e.localName) =>
    others.set(name, [...(others.get(name) ?? []), attr(e, 'id') || attr(e, 'refID') || attr(e, 'className')])
  function insertions(target: Element, part: DamlInsertion['part']) {
    const into = attr(target, 'refID')
    for (const e of children(target)) {
      const removed = e.localName.startsWith('delete')
      if (!removed && !e.localName.startsWith('insert') && !kinds[e.localName] && e.localName !== 'group') {
        if (e.localName !== 'tooltip') other(e)
        continue
      }
      const ref = attr(e, 'refID') || attr(e, 'id')
      const item = /group$/i.test(e.localName) && !/subgroup$/i.test(e.localName) ? ref && { group: ref } : itemOf(e)
      if (!item) continue
      const [beside, place] = [attr(e, 'placeWith'), attr(e, 'insert')]
      daml.insertions.push({
        into,
        part,
        item,
        ...(beside && (place === 'before' ? { before: beside } : { after: beside })),
        ...(removed && { removed }),
      })
    }
  }
  function pageOf(e: Element, sheet: string) {
    daml.pages.push({
      id: attr(e, 'id'),
      sheet,
      caption: attr(e, 'caption') || readableId(attr(e, 'id')),
      group: attr(e, 'group'),
      className: attr(e, 'className'),
      view: attr(child(e, 'content'), 'className'),
    })
  }
  function walk(e: Element) {
    const name = e.localName
    const id = attr(e, 'id')
    const kind = kindOf(name)
    if (name === 'AddInInfo' || name === 'defaultDamlFile' || name === 'dependencies') return
    if (name === 'conditions') {
      for (const c of children(e))
        if (/Condition$/i.test(c.localName) && attr(c, 'id'))
          daml.conditions.set(attr(c, 'id'), { caption: attr(c, 'caption'), test: testOf(c) })
        else other(c)
    } else if (name === 'categories')
      children(e).forEach((c) => children(c).forEach((part) => other(part, attr(c, 'refID') || attr(c, 'id') || 'category'))) // prettier-ignore
    else if (/^(insert|update)Sheet$/.test(name)) {
      for (const page of children(e))
        if (/^(insertPage|page)$/.test(page.localName)) pageOf(page, attr(e, 'refID') || id)
        else if (page.localName !== 'tooltip') other(page)
    } else if (name === 'backstage') {
      for (const tab of children(e))
        if (/^(insertTab|tab)$/.test(tab.localName)) pageOf(tab, 'backstage')
        else if (/^(insertButton|button)$/.test(tab.localName))
          daml.insertions.push({ into: 'backstage', part: 'other', item: itemOf(tab)! })
        else other(tab, 'backstage ' + tab.localName)
    } else if (name === 'updateTab') insertions(e, 'tab')
    else if (name === 'updateGroup') insertions(e, 'group')
    else if (name === 'updateMenu') insertions(e, 'menu')
    else if (/^(update|delete)/.test(name) && (kind || /^delete/.test(name))) {
      if (children(e).some((c) => /^insert/.test(c.localName))) insertions(e, 'other')
      else other(e)
    } else if ((name === 'tab' || name === 'insertTab') && (id || attr(e, 'caption')))
      daml.tabs.push({
        // Nothing refers to a tab without an ID, but it is still there.
        id: id || attr(e, 'caption'),
        caption: attr(e, 'caption') || readableId(id),
        keytip: attr(e, 'keytip'),
        condition: attr(e, 'condition'),
        groups: children(e).flatMap((g) => attr(g, 'refID') || attr(g, 'id') || []),
      })
    else if ((name === 'group' || name === 'insertGroup') && id) {
      daml.groups.push(groupOf(e))
      children(e).forEach(define)
    } else if ((name === 'dockPane' || name === 'pane') && id) {
      daml.panes.push({
        id,
        caption: attr(e, 'caption') || readableId(id),
        className: attr(e, 'className'),
        view: attr(child(e, 'content'), 'className'),
        docked: name === 'dockPane',
      })
    } else if (kind) define(e)
    else if (
      /^(ArcGIS|modules|insertModule|updateModule|tabs|groups|controls|dockPanes|panes|menus|toolbars|splitButtons|palettes|galleries|subgroups|propertySheets)$/.test(
        name,
      )
    )
      children(e).forEach(walk)
    else if (name !== 'tooltip') other(e)
  }
  function define(e: Element) {
    const kind = kindOf(e.localName)
    if (!kind || !attr(e, 'id')) return
    daml.controls.set(attr(e, 'id'), controlOf(e, kind))
    children(e).forEach(define)
  }
  walk(root)
  daml.others = [...others].map(([name, ids]) => ({ name, ids }))
  return daml
}
