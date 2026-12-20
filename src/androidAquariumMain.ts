import { mountAquariumView } from './aquariumView';
import {
  AQUARIUM_MAX_SLOTS,
  AQUARIUM_SPECIES,
  AQUARIUM_SPECIES_MAP,
  calcAquariumTreatYield,
  loadAquariumState,
  normalizeAquariumState,
  saveAquariumState,
  seedAquariumFromFishingSnapshot,
  type AquariumCatchEventPayload,
  type AquariumFishEntry,
  type AquariumSpeciesSpec,
  type AquariumState,
} from './aquariumTypes';
import { ensureStudioCoopSprites } from './coopFishProcedural';
import {
  DEFAULT_FISHING_SNAPSHOT,
  loadFishingSnapshot,
  normalizeFishingSnapshot,
  saveFishingSnapshot,
  type FishingSnapshot,
  type FishingTreatFlavor,
} from './fishingTypes';

interface KuroAquariumAndroidBridge {
  getAquariumStateJson(): string;
  saveAquariumStateJson(json: string): void;
  getFishingStateJson(): string;
  saveFishingStateJson(json: string): void;
  getLocale(): string;
  closeWindow(): void;
  feedTreat?(flavor: string): void;
}

declare global {
  interface Window {
    KuroAquariumAndroid?: KuroAquariumAndroidBridge;
    __kuroAquariumRefresh?: (catchJson?: string) => void;
  }
}

const INSPECT_AUTO_CLOSE_MS = 5500;

const FLAVOR_LABEL_ZH: Record<FishingTreatFlavor, string> = {
  chicken: '🍗 鸡肉猫条',
  salmon: '🍣 三文鱼猫条',
  lobster: '🦞 龙虾猫条',
};

const FLAVOR_LABEL_EN: Record<FishingTreatFlavor, string> = {
  chicken: '🍗 Chicken Treat',
  salmon: '🍣 Salmon Treat',
  lobster: '🦞 Lobster Treat',
};

const FLAVOR_ICON: Record<FishingTreatFlavor, string> = {
  chicken: '🍗',
  salmon: '🍣',
  lobster: '🦞',
};

const QUALITY_ZH = ['普通', '银星', '金星', '幻彩'];
const QUALITY_EN = ['Normal', 'Silver', 'Gold', 'Prismatic'];

function getAndroidBridge(): KuroAquariumAndroidBridge | null {
  return typeof window !== 'undefined' && window.KuroAquariumAndroid ? window.KuroAquariumAndroid : null;
}

const RAW_DEMO_PARAM = !getAndroidBridge() ? new URLSearchParams(location.search).get('demo') : null;
const IS_PREVIEW = RAW_DEMO_PARAM === '1' || RAW_DEMO_PARAM === 'all' || RAW_DEMO_PARAM === 'coop';

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

function readLocaleFromBridge(): string {
  const bridge = getAndroidBridge();
  if (bridge) {
    try {
      const loc = bridge.getLocale();
      if (typeof loc === 'string' && loc.trim()) return loc.trim();
    } catch {
      // ignore
    }
  }
  return typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'zh-CN';
}

function readAquariumFromSource(): AquariumState {
  const bridge = getAndroidBridge();
  if (bridge) {
    try {
      const parsed = parseJsonSafe<unknown>(bridge.getAquariumStateJson());
      if (parsed && typeof parsed === 'object') {
        return normalizeAquariumState(parsed);
      }
    } catch {
      // fall through to localStorage fallback
    }
  }
  return loadAquariumState();
}

function readFishingFromSource(): FishingSnapshot {
  const bridge = getAndroidBridge();
  if (bridge) {
    try {
      const parsed = parseJsonSafe<unknown>(bridge.getFishingStateJson());
      if (parsed && typeof parsed === 'object') {
        return normalizeFishingSnapshot(parsed);
      }
    } catch {
      // fall through to localStorage fallback
    }
  }
  return loadFishingSnapshot();
}

let currentLocaleTag = readLocaleFromBridge();
let currentLocale: 'zh' | 'en' = currentLocaleTag.toLowerCase().startsWith('zh') ? 'zh' : 'en';
let aquariumState: AquariumState = IS_PREVIEW
  ? normalizeAquariumState(null)
  : readAquariumFromSource();
let fishingSnapshot: FishingSnapshot = IS_PREVIEW
  ? normalizeFishingSnapshot(DEFAULT_FISHING_SNAPSHOT)
  : readFishingFromSource();

let activeDrawerTab: 'tank' | 'dex' = 'tank';
let drawerOpen = false;
let toastTimer: number | null = null;
let clearTankConfirmPending = false;
let clearTankConfirmTimer: number | null = null;
let coopStudioSubscribed = false;

// Tap-fish Inspect Card countdown state (pauses on touch / hover)
let inspectedSpeciesId: AquariumFishEntry['speciesId'] | null = null;
let inspectRemainingMs = 0;
let inspectPaused = false;
let inspectLastTickMs = 0;
let inspectRafId: number | null = null;

// DOM refs
const statusTextEl = document.getElementById('aq-status-text') as HTMLSpanElement;
const closeTankBtn = document.getElementById('aq-btn-close-tank') as HTMLButtonElement;
const labelsBtn = document.getElementById('aq-btn-labels') as HTMLButtonElement;
const crownBtn = document.getElementById('aq-btn-crown') as HTMLButtonElement;
const manageBtn = document.getElementById('aq-btn-manage') as HTMLButtonElement;
const dupBadgeEl = document.getElementById('aq-dup-badge') as HTMLSpanElement;

const inspectCardEl = document.getElementById('aq-inspect-card') as HTMLDivElement;
const inspectImgEl = document.getElementById('aq-inspect-img') as HTMLImageElement;
const inspectNameEl = document.getElementById('aq-inspect-name') as HTMLDivElement;
const inspectCloseBtn = document.getElementById('aq-inspect-close') as HTMLButtonElement;
const inspectTagsEl = document.getElementById('aq-inspect-tags') as HTMLDivElement;
const inspectBioEl = document.getElementById('aq-inspect-bio') as HTMLDivElement;
const inspectFootEl = document.getElementById('aq-inspect-foot') as HTMLDivElement;
const inspectTimerFillEl = document.getElementById('aq-inspect-timer-fill') as HTMLDivElement;

const drawerEl = document.getElementById('aq-drawer') as HTMLDivElement;
const tabTankBtn = document.getElementById('aq-tab-tank') as HTMLButtonElement;
const tabDexBtn = document.getElementById('aq-tab-dex') as HTMLButtonElement;
const drawerCloseBtn = document.getElementById('aq-drawer-close') as HTMLButtonElement;
const drawerBodyEl = document.getElementById('aq-drawer-body') as HTMLDivElement;
const toastEl = document.getElementById('aq-toast') as HTMLDivElement;

