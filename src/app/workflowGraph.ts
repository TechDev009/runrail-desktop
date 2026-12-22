/**
 * Read-only DAG representation of a workflow for visual flow preview (Phase 5).
 * Pure helper with zero UI or runtime side effects.
 */

export interface WorkflowGraphStepInput {
  readonly id: string
  readonly kind: string
  readonly title: string
  readonly readOnly?: true
  readonly stopWhen?: "yes" | "no"
  readonly retry?: { readonly step: string; readonly times: number }
  readonly handoff?: { readonly mode: "portable" | "carryover" }
}

export interface WorkflowGraphNode {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly readOnly?: true
  readonly handoffMode?: "portable" | "carryover"
}

export interface WorkflowGraphEdge {
  readonly from: string
  readonly to: string
  readonly kind: "next" | "retry" | "branch"
  readonly label?: string
}

export interface WorkflowGraph {
  readonly nodes: readonly WorkflowGraphNode[]
  readonly edges: readonly WorkflowGraphEdge[]
}

export function buildWorkflowGraph(triggerKind: string, steps: readonly WorkflowGraphStepInput[]): WorkflowGraph {
  const nodes: WorkflowGraphNode[] = [{ id: "trigger", kind: "trigger", label: triggerKind }]
  const edges: WorkflowGraphEdge[] = []
  let prev = "trigger"
  for (const step of steps) {
    nodes.push({
      id: step.id,
      kind: step.kind,
      label: step.title,
      ...(step.readOnly === true || step.kind === "source-sync" ? { readOnly: true as const } : {}),
      ...(step.handoff !== undefined ? { handoffMode: step.handoff.mode } : {}),
    })
    const prevStep = steps.find((s) => s.id === prev)
    edges.push({
      from: prev,
      to: step.id,
      kind: prevStep?.kind === "decision" ? "branch" : "next",
      ...(prevStep?.kind === "decision" ? { label: prevStep.stopWhen === "yes" ? "no" : "yes" } : {}),
    })
    if (step.kind === "check" && step.retry !== undefined) {
      edges.push({ from: step.id, to: step.retry.step, kind: "retry", label: `retry x${String(step.retry.times)}` })
    }
    prev = step.id
  }
  return { nodes, edges }
}
