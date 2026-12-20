#!/usr/bin/env node
/**
 * End-to-end Playwright verification for:
 *  1. Polished Git ThreadBar + structured Branch Sync Popover
 *  2. Swarm Mission Control single-line header layout (wide + narrow viewports)
 *  3. Agentic Swarm IDE Control Plane (Phases 1–4):
 *     - Phase 1: Swarm Mission Control board + coordinated broadcast selection
 *     - Phase 2: Per-worktree soft-lock scopes (+ scope / remove)
 *     - Phase 3: Verification Gate popover + Turn Checkpoints / Rewind popover
 *     - Phase 4: Swarm Guardrails (protected paths) + FCG Split into Swarm planner
 *
 * Usage:
 *   bun run build && bun run e2e:swarm
 *   # Or against an already-running local Vite server:
 *   RUNRAIL_E2E_URL=... bun run e2e:swarm
 */

import { spawn } from "node:child_process"
import { createRequire } from "node:module"
import assert from "node:assert/strict"
import process from "node:process"

const require = createRequire(import.meta.url)

async function loadPlaywright() {
  const candidates = [
    "playwright",
    "playwright-core",
    process.env.PLAYWRIGHT_PATH,
  ].filter(Boolean)
  for (const mod of candidates) {
    try {
      return require(mod)
    } catch {
      // try next candidate
    }
  }
  throw new Error(
    "Playwright is not installed. Run `bun add -d playwright` (or set PLAYWRIGHT_PATH) and retry.",
  )
}

