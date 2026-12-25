import { beforeEach, describe, expect, test } from "bun:test"
import { EditorState } from "@codemirror/state"
import {
  appendIdeDraftReference,
  closeIdeTab,
  enterIdeMode,
  exitIdeMode,
  ideTabKey,
  MAX_IDE_TABS,
  openIdeBottomTab,
  openIdeFile,
  resetIdeStateForTest,
  resolveIdeThreadId,
  sanitizeIdePath,
  sanitizeRenameIdentifier,
  setActiveIdeTab,
  setIdeQuickOpen,
  setIdeSplitTab,
  setIdeTabDirty,
  toggleWorkspaceMode,
  useIde,
} from "../src/app/ide"
import { defaultState, parseState, type Project, type ThreadMeta } from "../src/app/persist"
import { get, set, useApp } from "../src/app/store"
import { sanitizeLspText } from "../src/ui/inspector/codeEditor"
import { languageFor } from "../src/ui/inspector/editor/languages"
import { diagnosticsField, setDiagnosticsEffect, syntaxDiagnostics } from "../src/ui/inspector/editor/lspExtensions"
import { isIdeHtmlPath, isIdeMarkdownPath } from "../src/ui/ide/workspace/shared"
import { createBufferDiagnostics, parseDiagnostics, type BufferDiagnostics } from "../src/ui/ide/workspace/useBufferDiagnostics"

const PROJECT: Project = { id: "p1", path: "/code/app", name: "app", git: true, addedAt: 1 }
const THREAD_OLD: ThreadMeta = { id: "t1", projectId: "p1", title: "Old", titled: true, createdAt: 1, updatedAt: 10, mode: "agent", permission: "ask", backend: "native" }
const THREAD_NEW: ThreadMeta = { id: "t2", projectId: "p1", title: "New", titled: true, createdAt: 2, updatedAt: 20, mode: "agent", permission: "ask", backend: "native" }
const THREAD_ARCHIVED: ThreadMeta = { id: "t3", projectId: "p1", title: "Archived", titled: true, createdAt: 3, updatedAt: 30, mode: "agent", permission: "ask", backend: "native", archived: true }

beforeEach(() => {
  resetIdeStateForTest()
  const base = defaultState()
  set({
    projects: [PROJECT],
    threads: [THREAD_OLD, THREAD_NEW, THREAD_ARCHIVED],
    drafts: {},
    layout: { ...base.layout, activeProjectId: PROJECT.id, activeThreadId: undefined },
  })
})

