import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { loadDirectory, searchFiles } from "../app/catalog"
import { rank } from "../lib/fuzzy"
import type { WorkspaceEntry } from "../protocol/schemas"

export interface FileTreeNode {
  readonly name: string
  readonly path: string
  readonly type: "file" | "directory"
  readonly bytes?: number
  readonly children: FileTreeNode[]
}

export type FlatTreeRow =
  | { readonly kind: "node"; readonly node: FileTreeNode; readonly depth: number; readonly key: string }
  | { readonly kind: "status"; readonly parentPath: string; readonly depth: number; readonly status: "loading" | "empty"; readonly key: string }

export function buildFileTree(entries: readonly WorkspaceEntry[]): FileTreeNode[] {
  const root: FileTreeNode = { name: "", path: "", type: "directory", children: [] }
  const dirs = new Map<string, FileTreeNode>([["", root]])
  const ensure = (path: string): FileTreeNode => {
    const existing = dirs.get(path)
    if (existing !== undefined) return existing
    const slash = path.lastIndexOf("/")
    const parent = ensure(slash < 0 ? "" : path.slice(0, slash))
    const node: FileTreeNode = { name: slash < 0 ? path : path.slice(slash + 1), path, type: "directory", children: [] }
    parent.children.push(node)
    dirs.set(path, node)
    return node
  }
  for (const entry of entries) {
    if (entry.type === "directory") {
      ensure(entry.path)
      continue
    }
    const slash = entry.path.lastIndexOf("/")
    const parent = ensure(slash < 0 ? "" : entry.path.slice(0, slash))
    parent.children.push({
      name: slash < 0 ? entry.path : entry.path.slice(slash + 1),
      path: entry.path,
      type: "file",
      ...(entry.bytes === undefined ? {} : { bytes: entry.bytes }),
      children: [],
    })
  }
  const sort = (node: FileTreeNode): void => {
    node.children.sort((left, right) => (left.type === right.type ? left.name.localeCompare(right.name) : left.type === "directory" ? -1 : 1))
    for (const child of node.children) sort(child)
  }
  sort(root)
  return root.children
}

export function flattenFileTree(
  tree: readonly FileTreeNode[],
  open: ReadonlySet<string>,
  loadingDirs: ReadonlySet<string>,
  loadedDirs: ReadonlySet<string>,
): readonly FlatTreeRow[] {
  const rows: FlatTreeRow[] = []
  const walk = (nodes: readonly FileTreeNode[], depth: number): void => {
    for (const node of nodes) {
      rows.push({ kind: "node", node, depth, key: node.path })
      if (node.type === "directory" && open.has(node.path)) {
        if (node.children.length > 0) {
          walk(node.children, depth + 1)
        } else if (loadingDirs.has(node.path)) {
          rows.push({ kind: "status", parentPath: node.path, depth: depth + 1, status: "loading", key: `loading:${node.path}` })
        } else if (loadedDirs.has(node.path)) {
          rows.push({ kind: "status", parentPath: node.path, depth: depth + 1, status: "empty", key: `empty:${node.path}` })
        }
      }
    }
  }
  walk(tree, 0)
  return rows
}

/**
 * Shared lazy-loading workspace file tree state used by both the IDE sidebar (`IdeSidebar.tsx`)
 * and the thread inspector (`FilesPane.tsx`).
 */
