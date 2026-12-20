/**
 * Builds the `runraild` headless supervisor daemon and stages it into `src-tauri/binaries/`
 * under the Tauri target-triple naming convention.
 *
 *   bun scripts/runraild.ts
 *   bun scripts/runraild.ts --target x86_64-apple-darwin
 */

import { copyFileSync, existsSync, mkdirSync, chmodSync } from "node:fs"
import { join, resolve } from "node:path"

const HOST_TRIPLES: Readonly<Record<string, string>> = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc",
}

const root = resolve(import.meta.dir, "..")
const flag = process.argv.indexOf("--target")
const triple = flag === -1 ? HOST_TRIPLES[`${process.platform}-${process.arch}`] : process.argv[flag + 1]
if (!triple) {
  throw new Error(`no runraild target for ${process.platform}-${process.arch}`)
}

const ext = triple.includes("windows") ? ".exe" : ""
const args = ["build", "--release", "--offline", "--manifest-path", join(root, "runraild", "Cargo.toml")]
if (flag !== -1) {
  args.push("--target", triple)
}

const build = Bun.spawn(["cargo", ...args], { cwd: root, stdout: "inherit", stderr: "inherit" })
const status = await build.exited
if (status !== 0) process.exit(status)

const built = flag === -1
  ? join(root, "runraild", "target", "release", `runraild${ext}`)
  : join(root, "runraild", "target", triple, "release", `runraild${ext}`)
if (!existsSync(built)) {
  throw new Error(`expected runraild binary at ${built}`)
}

const outDir = join(root, "src-tauri", "binaries")
mkdirSync(outDir, { recursive: true })
const outfile = join(outDir, `runraild-${triple}${ext}`)
copyFileSync(built, outfile)
if (!ext) chmodSync(outfile, 0o755)
console.log(`runraild built and staged: ${outfile}`)