describe("IDE buffers", () => {
  test("offers HTML preview for HTML documents only", () => {
    expect(["index.html", "docs/About.HTM", "PAGE.HTML"].every(isIdeHtmlPath)).toBe(true)
    expect(["file.html.ts", "page.vue", "icon.svg", "README.md"].some(isIdeHtmlPath)).toBe(false)
  })

  test("recognizes Markdown files for preview", () => {
    expect(["docs/README.MD", "intro.markdown", "guide.mdx"].every(isIdeMarkdownPath)).toBe(true)
    expect(isIdeMarkdownPath("intro.md.ts")).toBe(false)
  })

  test("underlines zero-width FCG errors at the end of the line", () => {
    const doc = "const value ="
    const state = EditorState.create({ doc, extensions: [diagnosticsField] })
    const items = parseDiagnostics([{
      path: "/scratch/a.ts", severity: "error", code: 1109, message: "Expression expected.",
      line: 1, col: doc.length + 1, end_line: 1, end_col: doc.length + 1,
    }], "a.ts")
    expect(items[0]?.path).toBe("a.ts")
    const updated = state.update({ effects: setDiagnosticsEffect.of(items) }).state
    expect(updated.field(diagnosticsField).entries[0]).toMatchObject({ from: doc.length - 1, to: doc.length, code: "1109" })
  })

  test("only a valid empty response means no FCG problems", () => {
    expect(parseDiagnostics([], "a.ts")).toEqual([])
    expect(() => parseDiagnostics({ error: "missing server" }, "a.ts")).toThrow("invalid diagnostics")
  })

  test("waits for TypeScript's semantic update after restoring an initializer", async () => {
    const schedule = createBufferDiagnostics()
    const path = "src/main.tsx"
    const broken = "const SPLASH_REMOVE_MS  1_000"
    const fixed = "const SPLASH_REMOVE_MS = 1_000"
    const syntax = { path, line: 1, col: 24, end_line: 1, end_col: 25, severity: "error", code: "1005", message: "',' expected." }
    const stale = { path, line: 1, col: 7, end_line: 1, end_col: 23, severity: "error", code: "7005", message: "Variable implicitly has an 'any' type." }
    const requests: (string | undefined)[] = []
    const check = async (text: string) => {
      const reports: BufferDiagnostics[] = []
      await new Promise<void>((resolve) => {
        const cancel = schedule({
          key: path, path, root: PROJECT.path, text, enabled: true, truncated: false,
          editor: { syntaxDiagnostics: async () => text === broken ? [syntax] : [] },
          fetch: async (request) => {
            requests.push(request.text)
            if (request.text === broken) return [syntax]
            return requests.filter((value) => value === fixed).length <= 2 ? [stale] : []
          },
          report: (result) => {
            reports.push(result)
            if (!result.pending) {
              cancel()
              resolve()
            }
          },
        })
      })
      return reports
    }
    expect((await check(broken)).at(-1)?.items).toEqual([syntax])
    const reports = await check(fixed)
    expect(reports.flatMap((result) => result.items)).toEqual([])
    expect(requests.slice(-3)).toEqual([fixed, fixed, fixed])
    expect(reports.at(-1)?.error).toBeUndefined()
  })

  test("reports and clears HTML parser errors without a language server", async () => {
    const path = "index.html"
    const extensions = [await languageFor(path)]
    const check = (doc: string) => syntaxDiagnostics(EditorState.create({ doc, extensions }), path)
    expect(check("<main>\n</div>")).toContainEqual(expect.objectContaining({ line: 2, severity: "error", message: "Mismatched closing tag." }))
    expect(check("<main>\n</main>")).toEqual([])
  })
})

describe("sanitizeIdePath", () => {
  test("accepts clean workspace-relative paths", () => {
    expect(sanitizeIdePath("src/app/ide.ts")).toBe("src/app/ide.ts")
    expect(sanitizeIdePath("  README.md  ")).toBe("README.md")
  })

  test("rejects traversal, absolute paths, backslashes, control chars, and bidi overrides", () => {
    expect(sanitizeIdePath("")).toBeNull()
    expect(sanitizeIdePath("   ")).toBeNull()
    expect(sanitizeIdePath("/etc/passwd")).toBeNull()
    expect(sanitizeIdePath("../secret.env")).toBeNull()
    expect(sanitizeIdePath("src/../../secret.env")).toBeNull()
    expect(sanitizeIdePath("./src/index.ts")).toBeNull()
    expect(sanitizeIdePath("src//index.ts")).toBeNull()
    expect(sanitizeIdePath("src\\index.ts")).toBeNull()
    expect(sanitizeIdePath("src/file\0.ts")).toBeNull()
    expect(sanitizeIdePath("src/file\u202Ets.exe")).toBeNull()
    expect(sanitizeIdePath("a".repeat(1025))).toBeNull()
  })
})

describe("LSP & rename sanitizers", () => {
  test("sanitizeRenameIdentifier accepts valid identifiers and rejects injection/invalid names", () => {
    expect(sanitizeRenameIdentifier("fooBar_1$")).toBe("fooBar_1$")
    expect(sanitizeRenameIdentifier("  mySymbol  ")).toBe("mySymbol")
    expect(sanitizeRenameIdentifier("")).toBeNull()
    expect(sanitizeRenameIdentifier("123abc")).toBeNull()
    expect(sanitizeRenameIdentifier("foo; rm -rf /")).toBeNull()
    expect(sanitizeRenameIdentifier("foo\nbar")).toBeNull()
    expect(sanitizeRenameIdentifier("a".repeat(129))).toBeNull()
  })

  test("sanitizeLspText strips control and bidi override characters and bounds length", () => {
    expect(sanitizeLspText("hello\u0000\u202Eworld\nline2", 100)).toBe("helloworld\nline2")
    expect(sanitizeLspText("x".repeat(50), 10)).toBe("x".repeat(10) + "…")
  })
})

