import type { Element, Root, RootContent } from 'hast'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkRehype)

function label(node: RootContent): string {
  if (node.type === 'text') return node.value
  if (node.type !== 'element') return ''
  if (node.tagName === 'img') return String(node.properties.alt ?? '')
  return node.children.map(label).join('')
}

export function documentStructure(text: string) {
  const headings: { level: number; line: number; title: string }[] = []
  const images = new Set<string>()
  const tree = parser.runSync(parser.parse(text))
  visit(tree, 'element', node => {
    const line = node.position?.start.line
    if (line && /^h[1-6]$/.test(node.tagName)) {
      const title = label(node).trim()
      if (title) headings.push({ line, level: Number(node.tagName[1]), title })
    }
    if (node.tagName === 'img' && typeof node.properties.src === 'string') {
      images.add(node.properties.src)
    }
  })
  return { headings, sources: [...images] }
}

export function markPreviewLines() {
  return (tree: Root) => {
    function mark(node: Element, attribute: string) {
      const line = node.position?.start.line
      if (line) node.properties[attribute] = line
    }
    for (const node of tree.children) {
      if (node.type === 'element') mark(node, 'data-source-line')
    }
    visit(tree, 'element', node => {
      if (/^h[1-6]$/.test(node.tagName)) mark(node, 'data-outline-line')
    })
  }
}

export function alignPreview(preview: HTMLElement, line: number, total: number) {
  const bounds = preview.getBoundingClientRect()
  const anchors = Array.from(preview.querySelectorAll<HTMLElement>('[data-source-line]'), element => ({
    line: Number(element.dataset.sourceLine),
    top: Math.max(0, element.getBoundingClientRect().top - bounds.top + preview.scrollTop),
  }))
  const index = anchors.findIndex(anchor => anchor.line > line)
  const before = anchors[index < 0 ? anchors.length - 1 : index - 1] ?? { line: 1, top: 0 }
  const after = anchors[index] ?? { line: total, top: preview.scrollHeight }
  const fraction = (line - before.line) / Math.max(1, after.line - before.line)
  preview.scrollTop = before.top + (after.top - before.top) * fraction
}
