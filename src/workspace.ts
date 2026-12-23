export type FileData = { name: string; path: string | null; text: string }
export type Document = FileData & { id: string; saved: string; cursor?: number; recovery?: FileData }
export type RecentFile = { name: string; path: string }

export type WorkspaceSnapshot = {
  version: 1
  active: string | null
  tabs: {
    id: string
    name: string
    path: string | null
    cursor: number
    draft: { text: string; base: string } | null
  }[]
  recent: RecentFile[]
}

export type RestoredWorkspace = { snapshot: WorkspaceSnapshot; disk: (FileData | null)[] }

export function restoreDocuments({ snapshot, disk }: RestoredWorkspace) {
  const documents: Document[] = []
  const unavailable: string[] = []

  snapshot.tabs.forEach((tab, index) => {
    const file = disk[index]
    const { id, name, cursor, draft } = tab
    if (tab.path && !file) unavailable.push(name)
    if (!file) {
      if (draft) documents.push({ id, name, cursor, path: null, text: draft.text, saved: draft.base })
      return
    }
    if (!draft || file.text === draft.text) {
      documents.push({ ...file, id, cursor, saved: file.text })
      return
    }
    documents.push({
      ...file,
      id,
      cursor,
      text: draft.text,
      saved: draft.base,
      recovery: file.text !== draft.base ? file : undefined,
    })
  })
  return { documents, unavailable }
}

export function displayPath(path: string) {
  if (path.startsWith('\\\\?\\UNC\\')) return '\\\\' + path.slice(8)
  return path.startsWith('\\\\?\\') ? path.slice(4) : path
}
