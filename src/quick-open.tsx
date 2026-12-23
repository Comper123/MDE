import { useEffect, useRef, useState } from 'react'
import { FileText, Search } from 'lucide-react'
import type { Document, RecentFile } from './workspace'
import { displayPath } from './workspace'

export function QuickOpen({ documents, recent, onChoose, onBrowse, onDismiss }: {
  documents: Document[]
  recent: RecentFile[]
  onChoose: (item: { id?: string; path: string | null }) => void
  onBrowse: () => void
  onDismiss: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const openFiles = new Set(documents.map(document => document.path))
  const items = [
    ...documents.map(document => ({ id: document.id, name: document.name, path: document.path })),
    ...recent.filter(file => !openFiles.has(file.path)),
  ].filter(item => {
    const searchable = (item.name + ' ' + displayPath(item.path ?? '')).toLocaleLowerCase()
    return query.trim().toLocaleLowerCase().split(/\s+/u).every(word => searchable.includes(word))
  })
  const selected = Math.min(index, items.length - 1)

  useEffect(() => { dialog.current?.showModal() }, [])

  return <dialog ref={dialog} className="quick-open" aria-label="Быстрое открытие"
    onCancel={event => { event.preventDefault(); onDismiss() }}
    onClick={event => { if (event.target === event.currentTarget) onDismiss() }}>
    <div className="quick-open-panel">
      <label className="quick-search">
        <Search size={17} aria-hidden="true" />
        <input autoFocus aria-label="Имя или путь файла" placeholder="Имя или путь файла"
          value={query} onChange={event => { setQuery(event.currentTarget.value); setIndex(0) }}
          onKeyDown={event => {
            if (event.key === 'Enter' && items[selected]) {
              event.preventDefault()
              onChoose(items[selected])
            }
            if (!items.length || !['ArrowDown', 'ArrowUp'].includes(event.key)) return
            event.preventDefault()
            const next = (selected + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
            setIndex(next)
            list.current?.children[next]?.scrollIntoView({ block: 'nearest' })
          }} />
      </label>
      <div className="quick-results" ref={list} aria-label="Открытые и недавние файлы">
        {items.map((item, position) => <button type="button" key={'id' in item ? item.id : item.path}
          className="quick-item" aria-current={position === selected ? 'true' : undefined}
          onClick={() => onChoose(item)}>
          <FileText size={15} aria-hidden="true" />
          <span><strong>{item.name}</strong><small>{item.path ? displayPath(item.path) : 'Открытый черновик'}</small></span>
        </button>)}
      </div>
      {!items.length && <p className="quick-empty">{query.trim() ? 'Файлы не найдены' : 'Нет открытых и недавних файлов'}</p>}
      <button type="button" className="quick-browse" onClick={onBrowse}>Открыть файл…</button>
    </div>
  </dialog>
}
