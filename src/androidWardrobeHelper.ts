import type { KuroCatEngine } from './catEngine';
import type { CollarColorId, CustomCharacter3DInput, KuroCatEngine3D } from './catEngine3d';
import type { CatNameTagConfig } from './catNameTag';
import { isNonCatBreedId, type CatSkinConfig } from './catSkins';
import type { AccessoryStage3D } from './wardrobeAccessories';
import type { CustomParts3DStage } from './wardrobeParts3d';
import {
  createEmptyLoadout,
  isFelineImportedSkin,
  type AccessoryLoadout,
  type AccessoryPackageSpec,
  type AccessorySlot,
  type CustomCatParts2D,
  type PlazaAdoptPackage,
  type PlazaCharacterKind,
  type PlazaCharacterType,
  type Sprite2DSpec,
} from './wardrobeTypes';
import type { VisitAccessoryPayload, VisitCatAppearance } from './visit/visitTypes';

export interface AndroidWardrobeSkinMeta {
  id: string;
  shortCode?: string;
  name?: string;
  author?: string;
  characterKind?: PlazaCharacterKind;
  characterType?: PlazaCharacterType;
  preferredMode?: '2d' | '3d';
  dimensions?: Array<'2d' | '3d'>;
  furColor?: string;
  packageUrl?: string;
  importedAt?: number;
}

export interface AndroidCommunitySlotEntry {
  id: string;
  slot: AccessorySlot;
  name: string;
  shortCode?: string;
  specUrl: string;
}

export interface AndroidActiveAccessoriesPayload {
  headTop?: string | null;
  headTopColor?: string;
  headTopAccent?: string;
  face?: string | null;
  neck?: string | null;
  neckColor?: string;
  neckAccent?: string;
  headset?: boolean;
  communitySlotEntries?: Partial<Record<AccessorySlot, AndroidCommunitySlotEntry>>;
}

export interface AndroidWardrobeBridgePayload {
  activeSkinMeta?: AndroidWardrobeSkinMeta | null;
  activeSkinPackageUrl?: string | null;
  activeAccessories?: AndroidActiveAccessoriesPayload | null;
}

const skinPackageCache = new Map<string, PlazaAdoptPackage>();
const skinPackageInFlight = new Map<string, Promise<PlazaAdoptPackage | null>>();
const communitySpecCache = new Map<string, AccessoryPackageSpec>();
const communitySpecInFlight = new Map<string, Promise<AccessoryPackageSpec | null>>();

let accModCache: typeof import('./wardrobeAccessories') | null = null;
let accModPromise: Promise<typeof import('./wardrobeAccessories')> | null = null;
let parts2dModCache: typeof import('./wardrobeParts2d') | null = null;
let parts2dModPromise: Promise<typeof import('./wardrobeParts2d')> | null = null;

export function loadWardrobeAccessoriesModule(): Promise<typeof import('./wardrobeAccessories')> {
  if (accModCache) return Promise.resolve(accModCache);
  if (!accModPromise) {
    accModPromise = import('./wardrobeAccessories').then((m) => {
      accModCache = m;
      return m;
    });
  }
  return accModPromise;
}

export function loadWardrobeParts2DModule(): Promise<typeof import('./wardrobeParts2d')> {
  if (parts2dModCache) return Promise.resolve(parts2dModCache);
  if (!parts2dModPromise) {
    parts2dModPromise = import('./wardrobeParts2d').then((m) => {
      parts2dModCache = m;
      return m;
    });
  }
  return parts2dModPromise;
}