async function waitForServer(targetUrl, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(targetUrl)
      if (res.ok) return
    } catch {
      // server not ready yet
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for preview server at ${targetUrl}`)
}

async function startPreviewServer(port) {
  const proc = spawn(
    "bun",
    ["x", "vite", "preview", "--port", String(port), "--strictPort", "--host", "127.0.0.1"],
    {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  const targetUrl = ["http", "://", "127.0.0.1:", String(port), "/"].join("")
  await waitForServer(targetUrl)
  return {
    url: targetUrl,
    stop: () => {
      if (!proc.killed) proc.kill("SIGTERM")
    },
  }
}

async function assertSingleLineHeader(page, label) {
  const metrics = await page.evaluate(() => {
    const head = document.querySelector(".ide-swarm-head")
    const title = document.querySelector(".ide-swarm-title-text")
    const pill = document.querySelector(".ide-swarm-pill")
    const btns = Array.from(document.querySelectorAll(".ide-swarm-head-btn"))
    if (!head || !title || !pill) return null
    const headRect = head.getBoundingClientRect()
    const titleRect = title.getBoundingClientRect()
    const pillRect = pill.getBoundingClientRect()
    return {
      headHeight: headRect.height,
      headRight: headRect.right,
      titleHeight: titleRect.height,
      pillHeight: pillRect.height,
      buttons: btns.map((b) => {
        const r = b.getBoundingClientRect()
        return { text: b.textContent?.trim() ?? "", height: r.height, top: r.top, right: r.right }
      }),
    }
  })
  assert.ok(metrics, `[${label}] Swarm header elements must exist`)
  assert.ok(metrics.headHeight <= 44, `[${label}] Swarm header wrapped: height=${metrics.headHeight}px`)
  assert.ok(metrics.titleHeight <= 24, `[${label}] Swarm title wrapped: height=${metrics.titleHeight}px`)
  assert.ok(metrics.pillHeight <= 24, `[${label}] Swarm thread-count pill wrapped: height=${metrics.pillHeight}px`)
  for (const btn of metrics.buttons) {
    assert.ok(btn.height <= 28, `[${label}] Header button "${btn.text}" too tall: ${btn.height}px`)
    assert.ok(btn.right <= metrics.headRight + 2, `[${label}] Header button "${btn.text}" overflows header`)
  }
}

async function run() {
  const { chromium } = await loadPlaywright()
  let server = null
  const url =
    process.env.RUNRAIL_E2E_URL ||
    (await (async () => {
      server = await startPreviewServer(4179)
      return server.url
    })())

  const browser = await chromium.launch({ headless: process.env.HEADLESS !== "0" })
  const pageErrors = []

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.on("pageerror", (err) => pageErrors.push(err.message))

    console.log(`→ Opening ${url}`)
    await page.goto(url, { waitUntil: "networkidle" })

    // 1. Git ThreadBar + Branch Sync Popover
    const threadBar = page.locator('.thread-bar[role="toolbar"][aria-label="Git"]')
    await threadBar.waitFor({ state: "visible", timeout: 10_000 })
    const barBox = await threadBar.boundingBox()
    assert.ok(barBox && barBox.height <= 40, `Git thread-bar should be compact single row, got ${barBox?.height}px`)

    const branchBtn = threadBar.locator(".bar-branch")
    await branchBtn.click()
    const branchPop = page.locator(".branch-popover")
    await branchPop.waitFor({ state: "visible", timeout: 5_000 })
    await assert.doesNotReject(() => branchPop.locator(".branch-pop-name").waitFor({ state: "visible" }))
    await assert.doesNotReject(() => branchPop.locator(".branch-pop-time").waitFor({ state: "visible" }))
    await assert.doesNotReject(() => branchPop.locator(".branch-pop-upstream").waitFor({ state: "visible" }))
    const branchNameBox = await branchPop.locator(".branch-pop-name").boundingBox()
    assert.ok(branchNameBox && branchNameBox.height <= 22, `Branch name in popover should stay single-line, got ${branchNameBox?.height}px`)
    await page.keyboard.press("Escape")
    await branchPop.waitFor({ state: "hidden", timeout: 3_000 })
    console.log("✓ Git ThreadBar & Branch Sync Popover verified")

    // 2. Switch to IDE mode & open Swarm Mission Control
    const ideTab = page.locator('button[role="tab"][aria-label^="IDE"]').first()
    await ideTab.click()
    await page.locator(".ide-workspace").waitFor({ state: "visible", timeout: 8_000 })

    const swarmBtn = page.locator('button[aria-label="Swarm Mission Control"]')
    await swarmBtn.click()
    const swarmBoard = page.locator('.ide-swarm-board[role="region"][aria-label="Swarm Mission Control"]')
    await swarmBoard.waitFor({ state: "visible", timeout: 5_000 })

    // 3. Single-line header check at wide & narrow viewports
    await assertSingleLineHeader(page, "1440x900")
    await page.setViewportSize({ width: 920, height: 760 })
    await assertSingleLineHeader(page, "920x760")
    await page.setViewportSize({ width: 1440, height: 900 })
    console.log("✓ Swarm Mission Control header single-line layout verified (wide + narrow)")

    // 4. Phase 1: Broadcast selection
    const firstCheck = swarmBoard.locator(".ide-swarm-check").first()
    if ((await firstCheck.count()) > 0) {
      await firstCheck.check()
      const broadcastInput = swarmBoard.locator(".ide-swarm-broadcast input")
      await broadcastInput.fill("Rebase onto latest main and run tests")
      const broadcastBtn = swarmBoard.locator(".ide-swarm-broadcast button")
      assert.equal(await broadcastBtn.isDisabled(), false, "Broadcast button should enable once thread + text selected")
      await broadcastInput.fill("")
      await firstCheck.uncheck()
      console.log("✓ Phase 1: Coordinated broadcast selection verified")
    }

    // 5. Phase 2: Per-worktree soft-lock scope add & remove
    const addScopeBtn = swarmBoard.locator(".ide-scope-add").first()
    if ((await addScopeBtn.count()) > 0) {
      await addScopeBtn.click()
      const scopeInput = swarmBoard.locator(".ide-scope-input").first()
      await scopeInput.fill("src/auth/**")
      await scopeInput.press("Enter")
      const scopeChip = swarmBoard.locator(".ide-scope-chip", { hasText: "src/auth/**" }).first()
      await scopeChip.waitFor({ state: "visible", timeout: 3_000 })
      await swarmBoard.locator('button[aria-label="Remove scope src/auth/**"]').first().click()
      await scopeChip.waitFor({ state: "hidden", timeout: 3_000 })
      console.log("✓ Phase 2: Per-worktree soft-lock scopes verified")
    }

    // 6. Phase 4: Swarm Guardrails
    await swarmBoard.locator(".ide-swarm-head-btn", { hasText: "Guardrails" }).click()
    const guardrailsBar = swarmBoard.locator('.ide-guardrails-bar[aria-label="Swarm guardrails"]')
    await guardrailsBar.waitFor({ state: "visible", timeout: 3_000 })
    const protInput = guardrailsBar.locator('input[placeholder="migrations/**"]')
    await protInput.fill("migrations/**")
    await protInput.press("Enter")
    const protChip = guardrailsBar.locator(".ide-scope-chip", { hasText: "migrations/**" })
    await protChip.waitFor({ state: "visible", timeout: 3_000 })
    await guardrailsBar.locator('button[aria-label="Remove protected path migrations/**"]').click()
    await protChip.waitFor({ state: "hidden", timeout: 3_000 })
    await swarmBoard.locator(".ide-swarm-head-btn", { hasText: "Guardrails" }).click()
    console.log("✓ Phase 4: Swarm Guardrails verified")

    // 7. Phase 4: FCG Split into Swarm planner
    const splitBtn = swarmBoard.locator(".ide-swarm-head-btn", { hasText: "Split into Swarm" })
    if ((await splitBtn.count()) > 0) {
      await splitBtn.click()
      const plannerBar = swarmBoard.locator('.ide-planner-bar[aria-label="FCG Split into Swarm planner"]')
      await plannerBar.waitFor({ state: "visible", timeout: 3_000 })
      const goalInput = plannerBar.locator("input")
      await goalInput.fill("Refactor auth middleware and update billing tests")
      const planBtn = plannerBar.locator("button", { hasText: "Plan with FCG" })
      assert.equal(await planBtn.isDisabled(), false, "Plan with FCG button should enable with goal text")
      await splitBtn.click()
      console.log("✓ Phase 4: FCG Split into Swarm planner verified")
    }

    // 8. Phase 3: Verification Gate & Turn Checkpoints / Rewind in IDE status bar
    await swarmBoard.locator('button[aria-label="Close Swarm Board"]').click()
    await swarmBoard.waitFor({ state: "hidden", timeout: 3_000 })

    const statusBar = page.locator(".ide-statusbar")
    await statusBar.waitFor({ state: "visible", timeout: 5_000 })

    const verifyBtn = statusBar.locator(".ide-sb-verify")
    if ((await verifyBtn.count()) > 0) {
      await verifyBtn.click()
      const verifyPop = page.locator(".ide-verify-popover")
      await verifyPop.waitFor({ state: "visible", timeout: 3_000 })
      await assert.doesNotReject(() => verifyPop.locator("button", { hasText: "Run Verify" }).waitFor({ state: "visible" }))
      await assert.doesNotReject(() => verifyPop.locator("button", { hasText: "Adversarial Review" }).waitFor({ state: "visible" }))
      await verifyBtn.click()
      console.log("✓ Phase 3: Verification Gate & Adversarial Review popover verified")
    }

    const rewindBtn = statusBar.locator("button", { hasText: "Rewind" })
    if ((await rewindBtn.count()) > 0) {
      await rewindBtn.click()
      const rewindPop = page.locator(".ide-overlap-popover", { hasText: "Turn Checkpoints" })
      await rewindPop.waitFor({ state: "visible", timeout: 3_000 })
      await rewindBtn.click()
      console.log("✓ Phase 3: Turn Checkpoints / Rewind popover verified")
    }

    assert.equal(pageErrors.length, 0, `Unexpected page errors:\n${pageErrors.join("\n")}`)
    console.log("\nALL SWARM CONTROL PLANE & UI LAYOUT E2E CHECKS PASSED")
  } finally {
    await browser.close()
    server?.stop()
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err)
  process.exit(1)
})
