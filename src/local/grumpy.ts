/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * How grumpy the cat gets while the person types. Upstream hard-codes one set of numbers inside
 * `catEngine.ts` and `catEngine3D.ts`, and those two engines are rewritten almost every release,
 * so the numbers live here instead and each engine keeps a marker-tagged call into
 * `grumpyParams()`. See LOCAL_FORK.md and `scripts/test-local-grumpy-policy.mjs`.
 *
 * Every field is what the engines used inline before, so the only behavioural difference between
 * presets is the numbers — no new states, no new side effects.
 */

export interface GrumpyParams {
  /** Typing speed (keys per second, over the engines' ~0.95 s window) that starts accruing anger. */
  cpsThreshold: number
  /** Anger per second per key-per-second above the threshold. */
  cpsRate: number
  /** Anger at which the cat switches to airplane ears. */
  angerThreshold: number
  /** Keys inside the burst window that count as key mashing. */
  burstKeys: number
  /** Burst window, in seconds (the engines compare in seconds). */
  burstWindowSec: number
  /** Anger one mashing burst adds. */
  burstReward: number
  /** Longest an outburst may last, in seconds. */
  outburstCapSec: number
  /** After this long an outburst also ends early once anger has decayed below `outburstEarlyBelow`. */
  outburstEarlySec: number
  outburstEarlyBelow: number
  /** Seconds after an outburst during which nothing can anger the cat again. */
  cooldownSec: number
  /** Anger lost per second while the person has paused typing. */
  decayPerSec: number
  /** Seconds without a mash before that decay kicks in. */
  decayAfterSec: number
}

/**
 * The three presets the owner asked for. `mellow` is close to upstream's own numbers, `standard`
 * reacts to fast typing, `sensitive` reacts to ordinary fast typing and forgets slower.
 */
export const GRUMPY_PRESETS: Record<'mellow' | 'standard' | 'sensitive', GrumpyParams> = {
  mellow: {
    cpsThreshold: 8.5,
    cpsRate: 0.055,
    angerThreshold: 0.62,
    burstKeys: 4,
    burstWindowSec: 0.18,
    burstReward: 0.32,
    outburstCapSec: 4.5,
    outburstEarlySec: 3.2,
    outburstEarlyBelow: 0.26,
    cooldownSec: 8,
    decayPerSec: 0.15,
    decayAfterSec: 2.2
  },
  standard: {
    cpsThreshold: 6.5,
    cpsRate: 0.07,
    angerThreshold: 0.55,
    burstKeys: 3,
    burstWindowSec: 0.2,
    burstReward: 0.4,
    outburstCapSec: 4,
    outburstEarlySec: 2.9,
    outburstEarlyBelow: 0.24,
    cooldownSec: 6,
    decayPerSec: 0.15,
    decayAfterSec: 2.2
  },
  sensitive: {
    cpsThreshold: 5,
    cpsRate: 0.09,
    angerThreshold: 0.45,
    burstKeys: 3,
    burstWindowSec: 0.2,
    burstReward: 0.45,
    outburstCapSec: 3.5,
    outburstEarlySec: 2.6,
    outburstEarlyBelow: 0.22,
    // The owner asked for a shorter cooldown: the cat holds the grudge instead of forgetting in
    // eight seconds. Both engines read it from here.
    cooldownSec: 5,
    decayPerSec: 0.18,
    decayAfterSec: 2.2
  }
}

/** The preset this build runs. Change this one word to switch tiers; no engine edit needed. */
export const ACTIVE_GRUMPY_PRESET: keyof typeof GRUMPY_PRESETS = 'sensitive'

export function grumpyParams(preset: keyof typeof GRUMPY_PRESETS = ACTIVE_GRUMPY_PRESET): GrumpyParams {
  return GRUMPY_PRESETS[preset] ?? GRUMPY_PRESETS.standard
}

/** Anger one frame adds at a given typing speed (0 below the threshold). */
export function angerPerSecond(cps: number, p: GrumpyParams = grumpyParams()): number {
  if (!(cps > p.cpsThreshold)) return 0
  return (cps - p.cpsThreshold) * p.cpsRate
}

/** Whether a mashing burst is long enough to register this frame. */
export function isMashingBurst(burstCount: number, p: GrumpyParams = grumpyParams()): boolean {
  return burstCount >= p.burstKeys
}

/**
 * Whether an outburst has run its course.
 *
 * Two rules, and `plateSec` decides which one runs:
 *
 *   1. **`plateSec` is 0 — no plate in play** (the switch is off, or privacy/sleep/scruff stopped the
 *      driver). This is the pre-plate rule, bit for bit: the hard cap (`outburstCapSec`) or the early
 *      exit once anger has faded (`outburstEarlySec` + `outburstEarlyBelow`). Nothing about it moves.
 *   2. **`plateSec` is the run's length** — `src/local/angerPlate.ts` handed us `popMs + holdMs +
 *      fadeMs` for the plate that is up right now. Then the plate owns the ending: the outburst lasts
 *      **exactly** as long as the plate is on screen, so 「字牌结束那一帧，猫也停止生气」 is true by
 *      construction rather than by two clocks that happen to agree.
 *
 * Why rule 2 is not `max(outburstCapSec, plateSec)` (the other way to keep the cap from cutting the
 * plate short): at the shipped `sensitive` preset the cap is 3.5 s and the 2 s hold's plate lasts
 * 2.48 s, so a lifted cap would leave the cat angry for a full second with no plate — the opposite of
 * what the owner asked for. The plate is the visible thing; **it wins**, and it wins in both
 * directions: it also replaces the early exit, since anger that has faded below `outburstEarlyBelow`
 * while the plate is still up must not take the plate down (round 31).
 */
export function outburstOver(
  ageSec: number,
  anger: number,
  p: GrumpyParams = grumpyParams(),
  plateSec: number = 0
): boolean {
  if (plateSec > 0) return ageSec >= plateSec
  return ageSec >= p.outburstCapSec || (ageSec > p.outburstEarlySec && anger < p.outburstEarlyBelow)
}