const treatBtns: Record<FishingTreatFlavor, HTMLButtonElement> = {
  chicken: document.getElementById('aq-treat-chicken') as HTMLButtonElement,
  salmon: document.getElementById('aq-treat-salmon') as HTMLButtonElement,
  lobster: document.getElementById('aq-treat-lobster') as HTMLButtonElement,
};
const treatCntEls: Record<FishingTreatFlavor, HTMLSpanElement> = {
  chicken: document.getElementById('aq-cnt-chicken') as HTMLSpanElement,
  salmon: document.getElementById('aq-cnt-salmon') as HTMLSpanElement,
  lobster: document.getElementById('aq-cnt-lobster') as HTMLSpanElement,
};

function isEn(): boolean {
  return currentLocale === 'en';
}

function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.remove('show');
    toastTimer = null;
  }, 2400);
}

function getTotalDuplicates(): number {
  return aquariumState.tankFish.reduce((sum, f) => sum + Math.max(0, f.extraCount || 0), 0);
}

function persistAquariumState(): void {
  aquariumState = normalizeAquariumState(aquariumState);
  if (IS_PREVIEW) return;
  saveAquariumState(aquariumState);
  const bridge = getAndroidBridge();
  if (bridge) {
    try {
      bridge.saveAquariumStateJson(JSON.stringify(aquariumState));
    } catch {
      // localStorage already updated
    }
  }
}

function persistFishingSnapshot(): void {
  fishingSnapshot = normalizeFishingSnapshot(fishingSnapshot);
  if (IS_PREVIEW) return;
  saveFishingSnapshot(fishingSnapshot);
  const bridge = getAndroidBridge();
  if (bridge) {
    try {
      bridge.saveFishingStateJson(JSON.stringify(fishingSnapshot));
    } catch {
      // localStorage already updated
    }
  }
}

function emitTreatDelta(deltas: Partial<Record<FishingTreatFlavor, number>>): void {
  let changed = false;
  for (const flv of ['chicken', 'salmon', 'lobster'] as const) {
    const n = Math.floor(Number(deltas[flv] ?? 0) || 0);
    if (n > 0) {
      fishingSnapshot.treatBag[flv] = (fishingSnapshot.treatBag[flv] ?? 0) + n;
      changed = true;
    }
  }
  if (!changed) return;
  persistFishingSnapshot();
  renderTreatShelf();
}

function refreshCoopSpritesInDom(): void {
  if (drawerOpen) {
    const imgs = drawerBodyEl.querySelectorAll<HTMLImageElement>('img[data-coop-species-id]');
    imgs.forEach((img) => {
      const sid = img.dataset.coopSpeciesId as AquariumFishEntry['speciesId'] | undefined;
      const spec = sid ? AQUARIUM_SPECIES_MAP[sid] : undefined;
      if (!spec) return;
      const nextSrc = spec.spriteUrl;
      if (nextSrc && img.src !== nextSrc) {
        img.src = nextSrc;
      }
    });
  }
  if (inspectedSpeciesId) {
    const spec = AQUARIUM_SPECIES_MAP[inspectedSpeciesId];
    if (spec?.coopExclusive) {
      const nextSrc = spec.spriteUrl;
      if (nextSrc && inspectImgEl.src !== nextSrc) {
        inspectImgEl.src = nextSrc;
      }
    }
  }
}

function requestStudioCoopSprites(): void {
  if (coopStudioSubscribed) return;
  coopStudioSubscribed = true;
  ensureStudioCoopSprites(() => {
    refreshCoopSpritesInDom();
  });
}

function isDexDisplayEntry(entry: AquariumFishEntry): boolean {
  return entry.uid.startsWith('dex-');
}

function resetClearTankConfirm(): void {
  clearTankConfirmPending = false;
  if (clearTankConfirmTimer !== null) {
    window.clearTimeout(clearTankConfirmTimer);
    clearTankConfirmTimer = null;
  }
}

function renderTreatShelf(): void {
  for (const flv of ['chicken', 'salmon', 'lobster'] as const) {
    const stock = Math.max(0, Math.floor(fishingSnapshot.treatBag?.[flv] ?? 0));
    treatCntEls[flv].textContent = String(stock);
    treatBtns[flv].disabled = stock <= 0;
    treatBtns[flv].title = isEn()
      ? `Feed ${FLAVOR_LABEL_EN[flv]} to KuroCat`
      : `给小猫喂 ${FLAVOR_LABEL_ZH[flv]}`;
  }
}

function renderStaticChrome(): void {
  const count = aquariumState.tankFish.length;
  const dupTotal = getTotalDuplicates();

  document.title = isEn() ? 'KuroCat Aquarium' : 'KuroCat 鱼缸';
  closeTankBtn.setAttribute('aria-label', isEn() ? 'Back' : '返回');
  statusTextEl.textContent = isEn() ? `Aquarium · ${count}` : `鱼缸 · ${count}`;

  labelsBtn.classList.toggle('active', aquariumState.showLabels);
  labelsBtn.textContent = isEn() ? '🏷️ Names' : '🏷️ 鱼名';

  const hasCrown = Boolean(
    fishingSnapshot.crownUnlocked ||
      (fishingSnapshot.dexCounts.crown ?? 0) > 0 ||
      fishingSnapshot.diamondCrownUnlocked ||
      (fishingSnapshot.dexCounts.diamond_crown ?? 0) > 0,
  );
  crownBtn.classList.toggle('hidden', !hasCrown);
  crownBtn.classList.toggle('active', aquariumState.showCrownDecor);
  crownBtn.textContent = isEn() ? '👑 Crown' : '👑 沉宝';

  manageBtn.classList.toggle('active', drawerOpen);
  const manageLabel = manageBtn.querySelector('span:first-child');
  if (manageLabel) {
    manageLabel.textContent = isEn() ? '⚙️ Tank & Dex' : '⚙️ 管理与图鉴';
  }

  dupBadgeEl.classList.toggle('hidden', dupTotal <= 0);
  dupBadgeEl.textContent = dupTotal > 0 ? (isEn() ? `Trade ${dupTotal}` : `可换 ${dupTotal}`) : '';

  tabTankBtn.textContent = isEn() ? `🐟 Tank (${count})` : `🐟 缸内 (${count})`;
  tabDexBtn.textContent = isEn() ? '📖 Fish Dex' : '📖 鱼类图鉴';

  engine.update(aquariumState.tankFish, aquariumState.showLabels, hasCrown && aquariumState.showCrownDecor);
  renderTreatShelf();
  if (drawerOpen) {
    renderDrawerBody();
  }
}

