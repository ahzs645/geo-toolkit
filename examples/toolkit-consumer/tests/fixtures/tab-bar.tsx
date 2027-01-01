import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { TabBar } from '@pgmaps/geo-toolkit/ui'

const options = [
  { value: 'archived', label: 'Archived', disabled: true },
  { value: 'map', label: 'Map' },
  { value: 'draft', label: 'Draft', disabled: true },
  { value: 'chart', label: 'Chart' },
  { value: 'table', label: 'Table' },
]

function Fixture() {
  const [value, setValue] = useState('overview')
  return (
    <>
      <button onClick={() => setValue('archived')}>Show archive</button>
      <TabBar label="Views" value={value} options={options} onChange={setValue} />
      <button onClick={() => setValue('overview')}>Show overview</button>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<Fixture />)
