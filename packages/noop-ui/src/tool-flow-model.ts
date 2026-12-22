/** What an approval-gated tool part shows: see `approvalTool`. */
export type ToolFlowPhase = 'running' | 'card' | 'saving' | 'done' | 'error' | 'denied' | 'none'

export type ToolFlowPart = {
  state: string
  approval?: { approved?: boolean; isAutomatic?: boolean; reason?: string }
}

export function toolFlowPhase(part: ToolFlowPart): ToolFlowPhase {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available':
      return 'running'
    case 'approval-requested':
      // An automatic decision never needs the user.
      return part.approval?.isAutomatic ? 'none' : 'card'
    case 'approval-responded':
      return part.approval?.approved ? 'saving' : 'none'
    case 'output-available':
      return 'done'
    case 'output-error':
      return 'error'
    case 'output-denied':
      // A denial with a reason (or by policy) is explained in the model's reply instead.
      return part.approval?.isAutomatic || part.approval?.reason ? 'none' : 'denied'
    default:
      return 'none'
  }
}