function closeInspectCard(): void {
  inspectedSpeciesId = null;
  inspectRemainingMs = 0;
  inspectCardEl.classList.remove('open');
  if (inspectRafId !== null) {
    window.cancelAnimationFrame(inspectRafId);
    inspectRafId = null;
  }
}

function startInspectCountdown(): void {
  if (inspectRafId !== null) window.cancelAnimationFrame(inspectRafId);
  inspectLastTickMs = performance.now();
  const step = (now: number) => {
    if (!inspectedSpeciesId) {
      inspectRafId = null;
      return;
    }
    const dtMs = Math.min(100, Math.max(0, now - inspectLastTickMs));
    inspectLastTickMs = now;
    if (!inspectPaused) {
      inspectRemainingMs = Math.max(0, inspectRemainingMs - dtMs);
    }
    const pct = Math.max(0, Math.min(1, inspectRemainingMs / INSPECT_AUTO_CLOSE_MS));
    inspectTimerFillEl.style.transform = `scaleX(${pct.toFixed(4)})`;
    if (inspectRemainingMs <= 0) {
      closeInspectCard();
      return;
    }
    inspectRafId = window.requestAnimationFrame(step);
  };
  inspectRafId = window.requestAnimationFrame(step);
}

function openInspectCard(entry: AquariumFishEntry): void {
  const spec = AQUARIUM_SPECIES_MAP[entry.speciesId];
  const dexCount = Math.max(
    1 + entry.extraCount,
    Math.floor(Number(fishingSnapshot.dexCounts?.[entry.speciesId] ?? 0) || 0),
  );
  const yieldInfo = calcAquariumTreatYield(entry.speciesId, entry.quality);

  inspectedSpeciesId = entry.speciesId;
  inspectRemainingMs = INSPECT_AUTO_CLOSE_MS;
  inspectPaused = false;
  inspectTimerFillEl.style.transform = 'scaleX(1)';

  inspectImgEl.src = spec.spriteUrl;
  inspectImgEl.alt = isEn() ? spec.nameEn : spec.nameZh;
  inspectNameEl.textContent = isEn() ? spec.nameEn : spec.nameZh;

  const qLabel = isEn() ? QUALITY_EN[entry.quality] : QUALITY_ZH[entry.quality];
  const rLabel = isEn() ? spec.rarityLabelEn : spec.rarityLabelZh;
  const caughtText = isEn() ? `Caught ×${dexCount}` : `已钓 ×${dexCount}`;

  inspectTagsEl.innerHTML = '';
  const rarityTag = document.createElement('span');
  rarityTag.className = 'aq-tag';
  rarityTag.style.background = `${spec.rarityColor}28`;
  rarityTag.style.color = spec.rarityColor;
  rarityTag.textContent = rLabel;
  inspectTagsEl.appendChild(rarityTag);

  for (const txt of [qLabel, `${entry.cm} cm`, caughtText]) {
    const tag = document.createElement('span');
    tag.className = 'aq-tag';
    tag.textContent = txt;
    inspectTagsEl.appendChild(tag);
  }
  if (entry.extraCount > 0) {
    const dupTag = document.createElement('span');
    dupTag.className = 'aq-tag';
    dupTag.style.background = 'rgba(251, 191, 36, 0.22)';
    dupTag.style.color = '#fde68a';
    dupTag.textContent = isEn() ? `+${entry.extraCount} extra` : `重复 ${entry.extraCount}`;
    inspectTagsEl.appendChild(dupTag);
  }

  inspectBioEl.textContent = isEn() ? spec.bioEn : spec.bioZh;

  inspectFootEl.innerHTML = '';
  if (entry.extraCount > 0) {
    const extraBtn = document.createElement('button');
    extraBtn.className = 'aq-btn-lime';
    extraBtn.type = 'button';
    const extraYield = yieldInfo.count * entry.extraCount;
    extraBtn.textContent = isEn()
      ? `Trade Extra → ${FLAVOR_ICON[yieldInfo.flavor]}×${extraYield}`
      : `换余 → ${FLAVOR_ICON[yieldInfo.flavor]}×${extraYield}`;
    extraBtn.addEventListener('click', () => {
      exchangeExtrasForSpecies(entry.speciesId);
      closeInspectCard();
    });
    inspectFootEl.appendChild(extraBtn);
  } else if (isDexDisplayEntry(entry)) {
    const removeBtn = document.createElement('button');
    removeBtn.className = 'aq-btn-subtle';
    removeBtn.type = 'button';
    removeBtn.textContent = isEn() ? 'Remove from Tank' : '移出展示';
    removeBtn.addEventListener('click', () => {
      removeDisplaySpecimenFromTank(entry.speciesId);
      closeInspectCard();
    });
    inspectFootEl.appendChild(removeBtn);
  } else {
    const tradeBtn = document.createElement('button');
    tradeBtn.className = 'aq-btn-lime';
    tradeBtn.type = 'button';
    tradeBtn.textContent = isEn()
      ? `Trade ${FLAVOR_ICON[yieldInfo.flavor]}×${yieldInfo.count}`
      : `🍖 换 ${FLAVOR_ICON[yieldInfo.flavor]}×${yieldInfo.count}`;
    tradeBtn.addEventListener('click', () => {
      exchangeSpecimenFromTank(entry.speciesId);
      closeInspectCard();
    });
    inspectFootEl.appendChild(tradeBtn);
  }

  inspectCardEl.classList.add('open');
  startInspectCountdown();
}

function exchangeExtrasForSpecies(speciesId: AquariumFishEntry['speciesId']): void {
  const entry = aquariumState.tankFish.find((f) => f.speciesId === speciesId);
  if (!entry || entry.extraCount <= 0) return;
  const yieldInfo = calcAquariumTreatYield(speciesId, entry.quality);
  const totalCount = yieldInfo.count * entry.extraCount;
  entry.extraCount = 0;
  persistAquariumState();
  emitTreatDelta({ [yieldInfo.flavor]: totalCount });
  renderStaticChrome();
  showToast(
    isEn()
      ? `Traded extras → ${FLAVOR_LABEL_EN[yieldInfo.flavor]} ×${totalCount}`
      : `已换余 → ${FLAVOR_LABEL_ZH[yieldInfo.flavor]} ×${totalCount}`,
  );
}