describe("IDE tab management", () => {
  test("opens, activates, jumps, and closes tabs cleanly", () => {
    expect(openIdeFile("t1", "src/a.ts", 12)).toBe(true)
    expect(openIdeFile("t1", "../bad.ts")).toBe(false)
    expect(openIdeFile("t1", "src/b.ts")).toBe(true)

    const keyA = ideTabKey("t1", "src/a.ts")
    const keyB = ideTabKey("t1", "src/b.ts")
    expect(useIde.getState().activeTabKey).toBe(keyB)

    // Re-opening an existing tab activates it and bumps jumpNonce when a line is given.
    expect(openIdeFile("t1", "src/a.ts", 42)).toBe(true)
    const afterJump = useIde.getState()
    expect(afterJump.activeTabKey).toBe(keyA)
    expect(afterJump.openTabs.find((tab) => tab.key === keyA)?.line).toBe(42)
    expect(afterJump.openTabs.find((tab) => tab.key === keyA)?.jumpNonce).toBe(2)

    // Closing the active tab falls back to its neighbour.
    closeIdeTab(keyA)
    expect(useIde.getState().activeTabKey).toBe(keyB)
    closeIdeTab(keyB)
    expect(useIde.getState().activeTabKey).toBeUndefined()
    expect(useIde.getState().openTabs).toHaveLength(0)
  })

  test("closing other tabs keeps the targeted file and collapses the split", () => {
    for (const path of ["a.ts", "b.ts", "c.ts"]) openIdeFile("t1", path)
    const keep = ideTabKey("t1", "b.ts")
    setIdeSplitTab(keep)
    setIdeTabDirty(keep, true)
    closeIdeTab(keep, "others")
    expect(useIde.getState().openTabs.map((tab) => tab.key)).toEqual([keep])
    expect(useIde.getState().activeTabKey).toBe(keep)
    expect(useIde.getState().splitTabKey).toBeUndefined()
    expect(useIde.getState().openTabs[0]?.dirty).toBe(true)
  })

  test("close all waits for one discard confirmation and leaves later tabs alone", () => {
    for (const path of ["a.ts", "b.ts", "c.ts"]) openIdeFile("t1", path)
    const first = ideTabKey("t1", "a.ts")
    setIdeTabDirty(first, true)
    setIdeTabDirty(ideTabKey("t1", "c.ts"), true)
    closeIdeTab(first, "all")
    const dialog = get().dialog
    if (dialog?.kind !== "confirm") throw new Error("Expected discard confirmation")
    expect(dialog.body).toContain("a.ts")
    expect(dialog.body).toContain("c.ts")
    expect(useIde.getState().openTabs).toHaveLength(3)
    set({ dialog: undefined })
    openIdeFile("t1", "later.ts")
    dialog.onConfirm()
    expect(useIde.getState().openTabs.map((tab) => tab.path)).toEqual(["later.ts"])
    closeIdeTab(ideTabKey("t1", "later.ts"), "all")
    expect(useIde.getState().openTabs).toHaveLength(0)
    expect(useIde.getState().activeTabKey).toBeUndefined()
  })

  test("evicts oldest clean tab when hitting MAX_IDE_TABS while preserving dirty tabs", () => {
    for (let i = 0; i < MAX_IDE_TABS; i++) {
      openIdeFile("t1", `src/file-${String(i)}.ts`)
    }
    const dirtyKey = ideTabKey("t1", "src/file-0.ts")
    setIdeTabDirty(dirtyKey, true)
    setActiveIdeTab(ideTabKey("t1", "src/file-1.ts"))

    openIdeFile("t1", "src/overflow.ts")
    const tabs = useIde.getState().openTabs
    expect(tabs).toHaveLength(MAX_IDE_TABS)
    // file-0 is dirty, file-1 is active -> file-2 must be evicted first.
    expect(tabs.some((tab) => tab.key === dirtyKey)).toBe(true)
    expect(tabs.some((tab) => tab.key === ideTabKey("t1", "src/file-1.ts"))).toBe(true)
    expect(tabs.some((tab) => tab.key === ideTabKey("t1", "src/file-2.ts"))).toBe(false)
    expect(tabs.some((tab) => tab.key === ideTabKey("t1", "src/overflow.ts"))).toBe(true)
  })

  test("manages split editor pane without duplicating the active tab", () => {
    openIdeFile("t1", "src/a.ts")
    openIdeFile("t1", "src/b.ts")
    const keyA = ideTabKey("t1", "src/a.ts")
    const keyB = ideTabKey("t1", "src/b.ts")

    setIdeSplitTab(keyA)
    expect(useIde.getState().splitTabKey).toBe(keyA)

    // Activating the split tab as primary clears splitTabKey to avoid duplicate panes.
    setActiveIdeTab(keyA)
    expect(useIde.getState().activeTabKey).toBe(keyA)
    expect(useIde.getState().splitTabKey).toBeUndefined()

    // Closing the split tab clears splitTabKey.
    setIdeSplitTab(keyB)
    expect(useIde.getState().splitTabKey).toBe(keyB)
    closeIdeTab(keyB)
    expect(useIde.getState().splitTabKey).toBeUndefined()
  })
})

