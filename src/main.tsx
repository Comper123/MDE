import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Compartment, EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import type { Command } from '@codemirror/view'
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { basicSetup } from 'codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { confirm as nativeConfirm } from '@tauri-apps/plugin-dialog'
import {
  AlignLeft, Bold, BookOpen, Code, Columns2, Download, FilePlus2, FileText, FolderOpen,
  Heading1, Heading2, Heading3, Italic, Link2, List, ListChecks, ListOrdered,
  Minus, Moon, PanelLeft, Plus, Quote, Redo2, Save, SaveAll, SquareCode, Sun, Table2, Undo2, X,
} from 'lucide-react'
import { htmlDocument, MarkdownContent, plainText } from './markdown-content'
import { bulletList, codeBlock, heading, insertLink, numberedList, quote, separator, table, taskList, wrapInline } from './markdown-actions'
import './style.css'
import './code-colors.css'
import './export.css'

type FileData = { name: string; path: string | null; text: string }
type Document = FileData & { id: string; saved: string }
type Mode = 'edit' | 'split' | 'preview'
type ExportFormat = 'html' | 'txt' | 'pdf'
const desktop = isTauri()
const welcome = [
  '# Быстрый старт',
  '',
  'Откройте свой Markdown-файл или попробуйте отредактировать этот.',
  '',
  '## Горячие клавиши',
  '',
  '- `Ctrl+O` — открыть файл',
  '- `Ctrl+N` — новый документ',
  '- `Ctrl+S` — сохранить',
].join('\n')
const initial: Document = { id: 'welcome', name: 'Начало.md', path: null, text: welcome, saved: welcome }
const editorTheme = (dark: boolean) => EditorView.theme({}, { dark })
const markdownHighlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.heading, color: 'var(--syntax-heading)', fontWeight: '600' },
  { tag: [tags.processingInstruction, tags.quote, tags.list], color: 'var(--syntax-mark)' },
  { tag: tags.monospace, color: 'var(--syntax-code)' },
  { tag: [tags.link, tags.url], color: 'var(--accent)' },
  { tag: tags.strong, fontWeight: '650' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.keyword, tags.bool, tags.null], color: 'var(--code-keyword)' },
  { tag: [tags.string, tags.regexp], color: 'var(--code-string)' },
  { tag: [tags.number, tags.atom], color: 'var(--code-number)' },
  { tag: [tags.function(tags.variableName), tags.typeName, tags.className], color: 'var(--code-title)' },
  { tag: tags.comment, color: 'var(--code-comment)', fontStyle: 'italic' },
]))
const dirty = (document: Document) => document.text !== document.saved
const themeSlot = new Compartment()
const listenerSlot = new Compartment()
const bold = wrapInline('**')
const italic = wrapInline('_')
const inlineCode = wrapInline('`')
const blockCommandGroups = [
  [
    ['Заголовок 1', Heading1, heading(1)],
    ['Заголовок 2', Heading2, heading(2)],
    ['Заголовок 3', Heading3, heading(3)],
  ],
  [
    ['Маркированный список', List, bulletList],
    ['Нумерованный список', ListOrdered, numberedList],
    ['Список задач', ListChecks, taskList],
  ],
  [
    ['Цитата', Quote, quote],
    ['Блок кода', SquareCode, codeBlock],
    ['Таблица', Table2, table],
    ['Разделитель', Minus, separator],
  ],
] as const

