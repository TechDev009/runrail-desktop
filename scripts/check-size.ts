#!/usr/bin/env bun
/**
 * File-size ratchet for src/ (.ts, .tsx, .css).
 *
 * Fails if:
 * - A new file reaches or exceeds the limit (default 1000 lines) and is not in scripts/size-baseline.json.
 * - An existing baseline monolith grows past its recorded ceiling.
 *
 * Prints a note when a baseline file shrinks so the baseline can be tightened.
 * Run with `--update` after intentionally shrinking files to lock in lower ceilings.
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"

interface Baseline {
  readonly limit: number
  readonly files: Record<string, number>
}

const ROOT = process.cwd()
const BASELINE_PATH = join(ROOT, "scripts/size-baseline.json")
const SRC_DIR = join(ROOT, "src")
const DEFAULT_LIMIT = 1000
const UPDATE = process.argv.includes("--update")

function countLines(filePath: string): number {
  return readFileSync(filePath, "utf8").split("\n").length
}

function collectFiles(dir: string, acc: Map<string, number>): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) collectFiles(full, acc)
    else if (/\.(ts|tsx|css)$/.test(name)) acc.set(relative(ROOT, full), countLines(full))
  }
}

const baseline: Baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Baseline
const limit = baseline.limit || DEFAULT_LIMIT
const current = new Map<string, number>()
collectFiles(SRC_DIR, current)

if (UPDATE) {
  const nextFiles: Record<string, number> = {}
  for (const [file, lines] of [...current.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    if (lines >= limit) nextFiles[file] = lines
  }
  writeFileSync(BASELINE_PATH, JSON.stringify({ limit, files: nextFiles }, null, 2) + "\n")
  console.log(`Updated scripts/size-baseline.json (${Object.keys(nextFiles).length} files >= ${limit} lines).`)
  process.exit(0)
}

const violations: string[] = []
const shrunk: string[] = []

for (const [file, lines] of [...current.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
  const ceiling = baseline.files[file]
  if (ceiling === undefined) {
    if (lines >= limit) violations.push(`NEW MONOLITH: ${file} (${lines} lines >= ${limit})`)
  } else if (lines > ceiling) {
    violations.push(`GREW: ${file} (${lines} lines > baseline ${ceiling}, +${lines - ceiling})`)
  } else if (lines < ceiling) {
    shrunk.push(`  shrunk: ${file} (${ceiling} -> ${lines})`)
  }
}

for (const file of Object.keys(baseline.files)) {
  if (!current.has(file)) {
    shrunk.push(`  removed/split: ${file} (was ${baseline.files[file]})`)
  }
}

const overLimit = [...current.values()].filter((n) => n >= limit).length
console.log(`Size check: ${current.size} files scanned, ${overLimit} >= ${limit} lines (baseline: ${Object.keys(baseline.files).length}).`)

if (shrunk.length > 0) {
  console.log(`Progress (run "bun scripts/check-size.ts --update" to tighten baseline):`)
  for (const line of shrunk.slice(0, 15)) console.log(line)
  if (shrunk.length > 15) console.log(`  ...and ${shrunk.length - 15} more`)
}

if (violations.length > 0) {
  console.error(`\nSize ratchet violations (${violations.length}):`)
  for (const v of violations) console.error(`  ${v}`)
  process.exit(1)
}