describe("IDE panels, Quick Open, and Ask Agent bridge", () => {
  test("openIdeBottomTab opens the bottom panel on the chosen tab", () => {
    openIdeBottomTab("problems")
    expect(useIde.getState().terminalOpen).toBe(true)
    expect(useIde.getState().bottomTab).toBe("problems")
  })

  test("setIdeQuickOpen toggles Quick Open and exitIdeMode closes it", () => {
    setIdeQuickOpen(true)
    expect(useIde.getState().quickOpen).toBe(true)
    exitIdeMode()
    expect(useIde.getState().quickOpen).toBe(false)
  })

  test("appendIdeDraftReference formats single-line and range references and opens the Harness dock", () => {
    expect(appendIdeDraftReference("t1", "../escape.ts", 5)).toBe(false)
    expect(appendIdeDraftReference("t1", "src/app/ide.ts", 12)).toBe(true)
    expect(get().drafts["t1"]).toBe("@src/app/ide.ts:L12 ")
    expect(useIde.getState().dockOpen).toBe(true)

    expect(appendIdeDraftReference("t1", "src/app/ide.ts", 20, 35)).toBe(true)
    expect(get().drafts["t1"]).toBe("@src/app/ide.ts:L12 @src/app/ide.ts:L20-L35 ")
  })
})

describe("IDE mode & thread resolution", () => {
  test("resolves newest non-archived thread in the active project when no thread is active", () => {
    expect(resolveIdeThreadId()).toBe("t2")
  })

  test("enterIdeMode, exitIdeMode, and toggleWorkspaceMode update persisted layout mode", () => {
    enterIdeMode({ threadId: "t1", path: "src/index.ts", line: 7 })
    expect(useApp.getState().layout.workspaceMode).toBe("ide")
    expect(useApp.getState().layout.activeThreadId).toBe("t1")
    expect(useIde.getState().activeTabKey).toBe(ideTabKey("t1", "src/index.ts"))

    toggleWorkspaceMode()
    expect(useApp.getState().layout.workspaceMode).toBe("harness")

    toggleWorkspaceMode()
    expect(useApp.getState().layout.workspaceMode).toBe("ide")

    exitIdeMode()
    expect(useApp.getState().layout.workspaceMode).toBe("harness")
  })

  test("persist schema round-trips workspaceMode and drops invalid values", () => {
    const valid = parseState({ version: 1, projects: [], threads: [], prefs: {}, layout: { workspaceMode: "ide" } })
    expect(valid.layout.workspaceMode).toBe("ide")

    const invalid = parseState({ version: 1, projects: [], threads: [], prefs: {}, layout: { workspaceMode: "invalid" } })
    expect(invalid.layout.workspaceMode).toBeUndefined()
  })
})