function Editor({ document, dark, editorStates, onChange }: {
  document: Document
  dark: boolean
  editorStates: Map<string, EditorState>
  onChange: (id: string, text: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const [history, setHistory] = useState(0)
  const change = useRef(onChange)
  change.current = onChange
  useEffect(() => {
    const state = editorStates.get(document.id) ?? EditorState.create({
      doc: document.text,
      extensions: [
        EditorState.lineSeparator.of(document.text.includes('\r\n') ? '\r\n' : '\n'),
        basicSetup, markdown({ codeLanguages: languages }), markdownHighlighting, EditorView.lineWrapping,
        themeSlot.of(editorTheme(dark)),
        listenerSlot.of([]),
        EditorView.contentAttributes.of({ 'aria-label': 'Текст Markdown' }),
        Prec.highest(keymap.of([
          { key: 'Mod-b', run: bold, preventDefault: true },
          { key: 'Mod-i', run: italic, preventDefault: true },
          { key: 'Mod-k', run: insertLink, preventDefault: true },
        ])),
      ],
    })
    const instance = new EditorView({ state, parent: host.current! })
    instance.dispatch({ effects: listenerSlot.reconfigure(EditorView.updateListener.of(update => {
      editorStates.set(document.id, update.state)
      setHistory(Number(undoDepth(update.state) > 0) + 2 * Number(redoDepth(update.state) > 0))
      if (update.docChanged) change.current(document.id, update.state.sliceDoc())
    })) })
    view.current = instance
    return () => { instance.destroy(); view.current = null }
  }, [document.id])
  useEffect(() => {
    view.current?.dispatch({ effects: themeSlot.reconfigure(editorTheme(dark)) })
  }, [dark])

  function run(command: Command) {
    if (!view.current) return
    command(view.current)
    view.current.focus()
  }

  return <>
    <div className="format-bar pane-label" role="group" aria-label="Форматирование Markdown">
      <div className="format-group">
        <button className="icon" aria-label="Отменить" title="Отменить (Ctrl+Z)" disabled={!(history & 1)} onClick={() => run(undo)}><Undo2 size={15} /></button>
        <button className="icon" aria-label="Повторить" title="Повторить (Ctrl+Y)" disabled={!(history & 2)} onClick={() => run(redo)}><Redo2 size={15} /></button>
      </div>
      <div className="format-group">
        <button className="icon" aria-label="Жирный" title="Жирный (Ctrl+B)" onClick={() => run(bold)}><Bold size={15} /></button>
        <button className="icon" aria-label="Курсив" title="Курсив (Ctrl+I)" onClick={() => run(italic)}><Italic size={15} /></button>
        <button className="icon" aria-label="Ссылка" title="Ссылка (Ctrl+K)" onClick={() => run(insertLink)}><Link2 size={15} /></button>
        <button className="icon" aria-label="Код в строке" title="Код в строке" onClick={() => run(inlineCode)}><Code size={15} /></button>
      </div>
      {blockCommandGroups.map(group => (
        <div className="format-group" key={group[0][0]}>
          {group.map(([label, Icon, command]) => (
            <button key={label} type="button" className="icon" aria-label={label} title={label} onClick={() => run(command)}>
              <Icon size={15} />
            </button>
          ))}
        </div>
      ))}
    </div>
    <div className="editor-host" ref={host} />
  </>
}

async function ask(message: string) {
  return desktop ? nativeConfirm(message, { title: 'MDE', kind: 'warning' }) : window.confirm(message)
}

function download(name: string, contents: string, mime: string) {
  const url = URL.createObjectURL(new Blob([contents], { type: mime }))
  const link = window.document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function App() {
  const [documents, setDocuments] = useState([initial])
  const documentsRef = useRef(documents)
  const [selected, select] = useState(initial.id)
  const [mode, setMode] = useState<Mode>('split')
  const [dark, setDark] = useState(() => localStorage.getItem('mde-theme') !== 'light')
  const [sidebar, setSidebar] = useState(true)
  const [error, showError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [printText, setPrintText] = useState<string | null>(null)
  const exportMenu = useRef<HTMLDetailsElement>(null)
  const saving = useRef(new Set<string>())
  const editorStates = useRef(new Map<string, EditorState>())
  const fileInput = useRef<HTMLInputElement>(null)
  const active = documents.find(document => document.id === selected) ?? documents[0]

  function update(fn: (current: Document[]) => Document[]) {
    documentsRef.current = fn(documentsRef.current)
    setDocuments(documentsRef.current)
  }

  function add(file: FileData) {
    const existing = file.path && documentsRef.current.find(document => document.path === file.path)
    if (existing) { select(existing.id); return }
    const id = crypto.randomUUID()
    update(current => [...current, { ...file, id, saved: file.text }])
    select(id)
  }

  function create() {
    let number = 1
    while (documentsRef.current.some(document => document.name === `Черновик ${number}.md`)) number++
    add({ name: `Черновик ${number}.md`, path: null, text: '' })
  }

  const report = (reason: unknown) => showError(String(reason))

  async function open() {
    if (!desktop) { fileInput.current?.click(); return }
    const file = await invoke<FileData | null>('open_document')
    if (file) add(file)
  }

  async function save(document: Document, saveAs = false) {
    if (saving.current.has(document.id)) return
    saving.current.add(document.id)
    showError('')
    try {
      if (desktop) {
        const file = await invoke<FileData | null>('save_document', {
          name: document.name, path: saveAs ? null : document.path, text: document.text, original: document.saved,
        })
        if (file) {
          update(current => current.map(item => item.id === document.id
            ? { ...item, name: file.name, path: file.path, saved: file.text } : item))
        }
      } else {
        download(document.name, document.text, 'text/markdown;charset=utf-8')
      }
    } finally {
      saving.current.delete(document.id)
    }
  }

  async function exportDocument(document: Document, format: ExportFormat) {
    if (exportMenu.current) exportMenu.current.open = false
    setExporting(true)
    showError('')
    const title = document.name.replace(/\.(?:md|markdown)$/i, '') || 'Документ'
    const name = `${title}.${format}`
    try {
      if (format === 'pdf') {
        flushSync(() => setPrintText(document.text))
        if (desktop) {
          await invoke('export_pdf', { name })
        } else {
          window.print()
        }
        return
      }

      const text = format === 'html' ? htmlDocument(title, document.text) : plainText(document.text)
      if (desktop) {
        await invoke('export_text', { name, text, format })
      } else {
        download(name, text, format === 'html' ? 'text/html;charset=utf-8' : 'text/plain;charset=utf-8')
      }
    } finally {
      setPrintText(null)
      setExporting(false)
    }
  }

  async function close(document: Document) {
    if (saving.current.has(document.id)) return
    if (dirty(document) && !await ask(`Закрыть «${document.name}» без сохранения?`)) return
    if (saving.current.has(document.id)) return
    const current = documentsRef.current
    const index = current.findIndex(item => item.id === document.id)
    const remaining = current.filter(item => item.id !== document.id)
    editorStates.current.delete(document.id)
    update(() => remaining)
    if (selected === document.id) select(remaining[Math.max(0, index - 1)]?.id ?? '')
  }

  useEffect(() => {
    if (!desktop) return
    let stopped = false
    const drain = async () => {
      const results = await invoke<Array<{ Ok: FileData } | { Err: string }>>('take_open_requests')
      if (stopped) return
      for (const result of results) {
        if ('Ok' in result) add(result.Ok)
        else showError(result.Err)
      }
    }
    const events = listen('open-documents', () => { void drain().catch(report) })
    void events.then(drain).catch(report)
    const appWindow = getCurrentWindow()
    let confirming = false
    const closing = appWindow.onCloseRequested(async event => {
      if (!saving.current.size && !documentsRef.current.some(dirty)) return
      event.preventDefault()
      if (confirming || saving.current.size) return
      confirming = true
      try {
        if (await ask('Закрыть MDE без сохранения изменений?')) await appWindow.destroy()
      } catch (reason) { report(reason) }
      finally { confirming = false }
    })
    return () => {
      stopped = true
      void events.then(unlisten => unlisten()).catch(report)
      void closing.then(unlisten => unlisten()).catch(report)
    }
  }, [])

  useEffect(() => {
    const theme = dark ? 'dark' : 'light'
    localStorage.setItem('mde-theme', theme)
    const root = window.document.documentElement
    root.dataset.theme = theme
    if (!desktop) return

    const forcedColors = window.matchMedia('(forced-colors: active)')
    function syncWindowTheme() {
      const palette = getComputedStyle(root)
      const colors = forcedColors.matches ? null : ['--chrome', '--muted'].map(token =>
        Number.parseInt(palette.getPropertyValue(token).trim().slice(1), 16))
      void invoke('set_window_theme', { dark, colors }).catch(console.error)
    }
    syncWindowTheme()
    forcedColors.addEventListener('change', syncWindowTheme)
    return () => forcedColors.removeEventListener('change', syncWindowTheme)
  }, [dark])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((!event.ctrlKey && !event.metaKey) || event.altKey) return
      switch (event.key.toLowerCase()) {
        case 'o': event.preventDefault(); void open().catch(report); break
        case 'n': event.preventDefault(); create(); break
        case 's':
          event.preventDefault()
          if (active) void save(active, event.shiftKey).catch(report)
          break
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  return <><div className="app">
    <input hidden ref={fileInput} type="file" accept=".md,.markdown" multiple onChange={event => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      void (async () => {
        for (const file of files) add({ name: file.name, text: await file.text(), path: null })
      })().catch(report)
    }} />
    <header className="toolbar">
      <span className="brand">MDE</span>
      <div className="toolbar-group">
        <button className="icon" title="Боковая панель" aria-label="Показать или скрыть документы" aria-expanded={sidebar} onClick={() => setSidebar(!sidebar)}><PanelLeft size={16} /></button>
        <button className="action" aria-label="Открыть файл" title="Открыть файл (Ctrl+O)" onClick={() => void open().catch(report)}><FolderOpen size={16} /><span>Открыть</span></button>
        <button className="icon" aria-label="Новый документ" title="Новый документ (Ctrl+N)" onClick={create}><FilePlus2 size={16} /></button>
      </div>
      <div className="modes toolbar-group" role="group" aria-label="Режим просмотра">
        {([['edit', AlignLeft, 'Текст'], ['split', Columns2, 'Разделить'], ['preview', BookOpen, 'Чтение']] as const).map(([value, Icon, label]) =>
          <button key={value} aria-label={label} title={label} aria-pressed={mode === value} onClick={() => setMode(value)}><Icon size={15} /><span>{label}</span></button>)}
      </div>
      <div className="toolbar-group">
        <button className="action" aria-label="Сохранить" disabled={!active} title="Сохранить (Ctrl+S)" onClick={() => active && void save(active).catch(report)}><Save size={16} /><span>Сохранить</span></button>
        <button className="icon" aria-label="Сохранить как" disabled={!active} title="Сохранить как (Ctrl+Shift+S)" onClick={() => active && void save(active, true).catch(report)}><SaveAll size={16} /></button>
        {active && <details ref={exportMenu} className="export-menu" onKeyDown={event => {
          if (event.key === 'Escape' && event.currentTarget.open) {
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }
        }}>
          <summary className="icon" title="Экспорт документа" aria-label="Экспорт документа"><Download size={16} /></summary>
          <div className="export-options">
            {([['html', 'Веб-страница (.html)'], ['txt', 'Обычный текст (.txt)'], ['pdf', 'Документ PDF (.pdf)']] as const).map(([format, label]) =>
              <button type="button" key={format} disabled={exporting} onClick={() => void exportDocument(active, format).catch(report)}>{label}</button>)}
          </div>
        </details>}
      </div>
      <button className="icon theme" aria-label={dark ? 'Светлая тема' : 'Тёмная тема'} title={dark ? 'Светлая тема' : 'Тёмная тема'} onClick={() => setDark(!dark)}>{dark ? <Sun size={16} /> : <Moon size={16} />}</button>
    </header>
    <div className="workbench">
      {sidebar && <aside className="sidebar">
        <div className="files-label">Открытые документы</div>
        <nav aria-label="Документы">
          {documents.map(document => <button key={document.id} className={'file ' + (document.id === active?.id ? 'current' : '')}
            aria-current={document.id === active?.id ? 'true' : undefined} title={document.name} onClick={() => select(document.id)}><FileText size={15} /><span>{document.name}</span>{dirty(document) && <i aria-label="Есть изменения" />}</button>)}
        </nav>
      </aside>}
      <main className="workspace">
      <div className="tabs" aria-label="Вкладки">
        {documents.map(document => <div className={'tab ' + (document.id === active?.id ? 'current' : '')} key={document.id}>
          <button aria-pressed={document.id === active?.id} title={document.name} onClick={() => select(document.id)}><FileText size={14} /><span>{document.name}</span>{dirty(document) && <i aria-label="Есть изменения" />}</button>
          <button className="close" aria-label={`Закрыть ${document.name}`} onClick={() => void close(document).catch(report)}><X size={14} /></button>
        </div>)}
        <button className="icon add" title="Новая вкладка" aria-label="Новая вкладка" onClick={create}><Plus size={16} /></button>
      </div>
      {error && <div role="alert" className="error"><span>{error}</span><button className="icon" aria-label="Закрыть сообщение" onClick={() => showError('')}><X size={16} /></button></div>}
      {active ? <div className={'panes ' + mode}>
        <section className="pane editor-pane" hidden={mode === 'preview'} aria-label="Редактор">
          <Editor key={active.id} document={active} dark={dark} editorStates={editorStates.current} onChange={(id, text) =>
            update(current => current.map(document => document.id === id ? { ...document, text } : document))} />
        </section>
        {mode !== 'edit' && <section className="pane preview-pane" aria-label="Предпросмотр">
          <div className="pane-label"><BookOpen size={14} /> Предпросмотр</div>
          <div className="preview-scroll"><article className="prose">
            {active.text.trim() ? <MarkdownContent text={active.text} /> : <p className="placeholder">Начните писать, и здесь появится предпросмотр.</p>}
          </article></div>
        </section>}
      </div> : <div className="empty"><FileText size={34} /><p>Нет открытых документов</p><button className="save" onClick={create}><FilePlus2 size={16} /> Новый документ</button></div>}
      </main>
    </div>
    <footer className="status">
      {active && <span className="file-status"><i className={dirty(active) ? 'unsaved' : ''} />{dirty(active) ? 'Есть изменения' : active.path ? 'Сохранено' : 'Черновик'}</span>}
      <div className="file-details">
        {active && <span>Слов: {active.text.trim() ? active.text.trim().split(/\s+/u).length : 0}</span>}
        <span>UTF-8</span><span>Markdown</span>
      </div>
    </footer>
  </div>
  {printText !== null && <article className="print-document export-document"><MarkdownContent text={printText} exportLinks /></article>}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)
