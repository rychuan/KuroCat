import {
  isNonCatBreedId,
  isPlazaAccessorySlotSupportedForBreed,
  supportsAnyPlazaAccessories,
  type PlazaAccessorySlotId,
} from './catSkins.ts';

export interface NativeAccessoryBadgeInput {
  catBreed: string | null | undefined;
  collarColor?: string | null;
  headphoneMode?: string | null;
  crownUnlocked?: boolean;
  wearCrown?: boolean;
  diamondCrownUnlocked?: boolean;
  wearDiamondCrown?: boolean;
  twinCrownUnlocked?: boolean;
  wearTwinCrown?: boolean;
  santaHatUnlocked?: boolean;
  wearSantaHat?: boolean;
  christmasScarfUnlocked?: boolean;
  wearChristmasScarf?: boolean;
}

export interface WornPlazaAccessoryCandidate {
  slot: PlazaAccessorySlotId;
  matchesDim: boolean;
  worn: boolean;
}

/**
 * Counts native (non-Plaza) accessories currently worn by the active breed,
 * mirroring the collapsed header icons and respecting breed restrictions.
 */
export function countWornNativeAccessories(input: NativeAccessoryBadgeInput): number {
  const isNonCat = isNonCatBreedId(input.catBreed);
  let worn = 0;
  if (!isNonCat) {
    if (input.collarColor && input.collarColor !== 'none') worn++;
    if (input.headphoneMode === 'on') worn++;
  }
  if (input.twinCrownUnlocked && input.wearTwinCrown) worn++;
  else if (input.diamondCrownUnlocked && input.wearDiamondCrown) worn++;
  else if (input.crownUnlocked && input.wearCrown) worn++;
  if (input.santaHatUnlocked && input.wearSantaHat) worn++;
  if (!isNonCat && input.christmasScarfUnlocked && input.wearChristmasScarf) worn++;
  return worn;
}

/**
 * Computes the unified worn accessory count for the `#inline-acc-count` badge
 * (issue #340): worn native gear + worn compatible Plaza accessories.
 */
export function computeWornAccessoryBadgeCount(
  breedId: string | null | undefined,
  wornNative: number,
  plazaCandidates: readonly WornPlazaAccessoryCandidate[],
): number {
  const safeNative = Math.max(0, Math.floor(wornNative));
  if (!supportsAnyPlazaAccessories(breedId)) {
    return safeNative;
  }
  let wornPlaza = 0;
  for (const item of plazaCandidates) {
    if (
      item.matchesDim &&
      isPlazaAccessorySlotSupportedForBreed(breedId, item.slot) &&
      item.worn
    ) {
      wornPlaza++;
    }
  }
  return safeNative + wornPlaza;
}
