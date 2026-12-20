import { BUILTIN_WEB_CATS } from '../../builtinCats';
import type { CustomCharacter3DInput } from '../../catEngine3d';
import type { CatSkinConfig } from '../../catSkins';
import type { FishingCatchId } from '../../fishingTypes';
import type { CustomCatParts2D } from '../../wardrobeTypes';
import type { VisitCatAppearance } from '../visitTypes';

export type CoopDemoTabId = 'social' | 'tail' | 'fishing' | 'cafe';

export interface CoopDesktopMountConfig {
  role?: 'host' | 'guest';
  hostNick: string;
  peerNick: string;
  hostBreed: string;
  peerBreed: string;
  hostAppearance?: VisitCatAppearance | null;
  peerAppearance?: VisitCatAppearance | null;
  hostCustomParts3D?: CustomCatParts2D | null;
  peerCustomParts3D?: CustomCatParts2D | null;
  /** Host's pre-loaded local disk GLB / procedural3D / sprite2D character so co-op never re-downloads host's own 3D skin. */
  hostPlazaCharacter?: CustomCharacter3DInput | null;
  isSoundMuted?: () => boolean;
  getSoundVolume?: () => number;
  aquariumOpen?: boolean;
  onToggleAquarium?: () => void;
  onExitRequested: () => void;
  onDragWindowRequested: () => void;
  onLoadingProgress?: (stepText: string, progress01: number) => void;
  onStageReady?: () => void;
  onFishCaught?: (info: { catchId: FishingCatchId; cm: number }) => void;
  sendRelay?: (payload: Record<string, unknown>) => void;
}

export interface CoopDemoMountContext {
  navigateTab?: (tab: CoopDemoTabId) => void;
  desktop?: CoopDesktopMountConfig;
}

export interface CoopDemoModule {
  mount(container: HTMLElement, ctx?: CoopDemoMountContext): void;
  unmount(): void;
  handleRemoteRelay?: (msg: Record<string, unknown>) => void;
  updateDesktopAppearance?: (
    hostApp: VisitCatAppearance | null,
    peerApp: VisitCatAppearance | null,
    hostCustomParts3D?: CustomCatParts2D | null,
    peerCustomParts3D?: CustomCatParts2D | null,
    hostPlazaCharacter?: CustomCharacter3DInput | null,
  ) => void;
  onTypingActivity?: () => void;
  onGlobalKeyDown?: (vk: number, repeat: boolean) => void;
  onGlobalKeyUp?: (vk: number) => void;
  syncAudioSettings?: () => void;
  syncAquariumState?: (open: boolean) => void;
}

export interface DemoBreedOption {
  id: string;
  label: string;
}

export const DEMO_BREED_OPTIONS: readonly DemoBreedOption[] = [
  { id: 'black', label: '🖤 小黑猫' },
  { id: 'orange-tabby', label: '🍊 大橘猫' },
  { id: 'white', label: '🤍 白团子' },
  { id: 'tuxedo', label: '🎩 奶牛猫' },
  { id: 'calico', label: '🌸 三花猫' },
  { id: 'siamese', label: '☕ 暹罗猫' },
  { id: 'ragdoll', label: '💎 布偶猫' },
];

export function resolveDemoCatSkin(breedId: string): CatSkinConfig {
  return (
    BUILTIN_WEB_CATS.find((c) => c.id === breedId) ??
    BUILTIN_WEB_CATS.find((c) => c.id === 'black') ??
    BUILTIN_WEB_CATS[0]
  );
}

/**
 * Computes a compact, stable deduplication key for a co-op cat's synced appearance + local custom parts +
 * optional local open-3D/2D character override without serializing megabyte Base64 blobs.
 */
export function buildCoopAppearanceApplyKey(
  app: VisitCatAppearance | null | undefined,
  parts: CustomCatParts2D | null | undefined,
  plazaChar: CustomCharacter3DInput | null | undefined,
  fallbackBreed: string,
  fallbackName: string,
): string {
  const partsSig = parts
    ? `${Object.keys(parts).sort().join(',')}:${Object.values(parts).reduce(
        (acc, p) => acc + (p?.croppedDataUrl?.length || 0) + (p?.keepDynamicFace ? 1 : 0),
        0,
      )}`
    : 'none';
  let charSig = 'none';
  if (plazaChar) {
    if (plazaChar.kind === 'glb_3d') {
      const g = plazaChar.glb3d;
      charSig = `glb:${plazaChar.id}:${g.assetId || ''}:${g.dataUrl ? g.dataUrl.length : 0}:${g.url || ''}:${g.scale ?? 1}:${g.offsetY ?? 0}:${g.facingYaw ?? 0}`;
    } else if (plazaChar.kind === 'procedural_3d') {
      const p = plazaChar.procedural3d;
      charSig = `proc:${plazaChar.id}:${p.primitives?.length || 0}:${p.accentColor || ''}`;
    } else if (plazaChar.kind === 'dafeiyu_2d') {
      charSig = `dafeiyu:${plazaChar.id}`;
    } else {
      const layers = plazaChar.sprite2d.layers || {};
      const lSig = Object.entries(layers)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}:${v?.assetId || ''}:${v?.dataUrl ? v.dataUrl.length : 0}:${v?.url || ''}`)
        .join('|');
      charSig = `s2d:${plazaChar.id}:${plazaChar.sprite2d.animeChibi?.enabled ? 'c' : 's'}:${lSig}`;
    }
  }
  return `${fallbackBreed}|${fallbackName}|${partsSig}|${charSig}|${JSON.stringify(app ?? null)}`;
}
