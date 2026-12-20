import type { CustomCharacter3DInput, KuroCatEngine3D } from '../catEngine3d';
import type { CatSkinConfig } from '../catSkins';
import { resolveAccessoryCodeAsync, resolveAdoptCode } from '../wardrobeCodec';
import type { AccessoryStage3D } from '../wardrobeAccessories';
import type { CustomParts3DStage } from '../wardrobeParts3d';
import {
  createEmptyLoadout,
  type AccessoryLoadout,
  type AccessoryPackageSpec,
  type AccessorySlot,
  type AccessoryTabSlot,
  type CatPart2DId,
  type CommunitySlotAccessory,
  type CustomCatParts2D,
  type CustomSlotAccessory,
  type PlazaAdoptPackage,
} from '../wardrobeTypes';
import type { VisitCatAppearance } from './visitTypes';

const PART_IDS_3D: readonly CatPart2DId[] = [
  'ears',
  'head',
  'leftArm',
  'rightArm',
  'body',
  'hindLegs',
  'tail',
];

function hasAnyCustomParts3D(parts: CustomCatParts2D | null | undefined): boolean {
  if (!parts) return false;
  return PART_IDS_3D.some((k) => Boolean(parts[k]?.croppedDataUrl));
}

function isPlazaPkgCustomPartsComplete(pkg: PlazaAdoptPackage): boolean {
  if (pkg.customParts3D) {
    for (const k of PART_IDS_3D) {
      const entry = pkg.customParts3D[k];
      if (entry && !entry.croppedDataUrl) return false;
    }
  }
  if (!pkg.customParts3D && pkg.customParts2D) {
    for (const k of PART_IDS_3D) {
      const entry = pkg.customParts2D[k];
      if (entry && !entry.croppedDataUrl) return false;
    }
  }
  return true;
}

function hasValidSprite2DSpec(pkg: PlazaAdoptPackage | null | undefined): boolean {
  const layers = pkg?.sprite2d?.layers;
  if (!layers || typeof layers !== 'object') return false;
  return Object.values(layers).some((ref) => Boolean(ref && (ref.dataUrl || ref.url)));
}

function normalizeValidPlazaCode(code: string | undefined | null): string {
  const key = (code || '').trim().toUpperCase();
  if (
    !key ||
    key === 'KC-CUSTOM' ||
    key === 'KC3D-CUSTOM' ||
    key === 'KC2D-CUSTOM' ||
    key.startsWith('KCAT')
  ) {
    return '';
  }
  return key;
}

/**
 * Skin Plaza assigns every `glb_3d` / `procedural_3d` / `sprite_2d` package a synthetic fallback cat skin
 * (`furColor: '#17161c'`, `noseColor: '#f29aa8'`, `pattern: 'solid'`). Strip that placeholder pink/red nose
 * while an open 3D/2D character is loading (or unavailable) so peers never see a jarring "red-nosed black cat".
 */
export function isPlazaOpenCharPlaceholderSkin(
  skin: CatSkinConfig | null | undefined,
  app?: Pick<VisitCatAppearance, 'hasOpen3D' | 'hasSprite2D' | 'plazaShortCode'> | null,
): boolean {
  if (!skin) return false;
  const fur = (skin.furColor || '').trim().toLowerCase();
  const nose = (skin.noseColor || '').trim().toLowerCase();
  const isDefaultPlaceholderColors =
    fur === '#17161c' && nose === '#f29aa8' && (!skin.pattern || skin.pattern === 'solid');
  if (!isDefaultPlaceholderColors) return false;
  if (app?.hasOpen3D || app?.hasSprite2D) return true;
  const code = normalizeValidPlazaCode(app?.plazaShortCode);
  return code.startsWith('KC3D-') || code.startsWith('KC2D-') || skin.builtin === false;
}