function exchangeAllDuplicates(): void {
  const deltas: Record<FishingTreatFlavor, number> = { chicken: 0, salmon: 0, lobster: 0 };
  let cleared = 0;
  for (const entry of aquariumState.tankFish) {
    if (entry.extraCount > 0) {
      const y = calcAquariumTreatYield(entry.speciesId, entry.quality);
      deltas[y.flavor] += y.count * entry.extraCount;
      cleared += entry.extraCount;
      entry.extraCount = 0;
    }
  }
  if (cleared <= 0) return;
  persistAquariumState();
  emitTreatDelta(deltas);
  renderStaticChrome();
  const totalTreats = deltas.chicken + deltas.salmon + deltas.lobster;
  showToast(
    isEn()
      ? `Traded ${cleared} duplicates → ${totalTreats} treats!`
      : `已将 ${cleared} 条重复鱼换成 ${totalTreats} 根猫条！`,
  );
}

function exchangeSpecimenFromTank(speciesId: AquariumFishEntry['speciesId']): void {
  const idx = aquariumState.tankFish.findIndex((f) => f.speciesId === speciesId);
  if (idx < 0) return;
  const entry = aquariumState.tankFish[idx];
  const yieldInfo = calcAquariumTreatYield(speciesId, entry.quality);
  const totalCopies = 1 + Math.max(0, entry.extraCount);
  const totalTreats = yieldInfo.count * totalCopies;
  aquariumState.tankFish.splice(idx, 1);
  persistAquariumState();
  emitTreatDelta({ [yieldInfo.flavor]: totalTreats });
  renderStaticChrome();
  showToast(
    isEn()
      ? `Exchanged → ${FLAVOR_LABEL_EN[yieldInfo.flavor]} ×${totalTreats}`
      : `已换取 ${FLAVOR_LABEL_ZH[yieldInfo.flavor]} ×${totalTreats}`,
  );
}

function removeDisplaySpecimenFromTank(speciesId: AquariumFishEntry['speciesId']): void {
  const idx = aquariumState.tankFish.findIndex((f) => f.speciesId === speciesId);
  if (idx < 0) return;
  const entry = aquariumState.tankFish[idx];
  const spec = AQUARIUM_SPECIES_MAP[speciesId];
  let tradedTreats = 0;
  let tradedFlavor: FishingTreatFlavor | null = null;
  if (entry.extraCount > 0) {
    const yieldInfo = calcAquariumTreatYield(speciesId, entry.quality);
    tradedTreats = yieldInfo.count * entry.extraCount;
    tradedFlavor = yieldInfo.flavor;
  }
  aquariumState.tankFish.splice(idx, 1);
  persistAquariumState();
  if (tradedTreats > 0 && tradedFlavor) {
    emitTreatDelta({ [tradedFlavor]: tradedTreats });
  }
  renderStaticChrome();
  const nm = isEn() ? spec.nameEn : spec.nameZh;
  showToast(
    tradedTreats > 0 && tradedFlavor
      ? isEn()
        ? `Removed ${nm} (extras → ${FLAVOR_LABEL_EN[tradedFlavor]} ×${tradedTreats})`
        : `已移出 ${nm}（重复鱼已换 ${FLAVOR_LABEL_ZH[tradedFlavor]} ×${tradedTreats}）`
      : isEn()
        ? `Removed ${nm} from display`
        : `已将 ${nm} 移出鱼缸展示`,
  );
}

function clearTankDisplay(): void {
  resetClearTankConfirm();
  if (aquariumState.tankFish.length === 0) return;
  const deltas: Record<FishingTreatFlavor, number> = { chicken: 0, salmon: 0, lobster: 0 };
  let tradedDuplicates = 0;
  for (const entry of aquariumState.tankFish) {
    if (entry.extraCount > 0) {
      const y = calcAquariumTreatYield(entry.speciesId, entry.quality);
      deltas[y.flavor] += y.count * entry.extraCount;
      tradedDuplicates += entry.extraCount;
    }
  }
  aquariumState.tankFish = [];
  aquariumState.seededLegacy = true;
  closeInspectCard();
  persistAquariumState();
  const totalTreats = deltas.chicken + deltas.salmon + deltas.lobster;
  if (totalTreats > 0) {
    emitTreatDelta(deltas);
  }
  renderStaticChrome();
  showToast(
    tradedDuplicates > 0
      ? isEn()
        ? `Cleared tank (${tradedDuplicates} extras → ${totalTreats} treats) · Dex intact`
        : `已清空展示（${tradedDuplicates} 条重复鱼已换 ${totalTreats} 猫条），图鉴完整保留`
      : isEn()
        ? 'Cleared tank display · Re-add anytime from Fish Dex'
        : '已清空鱼缸展示，可随时在「图鉴」重新放入',
  );
}

function putDexFishIntoTank(speciesId: AquariumFishEntry['speciesId']): void {
  const spec = AQUARIUM_SPECIES_MAP[speciesId];
  if (!spec) return;
  if (aquariumState.tankFish.some((f) => f.speciesId === speciesId)) return;
  const dexCnt = Math.floor(Number(fishingSnapshot.dexCounts?.[speciesId] ?? 0) || 0);
  if (dexCnt <= 0) return;
  const maxSlots = aquariumState.maxSlots || AQUARIUM_MAX_SLOTS;
  if (aquariumState.tankFish.length >= maxSlots) {
    showToast(isEn() ? `Tank is full (${maxSlots} max)` : `鱼缸已满（最多展示 ${maxSlots} 种）`);
    return;
  }
  const entry: AquariumFishEntry = {
    uid: `dex-${speciesId}-${Date.now()}`,
    speciesId,
    cm: Math.round((spec.minCm + spec.maxCm) * 0.6),
    quality: (dexCnt >= 5 ? 2 : dexCnt >= 2 ? 1 : 0) as 0 | 1 | 2 | 3,
    caughtAt: new Date().toTimeString().slice(0, 5),
    extraCount: 0,
  };
  aquariumState.tankFish.unshift(entry);
  aquariumState.seededLegacy = true;
  persistAquariumState();
  renderStaticChrome();
  engine.splashInFish(entry, aquariumState.dockSide);
  showToast(isEn() ? `Put ${spec.nameEn} into tank!` : `已将 ${spec.nameZh} 放入鱼缸！`);
}

