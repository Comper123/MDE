import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
  AlignLeft, Bold, BookOpen, Check, Code, Columns2, Download, FilePlus2, FileText, FolderOpen,
  Heading1, Heading2, Heading3, ImagePlus, Italic, Link2, List, ListChecks, ListOrdered,
  Minus, Palette, PanelLeft, Plus, Quote, Redo2, Save, SaveAll, Search, SquareCode, Table2, Undo2, X,
} from 'lucide-react'
import { htmlDocument, MarkdownContent, plainText } from './markdown-content'
import type { DocumentImages } from './markdown-content'
import { alignPreview, documentStructure } from './markdown-navigation'
import { bulletList, codeBlock, heading, insertLink, numberedList, quote, separator, table, taskList, wrapInline } from './markdown-actions'
import { readTheme, themes, themeIds, themeStorageKey } from './themes'
import { QuickOpen } from './quick-open'
import { restoreDocuments } from './workspace'
import type { Document, FileData, RecentFile, RestoredWorkspace, WorkspaceSnapshot } from './workspace'
import './style.css'
import './code-colors.css'
import './export.css'

type Mode = 'edit' | 'split' | 'preview'
type ExportFormat = 'html' | 'txt' | 'pdf'
const desktop = isTauri()
const imageTypes = 'image/png,image/jpeg,image/gif,image/webp,.png,.jpg,.jpeg,.gif,.webp'
const isImageFile = (file: File) => /^image\/(png|jpeg|gif|webp)$/i.test(file.type) || /\.(png|jpe?g|gif|webp)$/i.test(file.name)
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