export function useLazyFileTree({
  threadId,
  projectId,
  folder,
  entries,
  reload,
}: {
  readonly threadId: string | undefined
  readonly projectId?: string
  readonly folder?: string
  readonly entries: readonly WorkspaceEntry[]
  readonly reload: () => void
}) {
  const [extraEntries, setExtraEntries] = useState<ReadonlyMap<string, WorkspaceEntry>>(() => new Map())
  const [loadingDirs, setLoadingDirs] = useState<ReadonlySet<string>>(() => new Set())
  const [loadedDirs, setLoadedDirs] = useState<ReadonlySet<string>>(() => new Set())
  const genRef = useRef(0)

  useEffect(() => {
    genRef.current += 1
    setExtraEntries(new Map())
    setLoadingDirs(new Set())
    setLoadedDirs(new Set())
  }, [threadId, projectId, folder])

  const allEntries = useMemo(() => {
    if (extraEntries.size === 0) return entries
    const byPath = new Map<string, WorkspaceEntry>()
    for (const entry of entries) byPath.set(entry.path, entry)
    for (const entry of extraEntries.values()) byPath.set(entry.path, entry)
    return [...byPath.values()]
  }, [entries, extraEntries])

  const tree = useMemo(() => buildFileTree(allEntries), [allEntries])

  const loadDir = useCallback(
    (path: string): void => {
      if (projectId === undefined || loadingDirs.has(path) || loadedDirs.has(path)) return
      const gen = genRef.current
      setLoadingDirs((prev) => new Set(prev).add(path))
      void loadDirectory(threadId, projectId, path, folder)
        .then((res) => {
          if (genRef.current !== gen) return
          if (res.entries.length > 0) {
            setExtraEntries((prev) => {
              const next = new Map(prev)
              for (const entry of res.entries) next.set(entry.path, entry)
              return next
            })
          }
          setLoadedDirs((prev) => new Set(prev).add(path))
        })
        .catch(() => {
          if (genRef.current !== gen) return
          setLoadedDirs((prev) => new Set(prev).add(path))
        })
        .finally(() => {
          if (genRef.current !== gen) return
          setLoadingDirs((prev) => {
            if (!prev.has(path)) return prev
            const next = new Set(prev)
            next.delete(path)
            return next
          })
        })
    },
    [threadId, projectId, folder, loadingDirs, loadedDirs],
  )

  const resetAndReload = useCallback((): void => {
    genRef.current += 1
    setExtraEntries(new Map())
    setLoadingDirs(new Set())
    setLoadedDirs(new Set())
    reload()
  }, [reload])

  return { allEntries, tree, loadingDirs, loadedDirs, loadDir, resetAndReload }
}

/**
 * Ranks already-loaded files immediately, and when the workspace index was truncated, also
 * queries the engine (`workspace.list` with `query`) so deep files beyond the initial walk are
 * found by quick-filter inputs.
 */
export function useFileSearch({
  threadId,
  projectId,
  folder,
  query,
  truncated,
  localEntries,
  limit,
}: {
  readonly threadId: string | undefined
  readonly projectId?: string
  readonly folder?: string
  readonly query: string
  readonly truncated: boolean
  readonly localEntries: readonly WorkspaceEntry[]
  readonly limit: number
}): { readonly matches: readonly WorkspaceEntry[] | undefined; readonly searching: boolean } {
  const trimmed = query.trim()
  const [remote, setRemote] = useState<readonly WorkspaceEntry[]>([])
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    if (!truncated || projectId === undefined || trimmed.length === 0) {
      setRemote([])
      setSearching(false)
      return
    }
    let live = true
    setSearching(true)
    void searchFiles(threadId, projectId, trimmed, folder)
      .then((res) => {
        if (live) setRemote(res.entries)
      })
      .catch(() => {
        if (live) setRemote([])
      })
      .finally(() => {
        if (live) setSearching(false)
      })
    return () => {
      live = false
    }
  }, [threadId, projectId, folder, trimmed, truncated])

  const matches = useMemo(() => {
    if (trimmed.length === 0) return undefined
    const byPath = new Map<string, WorkspaceEntry>()
    for (const entry of localEntries) if (entry.type === "file") byPath.set(entry.path, entry)
    for (const entry of remote) if (entry.type === "file") byPath.set(entry.path, entry)
    return rank(trimmed, [...byPath.values()], (entry) => entry.path, limit)
  }, [trimmed, localEntries, remote, limit])

  return { matches, searching }
}