function renderDrawerBody(): void {
  drawerBodyEl.innerHTML = '';

  if (activeDrawerTab === 'tank') {
    const dupTotal = getTotalDuplicates();
    const coopCount = aquariumState.tankFish.filter((f) =>
      Boolean(AQUARIUM_SPECIES_MAP[f.speciesId]?.coopExclusive),
    ).length;
    const soloCount = aquariumState.tankFish.length - coopCount;
    const unlockedSpeciesCount = AQUARIUM_SPECIES.filter(
      (sp) =>
        aquariumState.tankFish.some((f) => f.speciesId === sp.id) ||
        Math.floor(Number(fishingSnapshot.dexCounts?.[sp.id] ?? 0) || 0) > 0,
    ).length;

    const summaryBar = document.createElement('div');
    summaryBar.className = 'aq-summary-bar';
    const summaryMeta = document.createElement('div');
    summaryMeta.className = 'aq-summary-meta';
    const summaryLine = document.createElement('div');
    if (aquariumState.tankFish.length > 0) {
      summaryLine.textContent = isEn()
        ? `Solo ${soloCount} · Co-op ${coopCount}`
        : `单人 ${soloCount} 种 · 双人专属 ${coopCount} 种`;
    } else {
      summaryLine.textContent = isEn()
        ? `Tank empty · ${unlockedSpeciesCount} caught in Dex`
        : `当前展示 0 种 · 图鉴已钓 ${unlockedSpeciesCount} 种`;
    }
    const summarySub = document.createElement('div');
    summarySub.className = 'aq-summary-sub';
    summarySub.textContent =
      dupTotal > 0
        ? isEn()
          ? `${dupTotal} extra fish exchangeable · Re-add any caught fish in Dex`
          : `含历史伴钓与联机渔获 · 重复 ${dupTotal} 条可换猫条`
        : isEn()
          ? 'Includes solo & co-op catches · Toggle display in Fish Dex'
          : '含历史伴钓与联机渔获 · 图鉴中可自由放入展示';
    summaryMeta.append(summaryLine, summarySub);
    summaryBar.appendChild(summaryMeta);

    if (aquariumState.tankFish.length > 0) {
      const clearBtn = document.createElement('button');
      clearBtn.className = clearTankConfirmPending ? 'aq-mini-btn danger-confirm' : 'aq-mini-btn danger';
      clearBtn.type = 'button';
      clearBtn.textContent = clearTankConfirmPending
        ? isEn()
          ? 'Confirm Clear'
          : '再次点击确认'
        : isEn()
          ? 'Clear Tank'
          : '清空鱼缸';
      clearBtn.addEventListener('click', () => {
        if (!clearTankConfirmPending) {
          clearTankConfirmPending = true;
          if (clearTankConfirmTimer !== null) window.clearTimeout(clearTankConfirmTimer);
          clearTankConfirmTimer = window.setTimeout(() => {
            resetClearTankConfirm();
            if (drawerOpen && activeDrawerTab === 'tank') renderDrawerBody();
          }, 3500);
          renderDrawerBody();
          return;
        }
        clearTankDisplay();
      });
      summaryBar.appendChild(clearBtn);
    }
    drawerBodyEl.appendChild(summaryBar);

    if (dupTotal > 0) {
      const banner = document.createElement('div');
      banner.className = 'aq-dup-banner';
      const txt = document.createElement('span');
      txt.textContent = isEn() ? `${dupTotal} duplicate(s) ready to trade` : `重复鱼 ${dupTotal} 条可换猫条`;
      const btn = document.createElement('button');
      btn.className = 'aq-mini-btn accent';
      btn.type = 'button';
      btn.textContent = isEn() ? 'Trade All Extra' : '重复全换猫条';
      btn.addEventListener('click', () => exchangeAllDuplicates());
      banner.append(txt, btn);
      drawerBodyEl.appendChild(banner);
    }

    const optRow = document.createElement('div');
    optRow.className = 'aq-opt-row';
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = aquariumState.autoExchangeDuplicates;
    cb.addEventListener('change', () => {
      aquariumState.autoExchangeDuplicates = cb.checked;
      persistAquariumState();
    });
    const span = document.createElement('span');
    span.textContent = isEn() ? 'Auto-trade duplicate fish to treats' : '重复鱼自动换猫条';
    label.append(cb, span);
    optRow.appendChild(label);
    drawerBodyEl.appendChild(optRow);

    if (aquariumState.tankFish.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'text-align:center;padding:30px 14px;font-size:12.5px;color:rgba(203,213,225,0.74);';
      empty.textContent =
        unlockedSpeciesCount > 0
          ? isEn()
            ? 'Tank is clear — switch to Fish Dex to put caught fish back in!'
            : '鱼缸已清空，切换到「鱼类图鉴」可随时把钓过的鱼放回鱼缸 🐠'
          : isEn()
            ? 'No fish swimming yet — go fishing to fill your aquarium!'
            : '鱼缸里还是空的，去钓鱼就会自动游进来啦 🎣';
      drawerBodyEl.appendChild(empty);
      return;
    }

    for (const entry of aquariumState.tankFish) {
      const spec = AQUARIUM_SPECIES_MAP[entry.speciesId];
      const yieldInfo = calcAquariumTreatYield(entry.speciesId, entry.quality);
      const isDisplayOnly = isDexDisplayEntry(entry);
      const row = document.createElement('div');
      row.className = 'aq-fish-row';

      const img = document.createElement('img');
      img.className = 'aq-fish-row-img';
      if (spec.coopExclusive) {
        img.dataset.coopSpeciesId = spec.id;
      }
      img.src = spec.spriteUrl;
      img.alt = isEn() ? spec.nameEn : spec.nameZh;

      const meta = document.createElement('div');
      meta.className = 'aq-fish-row-meta';

      const nameLine = document.createElement('div');
      nameLine.className = 'aq-fish-row-name';
      const nm = document.createElement('span');
      nm.textContent = isEn() ? spec.nameEn : spec.nameZh;
      nameLine.appendChild(nm);

      if (spec.coopExclusive) {
        const coopPill = document.createElement('span');
        coopPill.className = 'aq-coop-pill';
        coopPill.textContent = isEn() ? 'Co-op' : '双人';
        nameLine.appendChild(coopPill);
      }

      const totalOwned = 1 + Math.max(0, entry.extraCount);
      if (totalOwned > 1) {
        const pill = document.createElement('span');
        pill.className = 'aq-count-pill';
        pill.textContent = `×${totalOwned}`;
        nameLine.appendChild(pill);
      }

      const sub = document.createElement('div');
      sub.className = 'aq-fish-row-sub';
      const qTxt = isEn() ? QUALITY_EN[entry.quality] : QUALITY_ZH[entry.quality];
      const dupTxt =
        entry.extraCount > 0
          ? isEn()
            ? ` · ${entry.extraCount} extra`
            : ` · 重复 ${entry.extraCount}`
          : '';
      sub.textContent = `${isEn() ? spec.rarityLabelEn : spec.rarityLabelZh} · ${qTxt} · ${entry.cm}cm${dupTxt}`;

      meta.append(nameLine, sub);

      const actions = document.createElement('div');
      actions.className = 'aq-fish-row-actions';
      if (entry.extraCount > 0) {
        const extraBtn = document.createElement('button');
        extraBtn.className = 'aq-mini-btn accent';
        extraBtn.type = 'button';
        extraBtn.textContent = isEn() ? 'Extra' : '换余';
        extraBtn.addEventListener('click', () => exchangeExtrasForSpecies(entry.speciesId));
        actions.appendChild(extraBtn);
      }
      if (isDisplayOnly) {
        const removeBtn = document.createElement('button');
        removeBtn.className = 'aq-mini-btn';
        removeBtn.type = 'button';
        removeBtn.textContent = isEn() ? 'Remove' : '移出';
        removeBtn.addEventListener('click', () => removeDisplaySpecimenFromTank(entry.speciesId));
        actions.appendChild(removeBtn);
      } else {
        const tradeBtn = document.createElement('button');
        tradeBtn.className = 'aq-mini-btn';
        tradeBtn.type = 'button';
        tradeBtn.textContent = `${FLAVOR_ICON[yieldInfo.flavor]}×${yieldInfo.count * totalOwned}`;
        tradeBtn.addEventListener('click', () => exchangeSpecimenFromTank(entry.speciesId));
        actions.appendChild(tradeBtn);
      }

      row.append(img, meta, actions);
      drawerBodyEl.appendChild(row);
    }
  } else {
    // Fish Dex Tab: 3 sections (12 Solo + 9 Co-op Exclusive + 4 Treasures & Crowns)
    requestStudioCoopSprites();

    const soloSpecies = AQUARIUM_SPECIES.filter((s) => !s.coopExclusive);
    const coopSpecies = AQUARIUM_SPECIES.filter((s) => Boolean(s.coopExclusive));

    const getSpeciesDexState = (spec: AquariumSpeciesSpec) => {
      const tankMatch = aquariumState.tankFish.find((f) => f.speciesId === spec.id);
      const dexCnt = Math.max(
        tankMatch ? 1 + tankMatch.extraCount : 0,
        Math.floor(Number(fishingSnapshot.dexCounts?.[spec.id] ?? 0) || 0),
      );
      return { tankMatch, dexCnt, unlocked: dexCnt > 0 };
    };

    const appendSectionHead = (titleText: string, hintText?: string, isCoopSection = false) => {
      const head = document.createElement('div');
      head.className = `aq-dex-section-head${isCoopSection ? ' is-coop' : ''}`;
      const titleEl = document.createElement('span');
      titleEl.textContent = titleText;
      head.appendChild(titleEl);
      drawerBodyEl.appendChild(head);
      if (hintText) {
        const hint = document.createElement('div');
        hint.className = 'aq-dex-coop-hint';
        hint.textContent = hintText;
        drawerBodyEl.appendChild(hint);
      }
    };

    const buildFishDexCard = (spec: AquariumSpeciesSpec): HTMLDivElement => {
      const { tankMatch, dexCnt, unlocked } = getSpeciesDexState(spec);
      const card = document.createElement('div');
      card.className = `aq-dex-card${unlocked ? '' : ' locked'}${spec.coopExclusive ? ' is-coop' : ''}`;

      const img = document.createElement('img');
      img.className = 'aq-dex-thumb';
      if (spec.coopExclusive) {
        img.dataset.coopSpeciesId = spec.id;
      }
      img.src = spec.spriteUrl;
      img.alt = unlocked ? (isEn() ? spec.nameEn : spec.nameZh) : '???';

      const info = document.createElement('div');
      info.className = 'aq-dex-info';
      const name = document.createElement('div');
      name.className = 'aq-dex-name';
      name.style.color = unlocked ? spec.rarityColor : '#94a3b8';
      name.textContent = unlocked ? (isEn() ? spec.nameEn : spec.nameZh) : '???';

      const cnt = document.createElement('div');
      cnt.className = 'aq-dex-count';
      if (unlocked) {
        cnt.textContent = isEn() ? `Caught ×${dexCnt}` : `已钓 ×${dexCnt}`;
      } else if (spec.coopExclusive) {
        const coopTag = document.createElement('span');
        coopTag.className = 'aq-dex-coop-tag';
        coopTag.textContent = isEn() ? 'Co-op Only' : '双人限定';
        cnt.appendChild(coopTag);
      } else {
        cnt.textContent = isEn() ? spec.rarityLabelEn : spec.rarityLabelZh;
      }

      info.append(name, cnt);
      card.append(img, info);

      if (unlocked) {
        const actionWrap = document.createElement('div');
        actionWrap.className = 'aq-dex-action';
        if (tankMatch) {
          const badge = document.createElement('span');
          badge.className = 'aq-dex-in-tank';
          badge.textContent = isEn() ? 'In Tank' : '在缸中';
          actionWrap.appendChild(badge);
        } else {
          const putBtn = document.createElement('button');
          putBtn.className = 'aq-mini-btn accent';
          putBtn.type = 'button';
          putBtn.textContent = isEn() ? '+ Tank' : '+ 放入';
          putBtn.addEventListener('click', () => putDexFishIntoTank(spec.id));
          actionWrap.appendChild(putBtn);
        }
        card.appendChild(actionWrap);
      }

      return card;
    };

    // Section 1: Solo Sea Dex (12 species)
    const soloUnlocked = soloSpecies.filter((s) => getSpeciesDexState(s).unlocked).length;
    appendSectionHead(
      isEn()
        ? `🎣 Solo Sea Dex · ${soloUnlocked} / ${soloSpecies.length}`
        : `🎣 单人海产图鉴 · ${soloUnlocked} / ${soloSpecies.length}`,
    );
    const soloGrid = document.createElement('div');
    soloGrid.className = 'aq-dex-grid';
    for (const spec of soloSpecies) {
      soloGrid.appendChild(buildFishDexCard(spec));
    }
    drawerBodyEl.appendChild(soloGrid);

    // Section 2: Co-op Exclusive Dex (9 species)
    const coopUnlocked = coopSpecies.filter((s) => getSpeciesDexState(s).unlocked).length;
    appendSectionHead(
      isEn()
        ? `🤝 Co-op Exclusive Dex · ${coopUnlocked} / ${coopSpecies.length}`
        : `🤝 双人联机限定图鉴 · ${coopUnlocked} / ${coopSpecies.length}`,
      isEn()
        ? 'Unlock in Dual-Cat Fishing · Display freely in your tank'
        : '双人联机钓鱼解锁 · 解锁后可在鱼缸自由放入展示',
      true,
    );
    const coopGrid = document.createElement('div');
    coopGrid.className = 'aq-dex-grid';
    for (const spec of coopSpecies) {
      coopGrid.appendChild(buildFishDexCard(spec));
    }
    drawerBodyEl.appendChild(coopGrid);

    // Section 3: Treasures & Crowns (4 items)
    const specials: Array<{
      id: 'drumstick' | 'crown' | 'diamond_crown' | 'twin_bond_crown';
      emoji: string;
      nameZh: string;
      nameEn: string;
      color: string;
      coopExclusive?: boolean;
    }> = [
      { id: 'drumstick', emoji: '🍗', nameZh: '大鸡腿', nameEn: 'Drumstick', color: '#86efac' },
      { id: 'crown', emoji: '👑', nameZh: '黄金皇冠', nameEn: 'Golden Crown', color: '#facc15' },
      { id: 'diamond_crown', emoji: '💎', nameZh: '钻石皇冠', nameEn: 'Diamond Crown', color: '#7dd3fc' },
      {
        id: 'twin_bond_crown',
        emoji: '🐚',
        nameZh: '羁绊贝壳皇冠',
        nameEn: 'Pearl Shell Crown',
        color: '#fde68a',
        coopExclusive: true,
      },
    ];
    const isSpecialUnlocked = (sp: (typeof specials)[number]) => {
      const cntVal = Math.floor(Number(fishingSnapshot.dexCounts?.[sp.id] ?? 0) || 0);
      return {
        cntVal,
        unlocked:
          cntVal > 0 ||
          (sp.id === 'crown' && fishingSnapshot.crownUnlocked) ||
          (sp.id === 'diamond_crown' && fishingSnapshot.diamondCrownUnlocked) ||
          (sp.id === 'twin_bond_crown' && Boolean(fishingSnapshot.twinCrownUnlocked)),
      };
    };
    const specialUnlocked = specials.filter((sp) => isSpecialUnlocked(sp).unlocked).length;
    appendSectionHead(
      isEn()
        ? `👑 Treasures & Crowns · ${specialUnlocked} / ${specials.length}`
        : `👑 奇珍与皇冠 · ${specialUnlocked} / ${specials.length}`,
    );
    const specialGrid = document.createElement('div');
    specialGrid.className = 'aq-dex-grid';
    for (const sp of specials) {
      const { cntVal, unlocked } = isSpecialUnlocked(sp);
      const card = document.createElement('div');
      card.className = `aq-dex-card${unlocked ? '' : ' locked'}${sp.coopExclusive ? ' is-coop' : ''}`;

      const em = document.createElement('div');
      em.className = 'aq-dex-emoji';
      em.textContent = sp.emoji;

      const info = document.createElement('div');
      info.className = 'aq-dex-info';
      const name = document.createElement('div');
      name.className = 'aq-dex-name';
      name.style.color = unlocked ? sp.color : '#94a3b8';
      name.textContent = unlocked ? (isEn() ? sp.nameEn : sp.nameZh) : '???';

      const cnt = document.createElement('div');
      cnt.className = 'aq-dex-count';
      if (unlocked) {
        const cntTxt = document.createElement('span');
        cntTxt.textContent = isEn() ? `Caught ×${Math.max(1, cntVal)}` : `已钓 ×${Math.max(1, cntVal)}`;
        cnt.appendChild(cntTxt);
        if (sp.coopExclusive) {
          const coopTag = document.createElement('span');
          coopTag.className = 'aq-dex-coop-tag';
          coopTag.textContent = isEn() ? 'Co-op Only' : '双人限定';
          cnt.appendChild(coopTag);
        }
      } else if (sp.coopExclusive) {
        const coopTag = document.createElement('span');
        coopTag.className = 'aq-dex-coop-tag';
        coopTag.textContent = isEn() ? 'Co-op Only' : '双人限定';
        cnt.appendChild(coopTag);
      } else {
        cnt.textContent = isEn() ? 'Special' : '奇珍';
      }

      info.append(name, cnt);
      card.append(em, info);
      specialGrid.appendChild(card);
    }

    drawerBodyEl.appendChild(specialGrid);
  }
}

