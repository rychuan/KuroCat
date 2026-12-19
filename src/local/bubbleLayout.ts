import type { AgentBubbleAnchorResult } from '../bubbleAnchor'

export interface AgentBubbleStackLayoutInput {
  anchor: AgentBubbleAnchorResult
  stackHeightPx: number
  visible: boolean
  stageHeight: number
  windowHeight: number
  appliedHeadroomPx?: number
  topMarginPx?: number
}

export interface AgentBubbleStackLayout {
  bottomPx: number
  headroomPx: number
  clamped: boolean
}

export function computeAgentBubbleStackLayout(
  input: AgentBubbleStackLayoutInput,
): AgentBubbleStackLayout {
  const topMargin = Math.max(0, Math.round(input.topMarginPx ?? 6))
  const stackH = Math.max(0, input.stackHeightPx)
  const applied = Math.max(0, Math.round(input.appliedHeadroomPx ?? 0))
  const desired = Math.max(0, Math.round(input.anchor.desiredBottomPx))
  const effectiveWinH = Math.max(input.stageHeight, input.windowHeight, input.stageHeight + applied)
  const maxSafeBottom = Math.max(0, Math.floor(effectiveWinH - stackH - topMargin))
  const bottomPx = input.visible ? Math.min(desired, maxSafeBottom) : desired
  const headroomPx = input.visible ? Math.max(0, Math.ceil(stackH - input.anchor.builtInHeadroomPx)) : 0
  return { bottomPx, headroomPx, clamped: input.visible && bottomPx < desired }
}