export function sanitizeLoadingPlaceholderSkin(
  skin: CatSkinConfig,
  stripPinkNose: boolean,
): CatSkinConfig {
  if (!stripPinkNose || !skin.noseColor) return skin;
  const next: CatSkinConfig = { ...skin };
  delete next.noseColor;
  return next;
}

const MAX_VISIT_PLAZA_CACHE = 6;
const MAX_VISIT_ACC_CACHE = 16;

const sharedPlazaSkinCache = new Map<string, PlazaAdoptPackage>();
const sharedPlazaSkinInFlight = new Map<string, Promise<PlazaAdoptPackage | null>>();
const sharedCommunityAccCache = new Map<string, AccessoryPackageSpec>();
const sharedCommunityAccInFlight = new Map<string, Promise<AccessoryPackageSpec | null>>();

function setLruEntry<V>(map: Map<string, V>, key: string, value: V, maxSize: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
    else break;
  }
}

export function clearVisitPlazaSkinCache(): void {
  sharedPlazaSkinCache.clear();
  sharedCommunityAccCache.clear();
}

export function invalidateVisitPlazaSkinCacheEntry(code: string): void {
  const key = normalizeValidPlazaCode(code);
  if (key) {
    sharedPlazaSkinCache.delete(key);
  }
}

export function resolveVisitPlazaSkinCached(code: string): Promise<PlazaAdoptPackage | null> {
  const key = normalizeValidPlazaCode(code);
  if (!key) return Promise.resolve(null);
  const hit = sharedPlazaSkinCache.get(key);
  if (hit) {
    // Refresh LRU recency
    sharedPlazaSkinCache.delete(key);
    sharedPlazaSkinCache.set(key, hit);
    return Promise.resolve(hit);
  }
  const existing = sharedPlazaSkinInFlight.get(key);
  if (existing) return existing;
  // Skip Base64-inlining large GLB binaries & strip heavy studio editor blobs during live Visit to protect WebView2's 40 MB V8 heap!
  const p = resolveAdoptCode(key, undefined, {
    skipInlineGlb: true,
    stripEditorPartBlobs: true,
    timeoutMs: 15_000,
  })
    .then((res) => {
      if (res.ok && res.pkg) {
        if (isPlazaPkgCustomPartsComplete(res.pkg)) {
          setLruEntry(sharedPlazaSkinCache, key, res.pkg, MAX_VISIT_PLAZA_CACHE);
        }
        return res.pkg;
      }
      // Never permanently negative-cache transient fetch failures (otherwise a single blip locks Eva/GLB into a black cat!)
      return null;
    })
    .catch(() => null)
    .finally(() => {
      sharedPlazaSkinInFlight.delete(key);
    });
  sharedPlazaSkinInFlight.set(key, p);
  return p;
}

export function resolveVisitCommunityAccCached(code: string): Promise<AccessoryPackageSpec | null> {
  const key = code.trim().toUpperCase();
  if (!key) return Promise.resolve(null);
  const hit = sharedCommunityAccCache.get(key);
  if (hit) {
    sharedCommunityAccCache.delete(key);
    sharedCommunityAccCache.set(key, hit);
    return Promise.resolve(hit);
  }
  const existing = sharedCommunityAccInFlight.get(key);
  if (existing) return existing;
  const p = resolveAccessoryCodeAsync(key)
    .then((res) => {
      const spec = res && res.ok ? res.payload.communitySpec ?? null : null;
      if (spec) {
        setLruEntry(sharedCommunityAccCache, key, spec, MAX_VISIT_ACC_CACHE);
      }
      return spec;
    })
    .catch(() => null)
    .finally(() => {
      sharedCommunityAccInFlight.delete(key);
    });
  sharedCommunityAccInFlight.set(key, p);
  return p;
}

