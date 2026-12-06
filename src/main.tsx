import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { confirm as nativeConfirm } from '@tauri-apps/plugin-dialog'
import { AlignLeft, ArrowDownToLine, BookOpen, Columns2, FilePlus2, FileText, FolderOpen, Hash, Moon, PanelLeft, Plus, Sun, X } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import './style.css'

type FileData = { name: string; path: string | null; text: string }
type Document = FileData & { id: string; saved: string }
type Mode = 'edit' | 'split' | 'preview'
const desktop = isTauri()
const welcome = [
  '# Добро пожаловать в MDE',
  '',
  'Место для черновиков, заметок и идей. Пишите слева и смотрите, как будет выглядеть документ, справа.',
  '',
  '## Первые шаги',
  '',
  '- **Откройте** свой файл через Ctrl+O.',
  '- **Создайте** новую вкладку через Ctrl+N.',
  '- **Сохраните** документ через Ctrl+S.',
  '',
  '> Переключайтесь между исходником и чтением в верхней панели.',
  '',
  '## Пример',
  '',
  '- [x] Открыть редактор',
  '- [ ] Записать новую идею',
].join('\n')
const initial: Document = { id: 'welcome', name: 'Начало.md', path: null, text: welcome, saved: welcome }
const editorTheme = (dark: boolean) => EditorView.theme({}, { dark })
const dirty = (document: Document) => document.text !== document.saved

