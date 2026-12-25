import { HostError } from "../host"
import { GitDiffSchema, parseOr, type GitDiffFile } from "../protocol/schemas"
import { threadRpc } from "./engines"
import { workspaceFileRpc, type FileWorkspace } from "./workspaceFiles"

export async function readFileChange(owner: string | FileWorkspace, path: string): Promise<GitDiffFile | undefined> {
  const params = { scope: "head", paths: [path], contextLines: 3, maxFiles: 1, maxBytes: 512 * 1_024, includeUntracked: true }
  const value = typeof owner === "string" ? await threadRpc(owner, "git.diff", params) : (await workspaceFileRpc(owner, "git.diff", params)).value
  const diff = parseOr(GitDiffSchema, value)
  if (diff === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "The engine returned changes this app cannot read.")
  return diff.files.find((file) => file.path === path || file.originalPath === path)
}