export interface VisitAppearanceApplyOptions {
  fallbackSkin?: CatSkinConfig;
  fallbackNick?: string;
  fallbackCollar?: 'none' | 'red' | 'blue' | 'pink' | 'green';
  fallbackTagMaterial?: 'gold' | 'silver' | 'rose';
  /** Force headphones on (e.g. during Focus mode). */
  forceHeadset?: boolean;
  /** Suppress `headTop` wardrobe accessory (e.g. if a scene enforces a fixed hat). */
  suppressHeadTop?: boolean;
  /** Suppress `neck` wardrobe accessory (e.g. piano formal attire bowtie). */
  suppressNeck?: boolean;
  /** Skip applying santaHat / golden crown on the engine (e.g. when scene uses dedicated headwear). */
  suppressEngineHeadgear?: boolean;
  /** Notifies caller whether an open 3D character (`glb_3d` / `procedural_3d` / `naiwa`) is currently active (e.g. to hide cat cushions). */
  onOpen3DChanged?: (isOpen3d: boolean) => void;
  /** Pre-resolved or P2P-fallback custom 3D parts to apply immediately before or in place of CDN lookup. */
  overrideCustomParts3D?: CustomCatParts2D | null;
  /** Pre-resolved local open 3D / 2D standee character (e.g. host's own disk-cached GLB/procedural3D/sprite2D in co-op stages). */
  overridePlazaCharacter?: CustomCharacter3DInput | null;
  /** Invoked when a cat expects custom 3D parts (via plazaShortCode or hasCustomParts3D) but none are available yet, so main can request P2P fallback chunks. */
  onPlazaPartsMissing?: (info: { skinId: string; shortCode?: string }) => void;
  /** Invoked after async wardrobe parts & accessories finish applying onto the 3D engine. */
  onApplied?: () => void;
}

/** Returns true if the synced appearance has any head-top headgear (wardrobe headTop, santaHat, or golden/diamond/twin crown). */
export function appearanceHasHeadTopGear(app: VisitCatAppearance | null | undefined): boolean {
  if (!app) return false;
  if (app.santaHat || app.crown?.visible) return true;
  const acc = app.accessories;
  return Boolean(
    acc?.headTop || acc?.communityCodes?.headTop || acc?.customSlotShortCodes?.headTop,
  );
}

const PLAZA_META_RETRY_DELAYS_MS: readonly number[] = [1800, 4500, 10000, 20000];
const OPEN_CHAR_LOAD_RETRY_DELAYS_MS: readonly number[] = [3000, 8000, 18000];

export function resolveOpenCharacterSpecFromPkg(
  pkg: PlazaAdoptPackage | null | undefined,
  fallbackId: string,
): CustomCharacter3DInput | null {
  if (!pkg) return null;
  if (
    pkg.procedural3d &&
    Array.isArray(pkg.procedural3d.primitives) &&
    pkg.procedural3d.primitives.length > 0
  ) {
    return {
      kind: 'procedural_3d',
      id: pkg.id || fallbackId,
      procedural3d: pkg.procedural3d,
    };
  }
  if (pkg.glb3d && (pkg.glb3d.dataUrl || pkg.glb3d.url)) {
    return {
      kind: 'glb_3d',
      id: pkg.id || fallbackId,
      glb3d: pkg.glb3d,
    };
  }
  if (
    pkg.sprite2d &&
    hasValidSprite2DSpec(pkg) &&
    (pkg.characterKind === 'sprite_2d' || Boolean(pkg.sprite2d.layers))
  ) {
    return {
      kind: 'sprite_2d',
      id: pkg.id || fallbackId,
      sprite2d: pkg.sprite2d,
    };
  }
  return null;
}

/**
 * Reusable 3D wardrobe/accessory/plaza-parts controller that binds to any `KuroCatEngine3D`
 * instance across independent guest windows, dual fishing, dual cat cafe, and piano duet!
 */
export class VisitAppearance3DController {
  private engine: KuroCatEngine3D | null;
  private acc3d: AccessoryStage3D | null = null;
  private parts3d: CustomParts3DStage | null = null;
  private stagePromise: Promise<void> | null = null;
  private retryTimer: number | null = null;
  private applySeq = 0;
  private disposed = false;