function Editor({ document, dark, editorStates, editors, onChange, onCursor, onAttach }: {
  document: Document
  dark: boolean
  editorStates: Map<string, EditorState>
  editors: Map<string, EditorView>
  onChange: (id: string, text: string) => void
  onCursor: () => void
  onAttach: (document: Document, files: File[]) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const [history, setHistory] = useState(0)
  const change = useRef(onChange)
  change.current = onChange
  useEffect(() => {
    const stored = editorStates.get(document.id)
    const state = stored ?? EditorState.create({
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
      if (update.selectionSet) onCursor()
    })) })
    const cursor = Math.min(stored?.selection.main.head ?? document.cursor ?? 0, state.doc.length)
    if (cursor) {
      instance.dispatch({
        selection: stored ? undefined : { anchor: cursor },
        effects: EditorView.scrollIntoView(cursor, { y: 'center' }),
      })
    }
    view.current = instance
    editors.set(document.id, instance)
    return () => {
      editors.delete(document.id)
      instance.destroy()
      view.current = null
    }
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
    <input hidden type="file" accept={imageTypes} multiple ref={imageInput} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      if (files.length) onAttach(document, files)
    }} />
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
        {desktop && <button className="icon" aria-label="Вставить изображение" title="Вставить изображение" onClick={() => imageInput.current?.click()}><ImagePlus size={15} /></button>}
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
    <div className="editor-host" ref={host}
      onPasteCapture={event => {
        if (!desktop) return
        const files = Array.from(event.clipboardData.files).filter(isImageFile)
        if (!files.length) return
        event.preventDefault()
        event.stopPropagation()
        onAttach(document, files)
      }}
      onDragOverCapture={event => {
        if (desktop && event.dataTransfer.types.includes('Files')) event.preventDefault()
      }}
      onDropCapture={event => {
        if (!desktop || !event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
        const files = Array.from(event.dataTransfer.files).filter(isImageFile)
        if (!files.length) return
        const position = view.current?.posAtCoords({ x: event.clientX, y: event.clientY })
        if (position != null) view.current?.dispatch({ selection: { anchor: position } })
        onAttach(document, files)
      }} />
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

function encodeImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

async function loadImages(path: string | null, urls: string[]): Promise<DocumentImages> {
  if (!desktop || !path || !urls.length) return {}
  const sources = Object.fromEntries(urls.flatMap(url => {
    try {
      const relative = decodeURIComponent(url)
      if (!relative || /[:?#\0]/.test(relative) || /^[\\/]/.test(relative)) return []
      return [[url, relative]]
    } catch {
      return []
    }
  }))
  return Object.keys(sources).length ? invoke('read_document_images', { path, sources }) : {}
}

function App() {
  const [ready, setReady] = useState(!desktop)
  const [documents, setDocuments] = useState([initial])
  const documentsRef = useRef(documents)
  const [selected, select] = useState(initial.id)
  const [recent, setRecent] = useState<RecentFile[]>([])
  const recentRef = useRef<RecentFile[]>([])
  const [quickOpen, setQuickOpen] = useState(false)
  const [mode, setMode] = useState<Mode>('split')
  const [theme, setTheme] = useState(readTheme)
  const { dark } = themes[theme]
  const [sidebar, setSidebar] = useState(true)
  const [error, showError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [printData, setPrintData] = useState<{ text: string; images: DocumentImages } | null>(null)
  const [loadedImages, setLoadedImages] = useState<{ key: string; images: DocumentImages }>({ key: '', images: {} })
  const exportMenu = useRef<HTMLDetailsElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const saving = useRef(new Set<string>())
  const attaching = useRef(new Set<string>())
  const editorStates = useRef(new Map<string, EditorState>())
  const editors = useRef(new Map<string, EditorView>())
  const fileInput = useRef<HTMLInputElement>(null)
  const persistenceEnabled = useRef(false)
  const sessionTimer = useRef<number | undefined>(undefined)
  const writing = useRef<Promise<void>>(Promise.resolve())
  const flushSession = useRef<() => Promise<void>>(async () => {})
  const active = documents.find(document => document.id === selected) ?? documents[0]
  const structure = useMemo(() => documentStructure(active?.text ?? ''), [active?.text])
  const imageKey = JSON.stringify([active?.path ?? null, structure.sources])
  const images = loadedImages.key === imageKey ? loadedImages.images : undefined

  flushSession.current = async () => {
    window.clearTimeout(sessionTimer.current)
    sessionTimer.current = undefined
    if (!persistenceEnabled.current) return
    const current = documentsRef.current
    const snapshot: WorkspaceSnapshot = {
      version: 1,
      active: current.find(document => document.id === selected)?.id ?? current[0]?.id ?? null,
      recent: recentRef.current,
      tabs: current.map(document => ({
        id: document.id, name: document.name, path: document.path,
        cursor: editorStates.current.get(document.id)?.selection.main.head ?? document.cursor ?? 0,
        draft: !document.path || dirty(document) ? { text: document.text, base: document.saved } : null,
      })),
    }
    const pending = writing.current.catch(() => {}).then(() => invoke<void>('store_workspace', { snapshot }))
    writing.current = pending
    await pending
  }

  function scheduleSession() {
    if (!persistenceEnabled.current || sessionTimer.current !== undefined) return
    sessionTimer.current = window.setTimeout(() => {
      void flushSession.current().catch(reason => showError(`Не удалось сохранить сессию: ${reason}`))
    }, 350)
  }

  function update(fn: (current: Document[]) => Document[]) {
    documentsRef.current = fn(documentsRef.current)
    setDocuments(documentsRef.current)
  }

  function add(file: FileData) {
    remember(file)
    const existing = file.path && documentsRef.current.find(document => document.path === file.path)
    if (existing) { select(existing.id); return }
    const id = crypto.randomUUID()
    update(current => [...current, { ...file, id, saved: file.text }])
    select(id)
  }

  function remember(file: FileData) {
    if (!file.path) return
    recentRef.current = [{ path: file.path, name: file.name }, ...recentRef.current.filter(item => item.path !== file.path)].slice(0, 30)
    setRecent(recentRef.current)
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

  async function openQuickItem(item: { id?: string; path: string | null }) {
    setQuickOpen(false)
    if (item.id) {
      select(item.id)
      return
    }
    if (item.path) add(await invoke<FileData>('open_recent_document', { path: item.path }))
  }

  async function save(document: Document, saveAs = false) {
    if (saving.current.has(document.id) || attaching.current.has(document.id)) return
    if (document.recovery && !saveAs) throw new Error('Выберите версию файла перед сохранением.')
    saving.current.add(document.id)
    showError('')
    try {
      if (desktop) {
        const file = await invoke<FileData | null>('save_document', {
          name: document.name, path: saveAs ? null : document.path, text: document.text, original: document.saved,
        })
        if (file) {
          remember(file)
          update(current => current.map(item => item.id === document.id
            ? { ...item, name: file.name, path: file.path, saved: file.text, recovery: undefined } : item))
        }
      } else {
        download(document.name, document.text, 'text/markdown;charset=utf-8')
      }
    } finally {
      saving.current.delete(document.id)
    }
  }

  function resolveRecovery(document: Document, keepDraft: boolean) {
    if (!document.recovery) return
    const disk = document.recovery
    const diskTab: Document = { ...disk, id: crypto.randomUUID(), saved: disk.text }
    const draftTab: Document = {
      ...document,
      name: document.name.replace(/\.(?:md|markdown)$/iu, '') + ' (черновик).md',
      path: null,
      saved: document.saved,
      recovery: undefined,
    }
    update(current => current.flatMap(item => item.id !== document.id
      ? [item]
      : keepDraft ? [diskTab, draftTab] : [diskTab]))
    if (!keepDraft) editorStates.current.delete(document.id)
    select(keepDraft ? draftTab.id : diskTab.id)
  }

  async function exportDocument(document: Document, format: ExportFormat) {
    if (exportMenu.current) exportMenu.current.open = false
    setExporting(true)
    showError('')
    const title = document.name.replace(/\.(?:md|markdown)$/i, '') || 'Документ'
    const name = `${title}.${format}`
    try {
      const assets = format === 'txt' ? {} : await loadImages(document.path, documentStructure(document.text).sources)
      if (format === 'pdf') {
        flushSync(() => setPrintData({ text: document.text, images: assets }))
        const imageElements = window.document.querySelectorAll<HTMLImageElement>('.print-document img')
        await Promise.allSettled(Array.from(imageElements, image => image.decode()))
        if (desktop) {
          await invoke('export_pdf', { name })
        } else {
          window.print()
        }
        return
      }

      const text = format === 'html' ? htmlDocument(title, document.text, assets) : plainText(document.text)
      if (desktop) {
        await invoke('export_text', { name, text, format })
      } else {
        download(name, text, format === 'html' ? 'text/html;charset=utf-8' : 'text/plain;charset=utf-8')
      }
    } finally {
      setPrintData(null)
      setExporting(false)
    }
  }

  async function attachImages(document: Document, files: File[]) {
    if (saving.current.has(document.id) || attaching.current.has(document.id)) return
    if (!document.path) throw new Error('Сначала сохраните Markdown-файл, затем вставьте изображение.')
    const path = document.path
    files.forEach(file => {
      if (!isImageFile(file)) throw new Error('Поддерживаются PNG, JPEG, GIF и WebP.')
      if (file.size > 8 * 1024 * 1024) throw new Error('Размер изображения не должен превышать 8 МБ.')
    })
    attaching.current.add(document.id)
    const snippets: string[] = []
    try {
      showError('')
      for (const file of files) {
        const encoded = await encodeImage(file)
        const relative = await invoke<string>('attach_image', { path, encoded })
        const label = file.name.replace(/\.[^.]+$/, '').replace(/[\\\[\]]/g, '\\$&')
        snippets.push(`![${label || 'Изображение'}](${relative})`)
      }
    } finally {
      attaching.current.delete(document.id)
      const editor = editors.current.get(document.id)
      const state = editor?.state ?? editorStates.current.get(document.id)
      if (state && snippets.length) {
        const at = state.doc.lineAt(state.selection.main.to).to
        const gap = state.lineBreak.repeat(2)
        const prefix = at === 0 ? '' : gap
        const content = prefix + snippets.join(gap) + state.lineBreak
        const changes = state.changes({ from: at, insert: content })
        const edit = { changes, selection: { anchor: changes.mapPos(at, 1) }, scrollIntoView: true, userEvent: 'input' }
        if (editor) {
          editor.dispatch(edit)
          editor.focus()
        } else {
          const stateAfter = state.update(edit).state
          editorStates.current.set(document.id, stateAfter)
          update(current => current.map(item => item.id === document.id ? { ...item, text: stateAfter.sliceDoc() } : item))
        }
      }
    }
  }

  function jumpToHeading(line: number) {
    const editor = active && editors.current.get(active.id)
    if (editor && mode !== 'preview') {
      const from = editor.state.doc.line(Math.min(line, editor.state.doc.lines)).from
      editor.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'start', yMargin: 10 }) })
    }
    const target = preview.current?.querySelector(`[data-outline-line="${line}"]`)
    if (target && preview.current) {
      const area = preview.current
      area.scrollTop += target.getBoundingClientRect().top - area.getBoundingClientRect().top - 10
    }
  }

  async function close(document: Document) {
    if (saving.current.has(document.id) || attaching.current.has(document.id)) return
    if (dirty(document) && !await ask(`Закрыть «${document.name}» без сохранения?`)) return
    if (saving.current.has(document.id) || attaching.current.has(document.id)) return
    const current = documentsRef.current
    const index = current.findIndex(item => item.id === document.id)
    const remaining = current.filter(item => item.id !== document.id)
    editorStates.current.delete(document.id)
    update(() => remaining)
    if (selected === document.id) select(remaining[Math.max(0, index - 1)]?.id ?? '')
  }

  useEffect(() => {
    let current = true
    const [path, sources] = JSON.parse(imageKey) as [string | null, string[]]
    void loadImages(path, sources).then(images => {
      if (current) setLoadedImages({ key: imageKey, images })
    }).catch(console.error)
    return () => { current = false }
  }, [imageKey])

  useEffect(() => {
    const editor = active && editors.current.get(active.id)
    const area = preview.current
    if (!editor || !area || mode !== 'split') return
    let frame = 0
    const synchronize = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const top = editor.scrollDOM.getBoundingClientRect().top - editor.documentTop
        const block = editor.lineBlockAtHeight(Math.max(0, top))
        alignPreview(area, editor.state.doc.lineAt(block.from).number, editor.state.doc.lines)
      })
    }
    editor.scrollDOM.addEventListener('scroll', synchronize, { passive: true })
    return () => {
      editor.scrollDOM.removeEventListener('scroll', synchronize)
      cancelAnimationFrame(frame)
    }
  }, [active?.id, mode, ready])

  useEffect(() => {
    scheduleSession()
  }, [documents, selected, recent, ready])

  useEffect(() => {
    if (!desktop) return
    let stopped = false
    let loading = true
    const restored = invoke<RestoredWorkspace | null>('load_workspace').then(workspace => {
      if (stopped) return
      if (workspace) {
        const { documents, unavailable } = restoreDocuments(workspace)
        update(() => documents)
        recentRef.current = workspace.snapshot.recent
        setRecent(recentRef.current)
        select(workspace.snapshot.active ?? '')
        if (unavailable.length) showError(`Файлы недоступны: ${unavailable.join(', ')}. Доступные черновики восстановлены.`)
      }
      persistenceEnabled.current = true
    }).catch(reason => {
      if (!stopped) showError(`Не удалось загрузить сессию: ${reason}`)
    }).finally(() => {
      loading = false
      if (!stopped) setReady(true)
    })

    const drain = async () => {
      await restored
      if (stopped) return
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
    let closingWindow = false
    const closing = appWindow.onCloseRequested(async event => {
      event.preventDefault()
      if (closingWindow || loading || saving.current.size || attaching.current.size) return
      closingWindow = true
      try {
        try {
          if (!persistenceEnabled.current) throw new Error('Восстановление сессии недоступно.')
          await flushSession.current()
        } catch (reason) {
          report(reason)
          if (documentsRef.current.some(dirty) &&
              !await ask('Не удалось сохранить черновики. Закрыть MDE?')) return
        }
        await appWindow.destroy()
      } catch (reason) { report(reason) }
      finally { closingWindow = false }
    })
    return () => {
      stopped = true
      void events.then(unlisten => unlisten()).catch(report)
      void closing.then(unlisten => unlisten()).catch(report)
    }
  }, [])

  useLayoutEffect(() => {
    localStorage.setItem(themeStorageKey, theme)
    window.document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(() => {
    const root = window.document.documentElement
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
  }, [theme, dark])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!ready || (!event.ctrlKey && !event.metaKey) || event.altKey) return
      if (event.key.toLowerCase() === 'p' && !event.shiftKey) {
        event.preventDefault()
        setQuickOpen(open => !open)
        return
      }
      if (quickOpen) return
      switch (event.key.toLowerCase()) {
        case 'o': event.preventDefault(); void open().catch(report); break
        case 'n': event.preventDefault(); create(); break
        case 's':
          event.preventDefault()
          if (active) void save(active, event.shiftKey).catch(report)
          break
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  })

  if (!ready) return <div className="app"><div className="empty" role="status">Открываем сессию…</div></div>

  return <><div className="app" onDragOver={event => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault()
  }} onDrop={event => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault()
  }}>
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
        <button className="icon" aria-label="Быстрое открытие" title="Быстрое открытие (Ctrl+P)" onClick={() => setQuickOpen(true)}><Search size={16} /></button>
        <button className="icon" aria-label="Новый документ" title="Новый документ (Ctrl+N)" onClick={create}><FilePlus2 size={16} /></button>
      </div>
      <div className="modes toolbar-group" role="group" aria-label="Режим просмотра">
        {([['edit', AlignLeft, 'Текст'], ['split', Columns2, 'Разделить'], ['preview', BookOpen, 'Чтение']] as const).map(([value, Icon, label]) =>
          <button key={value} aria-label={label} title={label} aria-pressed={mode === value} onClick={() => setMode(value)}><Icon size={15} /><span>{label}</span></button>)}
      </div>
      <div className="toolbar-group">
        <button className="action" aria-label="Сохранить" disabled={!active} title="Сохранить (Ctrl+S)" onClick={() => active && void save(active).catch(report)}><Save size={16} /><span>Сохранить</span></button>
        <button className="icon" aria-label="Сохранить как" disabled={!active} title="Сохранить как (Ctrl+Shift+S)" onClick={() => active && void save(active, true).catch(report)}><SaveAll size={16} /></button>
        {active && <details ref={exportMenu} className="toolbar-menu" onKeyDown={event => {
          if (event.key === 'Escape' && event.currentTarget.open) {
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }
        }}>
          <summary className="icon" title="Экспорт документа" aria-label="Экспорт документа"><Download size={16} /></summary>
          <div className="toolbar-options">
            {([['html', 'Веб-страница (.html)'], ['txt', 'Обычный текст (.txt)'], ['pdf', 'Документ PDF (.pdf)']] as const).map(([format, label]) =>
              <button type="button" key={format} disabled={exporting} onClick={() => void exportDocument(active, format).catch(report)}>{label}</button>)}
          </div>
        </details>}
      </div>
      <details className="toolbar-menu theme-menu" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
      }} onKeyDown={event => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.currentTarget.open = false
          event.currentTarget.querySelector('summary')?.focus()
        }
      }}>
        <summary className="icon" aria-label="Тема оформления" title={`Тема оформления — ${themes[theme].label}`}><Palette size={16} /></summary>
        <div className="toolbar-options theme-options" role="group" aria-label="Цветовые темы">
          {themeIds.map(id => <button key={id} type="button" aria-pressed={theme === id} onClick={event => {
            setTheme(id)
            const menu = event.currentTarget.closest('details')
            if (menu) {
              menu.open = false
              menu.querySelector('summary')?.focus()
            }
          }}>
            <span className="theme-swatch" data-theme={id} aria-hidden="true"><i /></span>
            <span className="theme-label">{themes[id].label}</span>
            {theme === id && <Check size={14} aria-hidden="true" />}
          </button>)}
        </div>
      </details>
    </header>
    <div className="workbench">
      {sidebar && <aside className="sidebar">
        <div className="files-label">Открытые документы</div>
        <nav className="document-list" aria-label="Документы">
          {documents.map(document => <button key={document.id} className={'file ' + (document.id === active?.id ? 'current' : '')}
            aria-current={document.id === active?.id ? 'true' : undefined} title={document.name} onClick={() => select(document.id)}><FileText size={15} /><span>{document.name}</span>{dirty(document) && <i aria-label="Есть изменения" />}</button>)}
        </nav>
        {active && <div className="outline">
          <div className="files-label">Оглавление</div>
          {structure.headings.length ? <nav aria-label="Оглавление">
            {structure.headings.map(({ level, line, title }) => (
              <button type="button" className="outline-item" key={line} title={title}
                style={{ paddingInlineStart: 12 + (level - 1) * 8 }}
                onClick={() => jumpToHeading(line)}>{title}</button>
            ))}
          </nav> : <small className="outline-empty">Нет заголовков</small>}
        </div>}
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
      {active?.recovery && <div className="recovery-banner" role="region" aria-label="Восстановление черновика">
        <span>Файл изменился на диске. В редакторе открыт восстановленный черновик.</span>
        <div>
          <button type="button" className="action" onClick={() => resolveRecovery(active, true)}>Открыть обе версии</button>
          <button type="button" className="action" onClick={() => void ask('Отбросить восстановленный черновик?').then(confirmed => {
            if (confirmed) resolveRecovery(active, false)
          }).catch(report)}>Использовать версию с диска</button>
        </div>
      </div>}
      {active ? <div className={'panes ' + mode}>
        <section className="pane editor-pane" hidden={mode === 'preview'} aria-label="Редактор">
          <Editor key={active.id} document={active} dark={dark} editorStates={editorStates.current} editors={editors.current}
            onCursor={scheduleSession}
            onAttach={(document, files) => void attachImages(document, files).catch(report)} onChange={(id, text) =>
            update(current => current.map(document => document.id === id ? { ...document, text } : document))} />
        </section>
        {mode !== 'edit' && <section className="pane preview-pane" aria-label="Предпросмотр">
          <div className="pane-label"><BookOpen size={14} /> Предпросмотр</div>
          <div className="preview-scroll" key={active.id} ref={preview}><article className="prose">
            {active.text.trim() ? <MarkdownContent text={active.text} images={images} preview /> : <p className="placeholder">Начните писать, и здесь появится предпросмотр.</p>}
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
    {quickOpen && <QuickOpen documents={documents} recent={recent}
      onChoose={item => void openQuickItem(item).catch(report)}
      onBrowse={() => { setQuickOpen(false); void open().catch(report) }}
      onDismiss={() => setQuickOpen(false)} />}
  </div>
  {printData && <article className="print-document export-document"><MarkdownContent text={printData.text} images={printData.images} exportLinks /></article>}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)