const engine = mountAquariumView({
  preview: IS_PREVIEW,
  locale: () => currentLocaleTag,
  toast: showToast,
  inspect: (entry) => {
    if (drawerOpen) return;
    openInspectCard(entry);
  },
  onDragWindow: undefined,
});

// Inspect card pause-on-touch/hover listeners
inspectCardEl.addEventListener('mouseenter', () => {
  inspectPaused = true;
});
inspectCardEl.addEventListener('mouseleave', () => {
  inspectPaused = false;
  inspectLastTickMs = performance.now();
});
inspectCardEl.addEventListener(
  'touchstart',
  () => {
    inspectPaused = true;
  },
  { passive: true },
);
inspectCardEl.addEventListener(
  'touchend',
  () => {
    inspectPaused = false;
    inspectLastTickMs = performance.now();
  },
  { passive: true },
);
inspectCloseBtn.addEventListener('click', () => closeInspectCard());

// Controls
labelsBtn.addEventListener('click', () => {
  aquariumState.showLabels = !aquariumState.showLabels;
  persistAquariumState();
  renderStaticChrome();
});

crownBtn.addEventListener('click', () => {
  aquariumState.showCrownDecor = !aquariumState.showCrownDecor;
  persistAquariumState();
  renderStaticChrome();
});

