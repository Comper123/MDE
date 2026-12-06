import { EditorSelection } from '@codemirror/state'
import type { Command, EditorView } from '@codemirror/view'
import { isolateHistory } from '@codemirror/commands'

const formatEdit = {
  annotations: isolateHistory.of('full'),
  userEvent: 'input.format',
  scrollIntoView: true,
}

export function wrapInline(marker: string): Command {
  return view => {
    const { state } = view
    view.dispatch(state.changeByRange(range => {
      const { from, to, empty } = range
      const text = state.sliceDoc(from, to)
      const size = marker.length
      if (text.length > size * 2 && text.startsWith(marker) && text.endsWith(marker)) {
        const inner = text.slice(size, -size)
        return { changes: { from, to, insert: inner }, range: EditorSelection.range(from, to - size * 2) }
      }
      if (from >= size && to + size <= state.doc.length &&
          state.sliceDoc(from - size, from) === marker && state.sliceDoc(to, to + size) === marker) {
        return {
          changes: { from: from - size, to: to + size, insert: text },
          range: EditorSelection.range(from - size, to - size),
        }
      }
      return {
        changes: { from, to, insert: marker + text + marker },
        range: empty ? EditorSelection.cursor(from + size) : EditorSelection.range(from + size, to + size),
      }
    }), formatEdit)
    return true
  }
}

export const insertLink: Command = view => {
  const { state } = view
  view.dispatch(state.changeByRange(({ from, to, empty }) => {
    const label = (empty ? 'текст ссылки' : state.sliceDoc(from, to))
      .replace(/\r?\n/g, ' ').replace(/[\\\[\]]/g, '\\$&')
    const url = 'https://example.com'
    const start = empty ? from + 1 : from + label.length + 3
    return {
      changes: { from, to, insert: `[${label}](${url})` },
      range: EditorSelection.range(start, start + (empty ? label.length : url.length)),
    }
  }), formatEdit)
  return true
}

function selectedLines(view: EditorView) {
  const { doc, selection } = view.state
  const { from, to, empty } = selection.main
  const first = doc.lineAt(from)
  const last = doc.lineAt(!empty && doc.lineAt(to).from === to ? to - 1 : to)
  return { first, last }
}

function linePrefix(prefix: (index: number) => string, marker: RegExp, replace = marker): Command {
  return view => {
    const { state } = view
    const { first, last } = selectedLines(view)
    const lines = Array.from({ length: last.number - first.number + 1 }, (_, index) => state.doc.line(first.number + index))
    const nonBlank = lines.filter(line => line.text.trim())
    const removing = nonBlank.length > 0 && nonBlank.every(line => marker.test(line.text.trimStart()))
    let index = 0
    const changes = state.changes(lines.flatMap(line => {
      if (lines.length > 1 && !line.text.trim()) return []
      const content = line.text.trimStart()
      const from = line.from + line.length - content.length
      const existing = content.match(removing ? marker : replace)?.[0] ?? ''
      return { from, to: from + existing.length, insert: removing ? '' : prefix(index++) }
    }))
    view.dispatch({
      changes,
      selection: state.selection.map(changes, 1),
      ...formatEdit,
    })
    return true
  }
}

export function heading(level: number) {
  const hash = '#'.repeat(level)
  return linePrefix(() => hash + ' ', new RegExp(`^${hash}(?:[ \t]+|$)`), /^#{1,6}(?:[ \t]+|$)/)
}

const listMarker = /^(?:[-+*][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+)/
export const bulletList = linePrefix(() => '- ', /^[-+*](?![ \t]+\[[ xX]\][ \t])[ \t]+/, listMarker)
export const numberedList = linePrefix(index => `${index + 1}. `, /^\d+[.)][ \t]+/, listMarker)
export const taskList = linePrefix(() => '- [ ] ', /^[-+*][ \t]+\[[ xX]\][ \t]+/, listMarker)
export const quote = linePrefix(() => '> ', /^>[ \t]?/)

export const codeBlock: Command = view => {
  const { state } = view
  const { first, last } = selectedLines(view)
  const content = state.sliceDoc(first.from, last.to)
  let longestRun = 2
  for (const match of content.matchAll(/`+/g)) longestRun = Math.max(longestRun, match[0].length)
  const fence = '`'.repeat(longestRun + 1)
  const start = first.from + fence.length + 1
  view.dispatch({
    changes: { from: first.from, to: last.to, insert: [fence, content, fence].join(state.lineBreak) },
    selection: EditorSelection.range(start, start + last.to - first.from),
    ...formatEdit,
  })
  return true
}

function insertBlock(lines: string[], selectedText = ''): Command {
  return view => {
    const { state } = view
    const { last } = selectedLines(view)
    const before = last.text.trim() ? 2 : Number(last.number > 1 && !!state.doc.line(last.number - 1).text.trim())
    const prefix = state.lineBreak.repeat(before)
    const suffix = state.lineBreak.repeat(last.number < state.doc.lines ? 1 : 2)
    const start = last.to + before
    const selection = selectedText
      ? EditorSelection.range(start + lines[0].indexOf(selectedText), start + lines[0].indexOf(selectedText) + selectedText.length)
      : EditorSelection.cursor(start + lines[0].length + 1)
    view.dispatch({
      changes: { from: last.to, insert: prefix + lines.join(state.lineBreak) + suffix },
      selection,
      ...formatEdit,
    })
    return true
  }
}

export const table = insertBlock(['| Столбец 1 | Столбец 2 |', '| --- | --- |', '|     |     |'], 'Столбец 1')
export const separator = insertBlock(['---'])