  constructor(engine: KuroCatEngine3D) {
    this.engine = engine;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private mountOpenCharacterOnEngine(
    seq: number,
    eng: KuroCatEngine3D,
    app: VisitCatAppearance,
    opts: VisitAppearanceApplyOptions,
    spec: CustomCharacter3DInput,
    validPlazaCode: string,
    openCharRetryAttempt = 0,
  ): void {
    const canRetryOnError =
      Boolean(validPlazaCode) &&
      (spec.kind === 'glb_3d' || spec.kind === 'sprite_2d') &&
      openCharRetryAttempt < OPEN_CHAR_LOAD_RETRY_DELAYS_MS.length;

    eng.setPlazaCustomCharacter(spec, {
      onError: canRetryOnError
        ? () => {
            if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;
            this.scheduleOpenCharRetry(seq, eng, app, opts, validPlazaCode, openCharRetryAttempt);
          }
        : undefined,
    });
    eng.setCollar('none');
    eng.setNameTag({ enabled: false, name: '' });
    eng.setSantaHatVisible(false, false);
    eng.setCrownVisible(false, 'gold');
    eng.setChristmasScarfVisible(false, false);
    eng.setHeadphones(false);
    this.acc3d?.apply(createEmptyLoadout());
    void this.parts3d?.apply(null, app.skin);
    opts.onOpen3DChanged?.(true);
    if (spec.kind === 'procedural_3d' || spec.kind === 'dafeiyu_2d') {
      opts.onApplied?.();
    }
  }

  private scheduleOpenCharRetry(
    seq: number,
    eng: KuroCatEngine3D,
    app: VisitCatAppearance,
    opts: VisitAppearanceApplyOptions,
    validPlazaCode: string,
    attempt: number,
  ): void {
    if (
      attempt >= OPEN_CHAR_LOAD_RETRY_DELAYS_MS.length ||
      this.disposed ||
      this.applySeq !== seq ||
      this.engine !== eng
    ) {
      return;
    }
    this.clearRetryTimer();
    const delayMs = OPEN_CHAR_LOAD_RETRY_DELAYS_MS[attempt];
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;
      void (async () => {
        invalidateVisitPlazaSkinCacheEntry(validPlazaCode);
        const retryPkg = await resolveVisitPlazaSkinCached(validPlazaCode);
        if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;
        const spec = resolveOpenCharacterSpecFromPkg(retryPkg, app.skin.id);
        if (spec) {
          this.mountOpenCharacterOnEngine(seq, eng, app, opts, spec, validPlazaCode, attempt + 1);
          return;
        }
        if (attempt + 1 < OPEN_CHAR_LOAD_RETRY_DELAYS_MS.length) {
          this.scheduleOpenCharRetry(seq, eng, app, opts, validPlazaCode, attempt + 1);
        }
      })();
    }, delayMs);
  }

  private schedulePlazaRetry(
    seq: number,
    eng: KuroCatEngine3D,
    app: VisitCatAppearance,
    opts: VisitAppearanceApplyOptions,
    validPlazaCode: string,
    attempt: number,
  ): void {
    if (
      attempt >= PLAZA_META_RETRY_DELAYS_MS.length ||
      this.disposed ||
      this.applySeq !== seq ||
      this.engine !== eng
    ) {
      return;
    }
    this.clearRetryTimer();
    const delayMs = PLAZA_META_RETRY_DELAYS_MS[attempt];
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;
      void (async () => {
        if (app.hasCustomParts3D || app.hasSprite2D || app.hasOpen3D) {
          const cached = sharedPlazaSkinCache.get(validPlazaCode);
          if (
            cached &&
            !resolveOpenCharacterSpecFromPkg(cached, app.skin.id) &&
            !hasAnyCustomParts3D(cached.customParts3D) &&
            !hasAnyCustomParts3D(cached.customParts2D)
          ) {
            sharedPlazaSkinCache.delete(validPlazaCode);
          }
        }
        const retryPkg = await resolveVisitPlazaSkinCached(validPlazaCode);
        if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;

        const openSpec = resolveOpenCharacterSpecFromPkg(retryPkg, app.skin.id);
        if (openSpec) {
          this.mountOpenCharacterOnEngine(seq, eng, app, opts, openSpec, validPlazaCode, 0);
          return;
        }
        const retryParts =
          retryPkg?.customParts3D && hasAnyCustomParts3D(retryPkg.customParts3D)
            ? retryPkg.customParts3D
            : retryPkg?.customParts2D && hasAnyCustomParts3D(retryPkg.customParts2D)
              ? retryPkg.customParts2D
              : null;
        if (retryParts) {
          await this.parts3d?.apply(retryParts, app.skin);
          opts.onApplied?.();
          return;
        }
        const stillExpected = Boolean(
          !retryPkg ||
            app.hasCustomParts3D ||
            app.hasOpen3D ||
            app.hasSprite2D ||
            (retryPkg.customParts3D && Object.keys(retryPkg.customParts3D).length > 0) ||
            (retryPkg.customParts2D && Object.keys(retryPkg.customParts2D).length > 0),
        );
        if (stillExpected && attempt + 1 < PLAZA_META_RETRY_DELAYS_MS.length) {
          this.schedulePlazaRetry(seq, eng, app, opts, validPlazaCode, attempt + 1);
        }
      })();
    }, delayMs);
  }

  private ensureStages(): Promise<void> {
    if (this.disposed || !this.engine) return Promise.resolve();
    if (this.acc3d && this.parts3d) return Promise.resolve();
    if (this.stagePromise) return this.stagePromise;
    const targetEngine = this.engine;
    this.stagePromise = Promise.all([
      import('../wardrobeAccessories'),
      import('../wardrobeParts3d'),
    ])
      .then(([accMod, partsMod]) => {
        if (this.disposed || this.engine !== targetEngine) return;
        if (!this.acc3d) this.acc3d = new accMod.AccessoryStage3D(targetEngine);
        if (!this.parts3d) this.parts3d = new partsMod.CustomParts3DStage(targetEngine);
      })
      .catch((err) => {
        console.warn('[KuroCat-Visit] ensureStages failed:', err);
      })
      .finally(() => {
        this.stagePromise = null;
      });
    return this.stagePromise;
  }

  public apply(
    app: VisitCatAppearance | null | undefined,
    opts: VisitAppearanceApplyOptions = {},
  ): void {
    if (this.disposed || !this.engine) return;
    const eng = this.engine;
    const seq = ++this.applySeq;
    this.clearRetryTimer();
    const forceHeadset = Boolean(opts.forceHeadset);

    if (!app || !app.skin) {
      if (opts.fallbackSkin?.id === 'dafeiyu') {
        eng.setRenderStyle('2d');
        eng.setCatSkin(opts.fallbackSkin);
        eng.setPlazaCustomCharacter({ kind: 'dafeiyu_2d', id: 'dafeiyu' });
        eng.setCollar('none');
        eng.setNameTag({ enabled: false, name: '' });
        eng.setSantaHatVisible(false, false);
        eng.setCrownVisible(false, 'gold');
        eng.setChristmasScarfVisible(false, false);
        eng.setHeadphones(false);
        this.acc3d?.apply(createEmptyLoadout());
        void this.parts3d?.apply(null, opts.fallbackSkin);
        opts.onOpen3DChanged?.(true);
        opts.onApplied?.();
        return;
      }
      eng.setRenderStyle('3d');
      if (opts.fallbackSkin) {
        eng.setPlazaCustomCharacter(null);
        eng.setCatSkin(opts.fallbackSkin);
      }
      opts.onOpen3DChanged?.(opts.fallbackSkin?.id === 'naiwa');
      if (opts.fallbackCollar !== undefined) {
        eng.setCollar(opts.fallbackCollar);
      }
      if (opts.fallbackNick !== undefined) {
        eng.setNameTag({
          enabled: true,
          name: opts.fallbackNick.slice(0, 8),
          material: opts.fallbackTagMaterial ?? 'gold',
        });
      }
      eng.setSantaHatVisible(false, false);
      eng.setCrownVisible(false, 'gold');
      eng.setChristmasScarfVisible(false, false);
      eng.setHeadphones(forceHeadset);
      this.acc3d?.apply({ ...createEmptyLoadout(), headset: forceHeadset });
      if (opts.fallbackSkin) {
        void this.parts3d?.apply(null, opts.fallbackSkin);
      }
      opts.onApplied?.();
      return;
    }

    if (app.renderMode === '2d' || app.renderMode === '3d') {
      eng.setRenderStyle(app.renderMode === '2d' ? '2d' : '3d');
    } else {
      eng.setRenderStyle('3d');
    }

    if (app.skin.id === 'dafeiyu') {
      eng.setCatSkin(app.skin);
      eng.setPlazaCustomCharacter({ kind: 'dafeiyu_2d', id: 'dafeiyu' });
      eng.setCollar('none');
      eng.setNameTag({ enabled: false, name: '' });
      eng.setSantaHatVisible(false, false);
      eng.setCrownVisible(false, 'gold');
      eng.setChristmasScarfVisible(false, false);
      eng.setHeadphones(false);
      this.acc3d?.apply(createEmptyLoadout());
      void this.parts3d?.apply(null, app.skin);
      opts.onOpen3DChanged?.(true);
      opts.onApplied?.();
      return;
    }

    const validPlazaCode = normalizeValidPlazaCode(app.plazaShortCode);
    const strippedPlaceholderNose = isPlazaOpenCharPlaceholderSkin(app.skin, app);
    const initialDisplaySkin = sanitizeLoadingPlaceholderSkin(app.skin, strippedPlaceholderNose);

    if (opts.overridePlazaCharacter) {
      eng.setCatSkin(initialDisplaySkin);
      this.mountOpenCharacterOnEngine(seq, eng, app, opts, opts.overridePlazaCharacter, validPlazaCode, 0);
      return;
    }

    const acc = app.accessories;
    const suppressHeadTop = Boolean(opts.suppressHeadTop);
    const suppressNeck = Boolean(opts.suppressNeck);
    const suppressEngineHeadgear = Boolean(opts.suppressEngineHeadgear);

    const hasNeckAccessory =
      !suppressNeck &&
      Boolean(acc?.neck || acc?.communityCodes?.neck || acc?.customSlotShortCodes?.neck);
    const hasChristmasScarf = !suppressNeck && Boolean(app.christmasScarf);
    const hideCollarStrap = hasNeckAccessory || hasChristmasScarf || suppressNeck;
    const hideNameTag = hasChristmasScarf || suppressNeck;

    eng.setCatSkin(initialDisplaySkin);
    eng.setCollar(hideCollarStrap ? 'none' : (app.collar ?? opts.fallbackCollar ?? 'none'));
    const fallbackName = (opts.fallbackNick || app.skin.name || '小猫').slice(0, 8);
    if (hideNameTag) {
      eng.setNameTag({ enabled: false, name: '' });
    } else {
      const baseTag =
        app.nameTag && typeof app.nameTag.enabled === 'boolean'
          ? app.nameTag
          : {
              enabled: true,
              name: fallbackName,
              material: opts.fallbackTagMaterial ?? 'silver',
            };
      eng.setNameTag(
        hasNeckAccessory
          ? { ...baseTag, pendantOnly: true, collarEnabled: false, withBell: false }
          : baseTag,
      );
    }
    eng.setSantaHatVisible(!suppressEngineHeadgear && Boolean(app.santaHat), false);
    eng.setCrownVisible(
      !suppressEngineHeadgear && Boolean(app.crown?.visible),
      app.crown?.variant ?? 'gold',
    );
    eng.setChristmasScarfVisible(hasChristmasScarf, false);

    const baseHeadTop = suppressHeadTop ? null : (acc?.headTop ?? null);
    const baseNeck = suppressNeck ? null : (acc?.neck ?? null);
    const baseLoadout: AccessoryLoadout = {
      ...createEmptyLoadout(),
      headTop: baseHeadTop,
      ...(!suppressHeadTop && acc?.headTopColor ? { headTopColor: acc.headTopColor } : {}),
      ...(!suppressHeadTop && acc?.headTopAccent ? { headTopAccent: acc.headTopAccent } : {}),
      face: acc?.face ?? null,
      neck: baseNeck,
      ...(!suppressNeck && acc?.neckColor ? { neckColor: acc.neckColor } : {}),
      ...(!suppressNeck && acc?.neckAccent ? { neckAccent: acc.neckAccent } : {}),
      headset: Boolean(acc?.headset) || forceHeadset,
      ...(acc?.transforms ? { transforms: acc.transforms } : {}),
    };

    const hasCommunityCodes = Boolean(
      acc?.communityCodes &&
        Object.entries(acc.communityCodes).some(([slot, code]) => {
          if (!code) return false;
          if (suppressHeadTop && slot === 'headTop') return false;
          if (suppressNeck && slot === 'neck') return false;
          return true;
        }),
    );
    const hasCustomSlotCodes = Boolean(
      acc?.customSlotShortCodes &&
        Object.entries(acc.customSlotShortCodes).some(([slot, code]) => {
          if (!code) return false;
          if (suppressHeadTop && slot === 'headTop') return false;
          if (suppressNeck && slot === 'neck') return false;
          return true;
        }),
    );

    const hasOverrideParts = Boolean(
      opts.overrideCustomParts3D && hasAnyCustomParts3D(opts.overrideCustomParts3D),
    );

    const needsWardrobeStage = Boolean(
      validPlazaCode ||
        hasOverrideParts ||
        app.hasCustomParts3D ||
        app.hasOpen3D ||
        app.hasSprite2D ||
        baseLoadout.headTop ||
        baseLoadout.face ||
        baseLoadout.neck ||
        baseLoadout.headset ||
        hasCommunityCodes ||
        hasCustomSlotCodes,
    );

    if (!needsWardrobeStage) {
      eng.setPlazaCustomCharacter(null);
      eng.setHeadphones(forceHeadset);
      this.acc3d?.apply({ ...createEmptyLoadout(), headset: forceHeadset });
      void this.parts3d?.apply(null, app.skin);
      opts.onOpen3DChanged?.(app.skin.id === 'naiwa');
      opts.onApplied?.();
      return;
    }

    void (async () => {
      await this.ensureStages();
      if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;

      // Apply immediate built-in accessories (e.g. sprout, halo, glasses, scarf, headphones) without waiting for CDN
      this.acc3d?.apply(baseLoadout);

      // Apply local / P2P-supplied custom parts immediately before waiting for CDN so skins pop in instantly
      if (hasOverrideParts && opts.overrideCustomParts3D) {
        await this.parts3d?.apply(opts.overrideCustomParts3D, app.skin);
        if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;
      }

      let plazaPkg: PlazaAdoptPackage | null = null;
      if (validPlazaCode) {
        plazaPkg = await resolveVisitPlazaSkinCached(validPlazaCode);
        if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;
      }

      const openSpec = resolveOpenCharacterSpecFromPkg(plazaPkg, app.skin.id);
      if (openSpec) {
        this.mountOpenCharacterOnEngine(seq, eng, app, opts, openSpec, validPlazaCode, 0);
        return;
      }

      eng.setPlazaCustomCharacter(null);
      // If Plaza resolved cleanly to a genuine parametric_cat that intentionally uses a pink nose, restore it.
      if (strippedPlaceholderNose && plazaPkg && plazaPkg.characterKind === 'parametric_cat') {
        eng.setCatSkin(app.skin);
      }

      opts.onOpen3DChanged?.(app.skin.id === 'naiwa');
      const effectiveParts =
        plazaPkg?.customParts3D && hasAnyCustomParts3D(plazaPkg.customParts3D)
          ? plazaPkg.customParts3D
          : plazaPkg?.customParts2D && hasAnyCustomParts3D(plazaPkg.customParts2D)
            ? plazaPkg.customParts2D
            : (opts.overrideCustomParts3D ?? null);
      await this.parts3d?.apply(effectiveParts, app.skin);
      if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;

      // Resilience / Anti-White-Cat & Anti-Red-Nose-Cat Guarantee:
      // Notify caller for P2P fallback parts and schedule internal CDN retries when custom parts or open 3D assets are missing.
      const pkgExpectedParts = Boolean(
        (plazaPkg?.customParts3D && Object.keys(plazaPkg.customParts3D).length > 0) ||
          (plazaPkg?.customParts2D && Object.keys(plazaPkg.customParts2D).length > 0),
      );
      if (
        !hasAnyCustomParts3D(effectiveParts) &&
        ((Boolean(validPlazaCode) && (!plazaPkg || pkgExpectedParts)) ||
          Boolean(app.hasCustomParts3D) ||
          Boolean(app.hasOpen3D) ||
          Boolean(app.hasSprite2D))
      ) {
        opts.onPlazaPartsMissing?.({ skinId: app.skin.id, shortCode: app.plazaShortCode });
        if (validPlazaCode) {
          this.schedulePlazaRetry(seq, eng, app, opts, validPlazaCode, 0);
        }
      }

      const finalLoadout: AccessoryLoadout = { ...baseLoadout };
      if (acc?.communityCodes) {
        const commSlots: Partial<Record<AccessorySlot, CommunitySlotAccessory | null>> = {};
        for (const slot of ['headTop', 'face', 'neck'] as const) {
          if (suppressHeadTop && slot === 'headTop') continue;
          if (suppressNeck && slot === 'neck') continue;
          const code = acc.communityCodes[slot];
          if (!code) continue;
          const spec = await resolveVisitCommunityAccCached(code);
          if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;
          if (spec) {
            commSlots[slot] = { id: `visit-${code}`, shortCode: code, name: code, spec };
          }
        }
        if (Object.keys(commSlots).length > 0) {
          finalLoadout.communitySlotAccessories = commSlots;
        }
      }

      if (acc?.customSlotShortCodes) {
        const customSlots: Partial<Record<AccessoryTabSlot, CustomSlotAccessory | null>> = {};
        for (const slot of ['headTop', 'face', 'neck', 'headset'] as const) {
          if (suppressHeadTop && slot === 'headTop') continue;
          if (suppressNeck && slot === 'neck') continue;
          const code = acc.customSlotShortCodes[slot];
          if (!code) continue;
          const ownerPkg =
            code === app.plazaShortCode ? plazaPkg : await resolveVisitPlazaSkinCached(code);
          if (this.disposed || this.applySeq !== seq || this.engine !== eng) return;
          const slotData = ownerPkg?.accessories?.customSlotAccessories?.[slot];
          if (slotData?.dataUrl) {
            customSlots[slot] = slotData;
          }
        }
        if (Object.keys(customSlots).length > 0) {
          finalLoadout.customSlotAccessories = customSlots;
        }
      }

      if (plazaPkg?.accessories?.customSticker?.dataUrl) {
        finalLoadout.customSticker = plazaPkg.accessories.customSticker;
      }

      this.acc3d?.apply(finalLoadout);
      opts.onApplied?.();
    })();
  }

  public dispose(): void {
    this.disposed = true;
    this.applySeq += 1;
    this.clearRetryTimer();
    if (this.acc3d) {
      this.acc3d.dispose();
      this.acc3d = null;
    }
    if (this.parts3d) {
      this.parts3d.dispose();
      this.parts3d = null;
    }
    this.engine = null;
  }
}
