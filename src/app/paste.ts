export interface PastedBlock {
  readonly id: number
  readonly text: string
  readonly clipped?: true
}

export function shouldFold(text: string, threshold: number): boolean {
  return threshold > 0 && text.length > threshold
}

export function nextPasteId(blocks: readonly PastedBlock[]): number {
  return blocks.reduce((highest, block) => Math.max(highest, block.id), 0) + 1
}

export function pasteName(block: PastedBlock): string {
  return `paste-${String(block.id)}.txt`
}

const END = "\n[End of attached file]"

// Pasted files travel with the prompt, including on remote threads. A length keeps
// file contents (even another copied conversation) from being parsed as boundaries.
export function attachPastes(text: string, blocks: readonly PastedBlock[]): string {
  return [text, ...blocks.map((block) => `[Attached file: ${pasteName(block)}, ${String(block.text.length)} chars]\n${block.text}${END}`)]
    .filter(Boolean).join("\n\n")
}

export function splitPastes(prompt: string, truncated = false) {
  const header = /(?:^|\n\n)\[Attached file: paste-([1-9]\d{0,8})\.txt, (\d{1,7}) chars\]\n/g
  const context = prompt.indexOf("\n\n[Runrail ")
  const pastes: PastedBlock[] = []
  let start = -1
  let end = 0
  for (let match = header.exec(prompt); match !== null; match = header.exec(prompt)) {
    if (start < 0 && context >= 0 && context < match.index) break
    const body = header.lastIndex
    if (match[1] === undefined || match[2] === undefined) break
    if (pastes.length > 0 && match.index !== end) break
    const stop = body + parseInt(match[2], 10)
    const clipped = truncated && stop + END.length > prompt.length
    if (!clipped && !prompt.startsWith(END, stop)) continue
    if (start < 0) start = match.index
    pastes.push({ id: parseInt(match[1], 10), text: prompt.slice(body, stop), ...(clipped ? { clipped: true } : {}) })
    end = clipped ? prompt.length : stop + END.length
    header.lastIndex = end
  }
  return { text: start < 0 ? prompt : prompt.slice(0, start) + prompt.slice(end), pastes, end }
}

export function promptLabel(prompt: string): string {
  const { text, pastes } = splitPastes(prompt)
  return text.trim() || pastes.map(pasteName).join(", ")
}
