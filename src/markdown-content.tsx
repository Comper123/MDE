import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import codeStyles from './code-colors.css?raw'
import exportStyles from './export.css?raw'
import { markPreviewLines } from './markdown-navigation'

export type DocumentImages = Record<string, string>

export function MarkdownContent({ text, exportLinks = false, highlight = true, images, preview = false }: {
  text: string
  exportLinks?: boolean
  highlight?: boolean
  images?: DocumentImages
  preview?: boolean
}) {
  return <ReactMarkdown
    remarkPlugins={[remarkGfm]}
    rehypePlugins={[...(highlight ? [rehypeHighlight] : []), ...(preview ? [markPreviewLines] : [])]}
    skipHtml
    components={{
      a: ({ children, href }) => exportLinks && href
        ? <a href={href}>{children}</a>
        : <span className="markdown-link" title={href}>{children}</span>,
      img: ({ alt, src, title }) => typeof src === 'string' && images && Object.hasOwn(images, src)
        ? <img src={images[src]} alt={alt ?? ''} title={title} />
        : <span className="image-placeholder">{alt || 'Изображение'}</span>,
    }}
  >{text}</ReactMarkdown>
}

export function htmlDocument(name: string, text: string, images: DocumentImages) {
  return '<!doctype html>\n' + renderToStaticMarkup(
    <html lang="ru">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{name}</title>
        <style>{codeStyles + exportStyles}</style>
      </head>
      <body><article className="export-document"><MarkdownContent text={text} images={images} exportLinks /></article></body>
    </html>,
  )
}

export function plainText(markdown: string) {
  const markup = renderToStaticMarkup(<MarkdownContent text={markdown} exportLinks highlight={false} />)
  const { body } = new DOMParser().parseFromString(markup, 'text/html')

  function read(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
    if (!(node instanceof Element)) return ''
    switch (node.tagName) {
      case 'PRE': return (node.textContent ?? '').replace(/\n$/, '')
      case 'BR': return '\n'
      case 'HR': return '────────────────'
      case 'INPUT': return node.hasAttribute('checked') ? '[x]' : '[ ]'
      case 'BODY':
      case 'BLOCKQUOTE':
        return Array.from(node.children, read).filter(Boolean).join('\n\n')
      case 'OL':
      case 'UL':
      case 'TABLE':
      case 'THEAD':
      case 'TBODY':
        return Array.from(node.children, read).filter(Boolean).join('\n')
      case 'LI': {
        const list = node.parentElement
        const prefix = list?.tagName === 'OL'
          ? `${Number(list.getAttribute('start') ?? 1) + Array.from(list.children).indexOf(node)}) `
          : '• '
        const children = Array.from(node.childNodes)
        const ownText = children.filter(child => !(child instanceof Element && /^(UL|OL)$/.test(child.tagName)))
          .map(read).join('').trim()
        const nested = children.filter(child => child instanceof Element && /^(UL|OL)$/.test(child.tagName))
          .map(child => read(child).trim().split('\n').map(line => '  ' + line).join('\n')).join('\n')
        return prefix + ownText + (nested ? '\n' + nested : '')
      }
      case 'TR': return Array.from(node.children, read).join('\t')
    }
    return Array.from(node.childNodes, read).join('')
  }

  const text = read(body)
  return text ? text + '\n' : ''
}