function Editor({ document, dark, onChange }: {
  document: Document
  dark: boolean
  onChange: (id: string, text: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const theme = useRef(new Compartment())
  const change = useRef(onChange)
  change.current = onChange
  useEffect(() => {
    const instance = new EditorView({
      state: EditorState.create({
        doc: document.text,
        extensions: [
          EditorState.lineSeparator.of(document.text.includes('\r\n') ? '\r\n' : '\n'),
          basicSetup, markdown(), EditorView.lineWrapping,
          theme.current.of(editorTheme(dark)),
          EditorView.contentAttributes.of({ 'aria-label': 'Текст Markdown' }),
          EditorView.updateListener.of(update => {
            if (update.docChanged) change.current(document.id, update.state.sliceDoc())
          }),
        ],
      }),
      parent: host.current!,
    })
    view.current = instance
    return () => { instance.destroy(); view.current = null }
  }, [document.id])
  useEffect(() => {
    view.current?.dispatch({ effects: theme.current.reconfigure(editorTheme(dark)) })
  }, [dark])
  return <div className="editor-host" ref={host} />
}

async function ask(message: string) {
  return desktop ? nativeConfirm(message, { title: 'MDE', kind: 'warning' }) : window.confirm(message)
}

function App() {
  const [documents, setDocuments] = useState([initial])
  const documentsRef = useRef(documents)
  const [selected, select] = useState(initial.id)
  const [mode, setMode] = useState<Mode>('split')
  const [dark, setDark] = useState(() => localStorage.getItem('mde-theme') !== 'light')
  const [sidebar, setSidebar] = useState(true)
  const [error, showError] = useState('')
  const saving = useRef(new Set<string>())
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
        const url = URL.createObjectURL(new Blob([document.text], { type: 'text/markdown' }))
        const link = window.document.createElement('a')
        link.href = url
        link.download = document.name
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } finally {
      saving.current.delete(document.id)
    }
  }

  async function close(document: Document) {
    if (saving.current.has(document.id)) return
    if (dirty(document) && !await ask(`Закрыть «${document.name}» без сохранения?`)) return
    if (saving.current.has(document.id)) return
    const current = documentsRef.current
    const index = current.findIndex(item => item.id === document.id)
    const remaining = current.filter(item => item.id !== document.id)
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
    localStorage.setItem('mde-theme', dark ? 'dark' : 'light')
    window.document.documentElement.dataset.theme = dark ? 'dark' : 'light'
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

  return <div className="app">
    <input hidden ref={fileInput} type="file" accept=".md,.markdown" multiple onChange={event => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      void (async () => {
        for (const file of files) add({ name: file.name, text: await file.text(), path: null })
      })().catch(report)
    }} />
    {sidebar && <aside className="sidebar">
      <div className="brand"><span className="mark"><Hash size={21} /></span><strong>MDE</strong></div>
      <button className="open" onClick={() => void open().catch(report)}><FolderOpen size={17} /> Открыть файл <kbd>Ctrl O</kbd></button>
      <div className="files-label">Документы <button className="icon" aria-label="Новый документ" title="Новый документ (Ctrl+N)" onClick={create}><Plus size={16} /></button></div>
      <nav aria-label="Документы">
        {documents.map(document => <button key={document.id} className={'file ' + (document.id === active?.id ? 'current' : '')}
          onClick={() => select(document.id)}><FileText size={15} /><span>{document.name}</span>{dirty(document) && <i aria-label="Есть изменения" />}</button>)}
      </nav>
      <button className="theme" onClick={() => setDark(!dark)}>{dark ? <Sun size={17} /> : <Moon size={17} />}{dark ? 'Светлая тема' : 'Тёмная тема'}</button>
    </aside>}
    <main className="workspace">
      <header className="toolbar">
        <button className="icon" title="Документы" aria-label="Показать или скрыть документы" aria-expanded={sidebar} onClick={() => setSidebar(!sidebar)}><PanelLeft size={18} /></button>
        {!sidebar && <button className="icon" title="Открыть файл" aria-label="Открыть файл" onClick={() => void open().catch(report)}><FolderOpen size={18} /></button>}
        <div className="modes" aria-label="Режим просмотра">
          {([['edit', AlignLeft, 'Текст'], ['split', Columns2, 'Разделить'], ['preview', BookOpen, 'Чтение']] as const).map(([value, Icon, label]) =>
            <button key={value} aria-label={label} title={label} aria-pressed={mode === value} className={mode === value ? 'chosen' : ''} onClick={() => setMode(value)}><Icon size={15} /><span>{label}</span></button>)}
        </div>
        <button className="save secondary" disabled={!active} onClick={() => active && void save(active, true).catch(report)}>Сохранить как</button>
        <button className="save" disabled={!active} title="Сохранить (Ctrl+S)" onClick={() => active && void save(active).catch(report)}><ArrowDownToLine size={15} /> Сохранить</button>
      </header>
      <div className="tabs" aria-label="Вкладки">
        {documents.map(document => <div className={'tab ' + (document.id === active?.id ? 'current' : '')} key={document.id}>
          <button aria-pressed={document.id === active?.id} onClick={() => select(document.id)}><FileText size={14} /><span>{document.name}</span>{dirty(document) && <i aria-label="Есть изменения" />}</button>
          <button className="close" aria-label={`Закрыть ${document.name}`} onClick={() => void close(document).catch(report)}><X size={14} /></button>
        </div>)}
        <button className="icon add" title="Новая вкладка" aria-label="Новая вкладка" onClick={create}><Plus size={16} /></button>
      </div>
      {error && <div role="alert" className="error"><span>{error}</span><button className="icon" aria-label="Закрыть сообщение" onClick={() => showError('')}><X size={16} /></button></div>}
      {active ? <div className={'panes ' + mode}>
        <section className="pane editor-pane" hidden={mode === 'preview'} aria-label="Редактор">
          <div className="pane-label"><AlignLeft size={14} /> Исходник</div>
          <Editor key={active.id} document={active} dark={dark} onChange={(id, text) =>
            update(current => current.map(document => document.id === id ? { ...document, text } : document))} />
        </section>
        {mode !== 'edit' && <section className="pane preview-pane" aria-label="Предпросмотр">
          <div className="pane-label"><BookOpen size={14} /> Предпросмотр</div>
          <div className="preview-scroll"><article className="prose">
            {active.text.trim() ? <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
              a: ({ children, href }) => <span className="markdown-link" title={href}>{children}</span>,
              img: ({ alt }) => <span className="image-placeholder">{alt || 'Изображение'}</span>,
            }}>{active.text}</ReactMarkdown> : <p className="placeholder">Начните писать, и здесь появится предпросмотр.</p>}
          </article></div>
        </section>}
      </div> : <div className="empty"><FileText size={34} /><p>Нет открытых документов</p><button className="save" onClick={create}><FilePlus2 size={16} /> Новый документ</button></div>}
      <footer className="status">
        <span>Markdown</span><span>UTF-8</span>
        {active && <><span>{active.text.trim() ? active.text.trim().split(/\s+/u).length : 0} слов</span>
          <span className="file-status"><i className={dirty(active) ? 'unsaved' : ''} />{dirty(active) ? 'Есть изменения' : active.path ? 'Сохранено' : 'Черновик'}</span></>}
      </footer>
    </main>
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
