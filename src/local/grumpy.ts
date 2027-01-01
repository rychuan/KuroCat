export interface GrumpyParams {
  cpsThreshold: number
  cpsRate: number
  angerThreshold: number
  burstKeys: number
  burstWindowSec: number
  burstReward: number
  outburstCapSec: number
  outburstEarlySec: number
  outburstEarlyBelow: number
  cooldownSec: number
  decayPerSec: number
  decayAfterSec: number
}

export const GRUMPY_PRESETS: Record<'mellow' | 'standard' | 'sensitive', GrumpyParams> = {
  mellow: { cpsThreshold: 8.5, cpsRate: 0.055, angerThreshold: 0.62, burstKeys: 4, burstWindowSec: 0.18, burstReward: 0.32, outburstCapSec: 4.5, outburstEarlySec: 3.2, outburstEarlyBelow: 0.26, cooldownSec: 8, decayPerSec: 0.15, decayAfterSec: 2.2 },
  standard: { cpsThreshold: 6.5, cpsRate: 0.07, angerThreshold: 0.55, burstKeys: 3, burstWindowSec: 0.2, burstReward: 0.4, outburstCapSec: 4, outburstEarlySec: 2.9, outburstEarlyBelow: 0.24, cooldownSec: 6, decayPerSec: 0.15, decayAfterSec: 2.2 },
  sensitive: { cpsThreshold: 5, cpsRate: 0.09, angerThreshold: 0.45, burstKeys: 3, burstWindowSec: 0.2, burstReward: 0.45, outburstCapSec: 3.5, outburstEarlySec: 2.6, outburstEarlyBelow: 0.22, cooldownSec: 5, decayPerSec: 0.18, decayAfterSec: 2.2 },
}

export const ACTIVE_GRUMPY_PRESET: keyof typeof GRUMPY_PRESETS = 'sensitive'

export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x))
export const clamp01 = (x: number): number => Math.min(1, Math.max(0, x))
export const smoothstep01 = (x: number): number => { const c = clamp01(x); return c * c * (3 - 2 * c) }
export const damp = (cur: number, target: number, rate: number, dt: number): number => cur + (target - cur) * (1 - Math.exp(-rate * dt))

export function grumpyParams(preset: keyof typeof GRUMPY_PRESETS = ACTIVE_GRUMPY_PRESET): GrumpyParams {
  return GRUMPY_PRESETS[preset] ?? GRUMPY_PRESETS.standard
}

export function angerPerSecond(cps: number, p: GrumpyParams = grumpyParams()): number {
  return cps > p.cpsThreshold ? (cps - p.cpsThreshold) * p.cpsRate : 0
}

export function isMashingBurst(burstCount: number, p: GrumpyParams = grumpyParams()): boolean {
  return burstCount >= p.burstKeys
}

export function outburstOver(ageSec: number, anger: number, p: GrumpyParams = grumpyParams(), plateSec = 0): boolean {
  return plateSec > 0 ? ageSec >= plateSec : ageSec >= p.outburstCapSec || (ageSec > p.outburstEarlySec && anger < p.outburstEarlyBelow)
}