manageBtn.addEventListener('click', () => {
  drawerOpen = !drawerOpen;
  if (drawerOpen) closeInspectCard();
  else resetClearTankConfirm();
  drawerEl.classList.toggle('open', drawerOpen);
  renderStaticChrome();
});

drawerCloseBtn.addEventListener('click', () => {
  drawerOpen = false;
  resetClearTankConfirm();
  drawerEl.classList.remove('open');
  renderStaticChrome();
});

tabTankBtn.addEventListener('click', () => {
  activeDrawerTab = 'tank';
  resetClearTankConfirm();
  tabTankBtn.classList.add('active');
  tabDexBtn.classList.remove('active');
  renderDrawerBody();
});

tabDexBtn.addEventListener('click', () => {
  activeDrawerTab = 'dex';
  resetClearTankConfirm();
  tabDexBtn.classList.add('active');
  tabTankBtn.classList.remove('active');
  renderDrawerBody();
});

closeTankBtn.addEventListener('click', () => {
  const bridge = getAndroidBridge();
  if (bridge) {
    try {
      bridge.closeWindow();
      return;
    } catch {
      // ignore
    }
  }
  window.close();
});

for (const flv of ['chicken', 'salmon', 'lobster'] as const) {
  treatBtns[flv].addEventListener('click', () => {
    const stock = Math.max(0, Math.floor(fishingSnapshot.treatBag?.[flv] ?? 0));
    if (stock <= 0) return;
    const bridge = getAndroidBridge();
    if (bridge && typeof bridge.feedTreat === 'function') {
      try {
        bridge.feedTreat(flv);
        showToast(isEn() ? `Feeding ${FLAVOR_LABEL_EN[flv]}!` : `递出 ${FLAVOR_LABEL_ZH[flv]} 给小猫！`);
        return;
      } catch {
        // fallback toast
      }
    }
    showToast(
      isEn()
        ? `${FLAVOR_LABEL_EN[flv]} ×${stock} ready in treat bag!`
        : `猫条袋现有 ${FLAVOR_LABEL_ZH[flv]} ×${stock}，回桌宠即可喂猫！`,
    );
  });
}