export function fetchCachedSkinPackage(
  packageUrl: string,
  cacheVersion = 0,
): Promise<PlazaAdoptPackage | null> {
  const key = `${packageUrl}#${cacheVersion}`;
  const hit = skinPackageCache.get(key);
  if (hit) return Promise.resolve(hit);
  const existing = skinPackageInFlight.get(key);
  if (existing) return existing;
  const p = fetch(packageUrl)
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((data) => {
      if (data && typeof data === 'object' && (data as PlazaAdoptPackage).skin) {
        const pkg = data as PlazaAdoptPackage;
        if (skinPackageCache.size >= 6) {
          const oldest = skinPackageCache.keys().next().value;
          if (oldest !== undefined) skinPackageCache.delete(oldest);
        }
        skinPackageCache.set(key, pkg);
        return pkg;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      skinPackageInFlight.delete(key);
    });
  skinPackageInFlight.set(key, p);
  return p;
}

export function fetchCachedCommunitySpec(specUrl: string): Promise<AccessoryPackageSpec | null> {
  const hit = communitySpecCache.get(specUrl);
  if (hit) return Promise.resolve(hit);
  const existing = communitySpecInFlight.get(specUrl);
  if (existing) return existing;
  const p = fetch(specUrl)
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((data) => {
      if (data && typeof data === 'object' && (data as AccessoryPackageSpec).slot) {
        const spec = data as AccessoryPackageSpec;
        if (communitySpecCache.size >= 12) {
          const oldest = communitySpecCache.keys().next().value;
          if (oldest !== undefined) communitySpecCache.delete(oldest);
        }
        communitySpecCache.set(specUrl, spec);
        return spec;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      communitySpecInFlight.delete(specUrl);
    });
  communitySpecInFlight.set(specUrl, p);
  return p;
}

export function clearAndroidWardrobeCaches(): void {
  skinPackageCache.clear();
  communitySpecCache.clear();
}

export function hasAnyCustomParts(parts: CustomCatParts2D | null | undefined): boolean {
  if (!parts) return false;
  const keys = Object.keys(parts) as Array<keyof CustomCatParts2D>;
  for (let i = 0; i < keys.length; i++) {
    const entry = parts[keys[i]];
    if (entry && entry.croppedDataUrl) return true;
  }
  return false;
}

export function isOpenPlazaCharacter(pkg: PlazaAdoptPackage | null, meta?: AndroidWardrobeSkinMeta | null): boolean {
  const kind = pkg?.characterKind || meta?.characterKind;
  return Boolean(
    kind === 'sprite_2d' ||
      kind === 'procedural_3d' ||
      kind === 'glb_3d' ||
      pkg?.sprite2d ||
      pkg?.procedural3d ||
      pkg?.glb3d,
  );
}

export function isAndroidSkinFeline(
  breedId: string,
  pkg: PlazaAdoptPackage | null,
  meta?: AndroidWardrobeSkinMeta | null,
): boolean {
  if (isNonCatBreedId(breedId)) return false;
  if (!pkg && !meta) return true;
  return isFelineImportedSkin({
    characterKind: pkg?.characterKind || meta?.characterKind,
    characterType: pkg?.characterType || meta?.characterType,
    hasSprite2D: Boolean(pkg?.sprite2d || meta?.characterKind === 'sprite_2d'),
    hasProcedural3D: Boolean(pkg?.procedural3d || meta?.characterKind === 'procedural_3d'),
    hasGlb3D: Boolean(pkg?.glb3d || meta?.characterKind === 'glb_3d'),
  });
}

export function getOpen3DSpecFromPackage(pkg: PlazaAdoptPackage | null): CustomCharacter3DInput | null {
  if (!pkg) return null;
  if (pkg.procedural3d && Array.isArray(pkg.procedural3d.primitives) && pkg.procedural3d.primitives.length > 0) {
    return {
      kind: 'procedural_3d',
      id: pkg.id || pkg.skin.id,
      procedural3d: pkg.procedural3d,
    };
  }
  if (pkg.glb3d && (pkg.glb3d.url || pkg.glb3d.dataUrl)) {
    return {
      kind: 'glb_3d',
      id: pkg.id || pkg.skin.id,
      glb3d: pkg.glb3d,
    };
  }
  return null;
}

export function getSprite2DSpecFromPackage(pkg: PlazaAdoptPackage | null): Sprite2DSpec | null {
  if (!pkg || !pkg.sprite2d || !pkg.sprite2d.layers) return null;
  const keys = Object.keys(pkg.sprite2d.layers);
  if (keys.length === 0) return null;
  return pkg.sprite2d;
}

export function buildEffectiveLoadout(
  activePkg: PlazaAdoptPackage | null,
  bridgeAcc: AndroidActiveAccessoriesPayload | null | undefined,
  opts: {
    headset: boolean;
    suppressHeadTop: boolean;
    breedId: string;
  },
): AccessoryLoadout {
  if (isNonCatBreedId(opts.breedId) || isOpenPlazaCharacter(activePkg, null)) {
    return createEmptyLoadout();
  }
  const skinAcc = activePkg?.accessories;
  const lo: AccessoryLoadout = {
    ...createEmptyLoadout(),
    headTop: bridgeAcc?.headTop ?? skinAcc?.headTop ?? null,
    headTopColor: bridgeAcc?.headTopColor ?? skinAcc?.headTopColor,
    headTopAccent: bridgeAcc?.headTopAccent ?? skinAcc?.headTopAccent,
    face: bridgeAcc?.face ?? skinAcc?.face ?? null,
    neck: bridgeAcc?.neck ?? skinAcc?.neck ?? null,
    neckColor: bridgeAcc?.neckColor ?? skinAcc?.neckColor,
    neckAccent: bridgeAcc?.neckAccent ?? skinAcc?.neckAccent,
    headset: opts.headset,
    transforms: skinAcc?.transforms,
    customSlotAccessories: skinAcc?.customSlotAccessories,
    customSticker: skinAcc?.customSticker ?? null,
    communitySlotAccessories: skinAcc?.communitySlotAccessories
      ? { ...skinAcc.communitySlotAccessories }
      : undefined,
  };

  if (bridgeAcc?.communitySlotEntries) {
    const slots: AccessorySlot[] = ['headTop', 'face', 'neck'];
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const entry = bridgeAcc.communitySlotEntries[slot];
      if (!entry) continue;
      const spec = communitySpecCache.get(entry.specUrl);
      if (spec) {
        if (!lo.communitySlotAccessories) lo.communitySlotAccessories = {};
        lo.communitySlotAccessories[slot] = {
          id: entry.id,
          shortCode: entry.shortCode,
          name: entry.name,
          spec,
        };
        if (slot === 'headTop') lo.headTop = null;
        if (slot === 'face') lo.face = null;
        if (slot === 'neck') lo.neck = null;
      }
    }
  }

  if (opts.suppressHeadTop) {
    lo.headTop = null;
    if (lo.customSlotAccessories && lo.customSlotAccessories.headTop) {
      const copy = { ...lo.customSlotAccessories };
      delete copy.headTop;
      lo.customSlotAccessories = copy;
    }
    if (lo.communitySlotAccessories && lo.communitySlotAccessories.headTop) {
      const copy = { ...lo.communitySlotAccessories };
      delete copy.headTop;
      lo.communitySlotAccessories = copy;
    }
  }
  return lo;
}

export function hasAnyActiveAccessory(lo: AccessoryLoadout): boolean {
  const hasCustomSlot = Boolean(
    lo.customSlotAccessories &&
      Object.values(lo.customSlotAccessories).some((x) => Boolean(x && x.dataUrl)),
  );
  const hasCommSlot = Boolean(
    lo.communitySlotAccessories &&
      Object.values(lo.communitySlotAccessories).some((x) => Boolean(x && x.spec)),
  );
  return Boolean(
    lo.headTop ||
      lo.face ||
      lo.neck ||
      hasCustomSlot ||
      hasCommSlot ||
      (lo.customSticker && lo.customSticker.dataUrl),
  );
}

/**
 * Manages 3D & 2D wardrobe custom-parts and accessories stages for the active Android engine.
 */
export class AndroidWardrobeRenderer {
  private acc3d: AccessoryStage3D | null = null;
  private parts3d: CustomParts3DStage | null = null;
  private boundEngine3d: KuroCatEngine3D | null = null;
  private stage3dPromise: Promise<void> | null = null;
  private animPhase2d = 0;
  private last2dTs = performance.now();

  public dispose3D(): void {
    if (this.acc3d) {
      this.acc3d.dispose();
      this.acc3d = null;
    }
    if (this.parts3d) {
      this.parts3d.dispose();
      this.parts3d = null;
    }
    this.boundEngine3d = null;
    this.stage3dPromise = null;
  }

  private async ensure3DStages(engine3d: KuroCatEngine3D): Promise<void> {
    if (this.boundEngine3d !== engine3d) {
      this.dispose3D();
      this.boundEngine3d = engine3d;
    }
    if (this.acc3d && this.parts3d) return;
    if (this.stage3dPromise) {
      await this.stage3dPromise;
      return;
    }
    const target = engine3d;
    this.stage3dPromise = Promise.all([
      loadWardrobeAccessoriesModule(),
      import('./wardrobeParts3d'),
    ])
      .then(([accMod, partsMod]) => {
        if (this.boundEngine3d !== target) return;
        if (!this.acc3d) this.acc3d = new accMod.AccessoryStage3D(target);
        if (!this.parts3d) this.parts3d = new partsMod.CustomParts3DStage(target);
      })
      .catch((err) => {
        console.warn('[KuroCat-Android] 3D wardrobe stage load failed:', err);
      })
      .finally(() => {
        this.stage3dPromise = null;
      });
    await this.stage3dPromise;
  }

  public sync3D(
    engine3d: KuroCatEngine3D,
    skin: CatSkinConfig,
    activePkg: PlazaAdoptPackage | null,
    loadout: AccessoryLoadout,
  ): void {
    const openSpec = getOpen3DSpecFromPackage(activePkg);
    if (openSpec) {
      engine3d.setPlazaCustomCharacter(openSpec);
      this.acc3d?.apply(createEmptyLoadout());
      void this.parts3d?.apply(null, skin);
      return;
    }

    engine3d.setPlazaCustomCharacter(null);
    const parts3dData =
      activePkg && hasAnyCustomParts(activePkg.customParts3D)
        ? activePkg.customParts3D!
        : activePkg && hasAnyCustomParts(activePkg.customParts2D)
          ? activePkg.customParts2D!
          : null;
    const needsStages = Boolean(parts3dData || hasAnyActiveAccessory(loadout));

    if (!needsStages) {
      this.acc3d?.apply(createEmptyLoadout());
      void this.parts3d?.apply(null, skin);
      return;
    }

    void this.ensure3DStages(engine3d).then(() => {
      if (this.boundEngine3d !== engine3d) return;
      this.acc3d?.apply(loadout);
      void this.parts3d?.apply(parts3dData, skin);
    });
  }

  public attach2DHooks(
    engine2d: KuroCatEngine,
    canvas2d: HTMLCanvasElement,
    getState: () => {
      skin: CatSkinConfig;
      activePkg: PlazaAdoptPackage | null;
      loadout: AccessoryLoadout;
    },
  ): void {
    const renderPass = (
      ctx: CanvasRenderingContext2D,
      opts: { inCatSpace: boolean; skipArms: boolean; skipOverlays: boolean },
    ) => {
      const st = getState();
      if (isNonCatBreedId(st.skin.id) || isOpenPlazaCharacter(st.activePkg, null)) return;
      const parts2d =
        st.activePkg && hasAnyCustomParts(st.activePkg.customParts2D)
          ? st.activePkg.customParts2D!
          : st.activePkg && hasAnyCustomParts(st.activePkg.customParts3D)
            ? st.activePkg.customParts3D!
            : null;
      const hasParts = Boolean(parts2d);
      if (parts2d && parts2dModCache) {
        parts2dModCache.drawCustomParts2D(ctx, engine2d, parts2d, st.skin, opts);
      }
      if (parts2dModCache && st.skin.rightEyeColorTop) {
        parts2dModCache.drawHeterochromiaEyeOverlay2D(ctx, engine2d, st.skin, {
          inCatSpace: opts.inCatSpace,
        });
      }
      const needsOverlayHeadset =
        Boolean(st.loadout.headset) &&
        Boolean(accModCache) &&
        !accModCache!.shouldUseNative2DHeadset(st.loadout, hasParts);
      if ((hasAnyActiveAccessory(st.loadout) || needsOverlayHeadset) && accModCache) {
        const now = performance.now();
        const dt = Math.min(0.05, Math.max(0, (now - this.last2dTs) / 1000));
        this.last2dTs = now;
        this.animPhase2d = (this.animPhase2d + dt) % 628;
        accModCache.drawAccessories2D(
          ctx,
          engine2d,
          st.loadout,
          this.animPhase2d,
          hasParts,
          opts.inCatSpace,
        );
      }
    };

    engine2d.onRenderFishingCatOverlay = (ctx, fishingActive) => {
      renderPass(ctx, { inCatSpace: true, skipArms: fishingActive, skipOverlays: true });
    };
    engine2d.onDrawCustomFishingArm = (ctx, side, sx, sy, px, py, squash) => {
      const st = getState();
      if (isNonCatBreedId(st.skin.id) || isOpenPlazaCharacter(st.activePkg, null)) return false;
      const parts2d =
        st.activePkg && hasAnyCustomParts(st.activePkg.customParts2D)
          ? st.activePkg.customParts2D!
          : null;
      if (!parts2d || !parts2dModCache) return false;
      return parts2dModCache.drawCustomFishingArm2D(
        ctx,
        engine2d,
        parts2d,
        st.skin,
        side,
        sx,
        sy,
        px,
        py,
        squash,
      );
    };
    engine2d.onAfterRender = () => {
      if (!engine2d.isFishing2DSceneActive()) {
        const ctx = canvas2d.getContext('2d');
        if (ctx) {
          renderPass(ctx, { inCatSpace: false, skipArms: false, skipOverlays: false });
        }
      }
    };
  }
}

export function buildAndroidVisitHostAppearance(opts: {
  skin: CatSkinConfig;
  activePkg: PlazaAdoptPackage | null;
  activeMeta?: AndroidWardrobeSkinMeta | null;
  collar: CollarColorId;
  nameTag: CatNameTagConfig;
  santaHat: boolean;
  christmasScarf: boolean;
  crownVisible: boolean;
  crownVariant: 'gold' | 'diamond' | 'twin';
  renderMode: '2d' | '3d' | '3d-flat';
  loadout: AccessoryLoadout;
  bridgeAcc?: AndroidActiveAccessoriesPayload | null;
}): VisitCatAppearance {
  const shortCode = (opts.activePkg?.shortCode || opts.activeMeta?.shortCode || '').trim().toUpperCase();
  const validShortCode =
    shortCode &&
    shortCode !== 'KC-CUSTOM' &&
    shortCode !== 'KC3D-CUSTOM' &&
    shortCode !== 'KC2D-CUSTOM' &&
    !shortCode.startsWith('KCAT')
      ? shortCode
      : undefined;

  const commCodes: Partial<Record<AccessorySlot, string>> = {};
  const entries = opts.bridgeAcc?.communitySlotEntries;
  if (entries) {
    const slots: AccessorySlot[] = ['headTop', 'face', 'neck'];
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const code = entries[s]?.shortCode;
      if (code) commCodes[s] = code;
    }
  }
  const accessories: VisitAccessoryPayload = {
    headTop: opts.loadout.headTop,
    headTopColor: opts.loadout.headTopColor,
    headTopAccent: opts.loadout.headTopAccent,
    face: opts.loadout.face,
    neck: opts.loadout.neck,
    neckColor: opts.loadout.neckColor,
    neckAccent: opts.loadout.neckAccent,
    headset: Boolean(opts.loadout.headset),
    ...(Object.keys(commCodes).length > 0 ? { communityCodes: commCodes } : {}),
  };

  const hasOpen3D = Boolean(
    opts.activePkg?.procedural3d ||
      opts.activePkg?.glb3d ||
      opts.activeMeta?.characterKind === 'procedural_3d' ||
      opts.activeMeta?.characterKind === 'glb_3d',
  );
  const hasSprite2D = Boolean(
    opts.activePkg?.sprite2d || opts.activeMeta?.characterKind === 'sprite_2d',
  );
  const hasCustomParts3D = Boolean(
    hasAnyCustomParts(opts.activePkg?.customParts3D) || hasAnyCustomParts(opts.activePkg?.customParts2D),
  );

  return {
    skin: { ...opts.skin },
    collar: opts.collar,
    nameTag: { ...opts.nameTag },
    santaHat: opts.santaHat,
    christmasScarf: opts.christmasScarf,
    crown: { visible: opts.crownVisible, variant: opts.crownVariant },
    renderMode: opts.renderMode === '2d' ? '2d' : '3d',
    ...(validShortCode ? { plazaShortCode: validShortCode } : {}),
    ...(hasCustomParts3D ? { hasCustomParts3D: true } : {}),
    ...(hasOpen3D ? { hasOpen3D: true } : {}),
    ...(hasSprite2D ? { hasSprite2D: true } : {}),
    accessories,
  };
}