function handleIncomingCatchSplash(p: AquariumCatchEventPayload): void {
  if (!p || !AQUARIUM_SPECIES_MAP[p.speciesId]) return;
  let entry = aquariumState.tankFish.find((f) => f.speciesId === p.speciesId);
  if (!entry) {
    entry = {
      uid: `aq-${p.speciesId}-${Date.now()}`,
      speciesId: p.speciesId,
      cm: p.cm,
      quality: p.quality,
      caughtAt: new Date().toTimeString().slice(0, 5),
      extraCount: p.isDuplicate ? 1 : 0,
    };
    if (aquariumState.tankFish.length < (aquariumState.maxSlots || AQUARIUM_MAX_SLOTS)) {
      aquariumState.tankFish.unshift(entry);
      persistAquariumState();
      renderStaticChrome();
    }
  }
  engine.splashInFish(entry, p.fromSide ?? aquariumState.dockSide);
  const spec = AQUARIUM_SPECIES_MAP[p.speciesId];
  const nm = isEn() ? spec.nameEn : spec.nameZh;
  if (p.isDuplicate) {
    showToast(
      isEn()
        ? `${nm} duplicate +1${p.justUpgraded ? ' (New Record!)' : ''}`
        : `${nm} 重复 +1${p.justUpgraded ? '（刷新纪录！）' : ''}`,
    );
  } else {
    showToast(isEn() ? `${nm} splashed into tank!` : `${nm} 噗通游进鱼缸啦！`);
  }
}

function refreshFromHost(catchJson?: string): void {
  if (IS_PREVIEW) return;
  currentLocaleTag = readLocaleFromBridge();
  currentLocale = currentLocaleTag.toLowerCase().startsWith('zh') ? 'zh' : 'en';

  const prevCounts = new Map<AquariumFishEntry['speciesId'], number>();
  for (const f of aquariumState.tankFish) {
    prevCounts.set(f.speciesId, 1 + Math.max(0, f.extraCount || 0));
  }

  const nextAq = readAquariumFromSource();
  const nextFish = readFishingFromSource();
  aquariumState = nextAq;
  fishingSnapshot = nextFish;
  saveAquariumState(aquariumState);
  saveFishingSnapshot(fishingSnapshot);
  renderStaticChrome();

  // If caller passed explicit catch payload JSON, trigger splash immediately
  if (typeof catchJson === 'string' && catchJson.trim()) {
    const parsedCatch = parseJsonSafe<AquariumCatchEventPayload>(catchJson);
    if (parsedCatch && AQUARIUM_SPECIES_MAP[parsedCatch.speciesId]) {
      handleIncomingCatchSplash(parsedCatch);
      return;
    }
  }

  // Diff previous tank population so any newly caught fish immediately splashes in!
  const newlyAdded: Array<{ entry: AquariumFishEntry; isDup: boolean }> = [];
  for (const f of aquariumState.tankFish) {
    const prevTotal = prevCounts.get(f.speciesId) ?? 0;
    const nextTotal = 1 + Math.max(0, f.extraCount || 0);
    if (prevTotal === 0) {
      newlyAdded.push({ entry: f, isDup: false });
    } else if (nextTotal > prevTotal) {
      newlyAdded.push({ entry: f, isDup: true });
    }
  }

  if (newlyAdded.length > 0) {
    for (const item of newlyAdded) {
      engine.splashInFish(item.entry, aquariumState.dockSide);
    }
    const first = newlyAdded[0];
    const spec = AQUARIUM_SPECIES_MAP[first.entry.speciesId];
    if (spec) {
      const nm = isEn() ? spec.nameEn : spec.nameZh;
      showToast(
        first.isDup
          ? isEn()
            ? `${nm} duplicate +1`
            : `${nm} 重复 +1`
          : isEn()
            ? `${nm} splashed into tank!`
            : `${nm} 噗通游进鱼缸啦！`,
      );
    }
  }
}

window.__kuroAquariumRefresh = (catchJson?: string) => {
  refreshFromHost(catchJson);
};

document.addEventListener('visibilitychange', () => {
  engine.setVisible(!document.hidden);
});

window.addEventListener('storage', (ev) => {
  if (!IS_PREVIEW && (ev.key === 'kurocat_aquarium_v1' || ev.key === 'kurocat_fishing_v1')) {
    refreshFromHost();
  }
});

async function bootstrap(): Promise<void> {
  if (IS_PREVIEW) {
    const sampleIds: AquariumFishEntry['speciesId'][] =
      RAW_DEMO_PARAM === 'coop'
        ? AQUARIUM_SPECIES.filter((sp) => sp.coopExclusive).map((sp) => sp.id)
        : RAW_DEMO_PARAM === '1'
          ? ['oarfish', 'angler', 'narwhal', 'manta', 'arowana', 'crab', 'turtle', 'puffer']
          : AQUARIUM_SPECIES.map((sp) => sp.id);
    aquariumState.tankFish = sampleIds.map((sid, i) => {
      const sp = AQUARIUM_SPECIES_MAP[sid];
      fishingSnapshot.dexCounts[sid] = Math.max(1, fishingSnapshot.dexCounts[sid] ?? 0);
      return {
        uid: `demo-${sid}`,
        speciesId: sid,
        cm: Math.round((sp.minCm + sp.maxCm) * 0.65),
        quality: (i % 3) as 0 | 1 | 2,
        caughtAt: '12:00',
        extraCount: i === 5 || i === 6 ? 1 : 0,
      };
    });
    fishingSnapshot.crownUnlocked = true;
    fishingSnapshot.dexCounts.crown = 1;
    fishingSnapshot.twinCrownUnlocked = true;
    fishingSnapshot.dexCounts.twin_bond_crown = 1;
    fishingSnapshot.treatBag = { chicken: 4, salmon: 3, lobster: 2 };
  } else if (!aquariumState.seededLegacy && aquariumState.tankFish.length === 0) {
    const seeded = seedAquariumFromFishingSnapshot(aquariumState, fishingSnapshot);
    if (seeded.tankFish.length > 0 || seeded.seededLegacy !== aquariumState.seededLegacy) {
      aquariumState = seeded;
      persistAquariumState();
    }
  }

  renderStaticChrome();
  await engine.start(false);
  requestStudioCoopSprites();
}

void bootstrap();
