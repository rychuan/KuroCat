import { BUILTIN_WEB_CATS } from './builtinCats';
import type { KuroCatEngine } from './catEngine';
import type { KuroCatEngine3D } from './catEngine3d';
import { disposeCatDeskOccluderCache, setCatDeskRenderMode } from './core/catRigPort';
import type { TeaserWandPose3D } from './teaserWandPose';
import type { TeaserWandBTState, TeaserWandVisualState } from './teaserWandTypes';
import { GuestCompanionStage } from './visit/guestCompanionStage';
import { VisitAppearance3DController, clearVisitPlazaSkinCache } from './visit/visitAccessories3d';
import {
  VISIT_GUEST_PROP_META,
  normalizeVisitGuestProp,
  type VisitCatAppearance,
  type VisitGuestProp,
} from './visit/visitTypes';

export interface AndroidVisitRoomPayload {
  roomId?: string;
  role?: 'host' | 'guest';
  peer?: {
    uid?: string;
    nick?: string;
    breed?: string;
  };
  peerAppearance?: VisitCatAppearance | null;
  peerGuestProp?: string;
  anonymous?: boolean;
  freeChatUnlocked?: boolean;
}

export interface AndroidVisitHostCallbacks {
  onHostPetted(kind: 'head' | 'chin'): void;
  onHostBooped(): void;
  onHostTailPoked(escalated: boolean): void;
  onHostTreated(flavor: 'chicken' | 'salmon' | 'lobster'): void;
}

const FALLBACK_TYPING_VKS = [0x41, 0x53, 0x44, 0x46, 0x4a, 0x4b, 0x4c, 0x20];

/**
 * Lazy-loaded Side-by-Side Guest Cat Renderer for KuroCat Android Online Visit Multiplayer.
 * - Uses full `KuroCatEngine3D` + `GuestCompanionStage` + `VisitAppearance3DController` (100% desktop parity).
 * - Automatically falls back to lightweight 2D `KuroCatEngine` if WebGL is unavailable.
 * - Releases all WebGL contexts & companion resources immediately on `dispose()`.
 */
export class AndroidVisitGuestController {
  private engine3d: KuroCatEngine3D | null = null;
  private engine2d: KuroCatEngine | null = null;
  private companion: GuestCompanionStage | null = null;
  private appearanceCtrl: VisitAppearance3DController | null = null;

  private disposed = false;
  private sleeping = false;
  private rafId: number | null = null;
  private lastRafTs = 0;
  private isOpen3D = false;
  private currentProp: VisitGuestProp = 'cushion';
  private peerNick = '好友猫';
  private peerBreed = 'orange-tabby';
  private guestBubbleTimer: number | null = null;
  private hostBubbleTimer: number | null = null;
  private skillPoseWatchdog: number | null = null;
  private keyStep = 0;

  constructor(
    private readonly layerEl: HTMLElement,
    private readonly canvasEl: HTMLCanvasElement,
    private readonly guestBubbleEl: HTMLElement | null,
    private readonly hostBubbleEl: HTMLElement | null,
    private readonly callbacks: AndroidVisitHostCallbacks,
  ) {}

  public async init(room: AndroidVisitRoomPayload): Promise<void> {
    if (this.disposed) return;
    this.layerEl.classList.remove('hidden');

    let ready3d = false;
    try {
      const { KuroCatEngine3D: Engine3DCtor } = await import('./catEngine3d');
      if (this.disposed) return;
      const eng = new Engine3DCtor(this.canvasEl, {
        embedded: true,
        skipDesk: false,
        maxDprCap: 1.5,
      });
      eng.showKeyBubbles = false;
      eng.setKnittingSuppressed(true);
      setCatDeskRenderMode(eng, 'hidden');
      this.engine3d = eng;
      this.companion = new GuestCompanionStage(eng);
      this.companion.setPropMode(this.currentProp);
      this.companion.setActivity('idle');
      this.companion.setActive(true);
      this.appearanceCtrl = new VisitAppearance3DController(eng);
      if (!this.sleeping) {
        eng.start();
        this.startCompanionLoop();
      }
      ready3d = true;
    } catch (err) {
      console.warn('[KuroCat-Android-Visit] Guest 3D init failed, falling back to 2D:', err);
    }

    if (!ready3d && !this.disposed) {
      try {
        const { KuroCatEngine: Engine2DCtor } = await import('./catEngine');
        if (this.disposed) return;
        const eng2d = new Engine2DCtor(this.canvasEl, {
          embedded: true,
          allowDeepSleepFreeze: true,
        });
        eng2d.showKeyBubbles = false;
        eng2d.setMouseVisible(false);
        this.engine2d = eng2d;
        if (!this.sleeping) {
          eng2d.start();
        }
      } catch (err) {
        console.error('[KuroCat-Android-Visit] Guest 2D fallback failed:', err);
      }
    }

    if (!this.disposed) {
      this.syncRoom(room);
    }
  }

  private startCompanionLoop(): void {
    if (this.disposed || this.sleeping || !this.companion || this.rafId !== null) return;
    this.lastRafTs = performance.now();
    const tick = (now: number) => {
      if (this.disposed || this.sleeping || !this.companion) {
        this.rafId = null;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastRafTs) / 1000));
      this.lastRafTs = now;
      this.companion.update(dt, false);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopCompanionLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public syncRoom(room: AndroidVisitRoomPayload): void {
    if (this.disposed) return;
    this.peerNick = (room.peer?.nick || '好友猫').trim().slice(0, 16) || '好友猫';
    this.peerBreed = (room.peer?.breed || 'orange-tabby').trim() || 'orange-tabby';
    this.currentProp = normalizeVisitGuestProp(room.peerGuestProp || 'cushion');
    this.companion?.setPropMode(this.currentProp);

    this.applyPeerAppearance(room.peerAppearance ?? null);
    this.resize();
    this.showGuestBubble(`🐾 ${this.peerNick} 来串门啦~`, 3200);
  }

  private applyPeerAppearance(app: VisitCatAppearance | null): void {
    const fallbackSkin =
      BUILTIN_WEB_CATS.find((c) => c.id === this.peerBreed) ?? BUILTIN_WEB_CATS[2] ?? BUILTIN_WEB_CATS[0];

    if (this.appearanceCtrl && this.engine3d) {
      this.appearanceCtrl.apply(app, {
        fallbackSkin,
        fallbackNick: this.peerNick,
        onOpen3DChanged: (open3d) => {
          this.isOpen3D = open3d;
          this.companion?.setActive(!open3d);
        },
      });
      setCatDeskRenderMode(this.engine3d, 'hidden');
    } else if (this.engine2d) {
      const skin = app?.skin || fallbackSkin;
      this.engine2d.setCatAppearance(skin.id || this.peerBreed, skin);
      if (app?.santaHat !== undefined) this.engine2d.setSantaHatVisible(Boolean(app.santaHat));
      if (app?.christmasScarf !== undefined) {
        this.engine2d.setChristmasScarfVisible(Boolean(app.christmasScarf));
      }
      if (app?.crown) {
        this.engine2d.setCrownVisible(Boolean(app.crown.visible), app.crown.variant || 'gold');
      }
    }
  }

  public handleRelay(msg: Record<string, unknown>): void {
    if (this.disposed) return;
    const t = String(msg.t || '');

    if (t === 'v_skin') {
      const app = msg.appearance as VisitCatAppearance | undefined;
      if (app && typeof app === 'object') {
        this.applyPeerAppearance(app);
      }
      return;
    }

    if (t === 'v_prop') {
      const nextProp = normalizeVisitGuestProp(msg.prop);
      this.currentProp = nextProp;
      this.companion?.setPropMode(nextProp);
      if (!this.isOpen3D) {
        this.companion?.setActive(true);
        this.companion?.pulseCompanionActivity(2.4);
      }
      const meta = VISIT_GUEST_PROP_META[nextProp];
      if (meta) {
        this.showGuestBubble(meta.peerSwitchBubble(this.peerNick), 3000);
      }
      return;
    }

    if (t === 'v_key') {
      this.companion?.pulseCompanionActivity(1.4);
      if (this.engine2d) {
        const vk = FALLBACK_TYPING_VKS[this.keyStep++ % FALLBACK_TYPING_VKS.length];
        this.engine2d.onKeyDown(vk, false);
        window.setTimeout(() => this.engine2d?.onKeyUp(vk), 85);
      }
      return;
    }

    if (t === 'v_bubble' || t === 'p_bubble') {
      const txt = String(msg.text || '').trim().slice(0, 32);
      if (txt) this.showGuestBubble(`💬 ${txt}`, 4800);
      return;
    }

    if (t === 'v_bubble_moderated') {
      const txt = String(msg.text || '喵喵喵~').trim().slice(0, 32);
      if (txt) this.showHostBubble(`💬 ${txt}`, 3200);
      return;
    }

    if (t === 'v_host_bubble') {
      const txt = String(msg.text || '').trim().slice(0, 32);
      if (txt) this.showHostBubble(`💬 ${txt}`, 3200);
      return;
    }

    if (t === 'v_pet' || t === 'v_pet_move') {
      const kind = msg.kind === 'chin' || msg.zone === 'chin' ? 'chin' : 'head';
      this.callbacks.onHostPetted(kind);
      if (t === 'v_pet') {
        this.showHostBubble(`💛 ${this.peerNick} 摸了摸你~`, 2400);
      }
      return;
    }

    if (t === 'v_boop') {
      this.callbacks.onHostBooped();
      this.showHostBubble(`👃 ${this.peerNick} 戳了戳鼻尖！`, 2400);
      return;
    }

    if (t === 'v_tail') {
      this.callbacks.onHostTailPoked(Boolean(msg.escalated));
      this.showHostBubble(`😾 ${this.peerNick} 戳了尾巴！`, 2400);
      return;
    }

    if (t === 'v_treat') {
      const flavor =
        msg.flavor === 'chicken' || msg.flavor === 'lobster' ? msg.flavor : 'salmon';
      this.callbacks.onHostTreated(flavor);
      const label = flavor === 'chicken' ? '🍗鸡肉' : flavor === 'lobster' ? '🦞龙虾' : '🍣三文鱼';
      this.showHostBubble(`🐟 ${this.peerNick} 投喂了${label}猫条！`, 2800);
      return;
    }
  }

  public handleGuestTap(localNx: number, localNy: number): 'head' | 'boop' | 'tail' {
    const rect = this.canvasEl.getBoundingClientRect();
    const clientX = rect.left + Math.max(0, Math.min(1, localNx)) * (rect.width || 1);
    const clientY = rect.top + Math.max(0, Math.min(1, localNy)) * (rect.height || 1);

    let zone: string | null = null;
    if (this.engine3d) {
      zone = this.engine3d.onCatTapAtClientPoint(clientX, clientY);
    } else if (this.engine2d) {
      zone = this.engine2d.onCatTapAtClientPoint(clientX, clientY);
    }

    if (zone === 'nose') {
      this.engine3d?.triggerBoopDemo();
      this.showGuestBubble('👃 阿嚏~', 1800);
      return 'boop';
    }
    if (zone === 'tail') {
      this.engine3d?.triggerTailPokeDemo();
      this.showGuestBubble('😾 喵呜别戳尾巴！', 1800);
      return 'tail';
    }

    this.companion?.pulseCompanionActivity(1.8);
    if (this.engine3d) {
      this.engine3d.onWindowCursor(0.5, 0.36, true);
      window.setTimeout(() => this.engine3d?.onWindowCursor(-1, -1, false), 650);
    } else if (this.engine2d) {
      this.engine2d.onWindowCursor(0.5, 0.36, true, 'touch');
      window.setTimeout(() => this.engine2d?.onWindowCursor(-1, -1, false, 'touch'), 650);
    }
    this.showGuestBubble('💛 呼噜呼噜~', 1800);
    return 'head';
  }

  public showGuestBubble(text: string, ms = 3600): void {
    if (!this.guestBubbleEl) return;
    this.guestBubbleEl.textContent = text;
    this.guestBubbleEl.classList.remove('hidden');
    if (this.guestBubbleTimer !== null) window.clearTimeout(this.guestBubbleTimer);
    this.guestBubbleTimer = window.setTimeout(() => {
      this.guestBubbleEl?.classList.add('hidden');
      this.guestBubbleTimer = null;
    }, ms);
  }

  public showHostBubble(text: string, ms = 3000): void {
    if (!this.hostBubbleEl) return;
    this.hostBubbleEl.textContent = text;
    this.hostBubbleEl.classList.remove('hidden');
    if (this.hostBubbleTimer !== null) window.clearTimeout(this.hostBubbleTimer);
    this.hostBubbleTimer = window.setTimeout(() => {
      this.hostBubbleEl?.classList.add('hidden');
      this.hostBubbleTimer = null;
    }, ms);
  }

  public setDisplaySleeping(sleeping: boolean): void {
    const next = Boolean(sleeping);
    if (this.sleeping === next) return;
    this.sleeping = next;
    this.engine3d?.setDisplaySleeping(next);
    this.engine2d?.setDisplaySleeping(next);
    if (next) {
      this.stopCompanionLoop();
      this.engine3d?.stop();
      this.engine2d?.stop();
    } else if (!this.disposed) {
      this.engine3d?.start();
      this.engine2d?.start();
      this.startCompanionLoop();
    }
  }

  private clearSkillPoseWatchdog(): void {
    if (this.skillPoseWatchdog !== null) {
      window.clearTimeout(this.skillPoseWatchdog);
      this.skillPoseWatchdog = null;
    }
  }

  private bumpSkillPoseWatchdog(): void {
    this.clearSkillPoseWatchdog();
    this.skillPoseWatchdog = window.setTimeout(() => {
      this.skillPoseWatchdog = null;
      this.clearSkillPoseOverride();
    }, 600);
  }

  public setSkillPoseOverride(channels: Record<string, number | boolean> | null): void {
    if (this.disposed) return;
    if (!channels) {
      this.clearSkillPoseOverride();
      return;
    }
    const merged = { weight: 1, ...channels };
    if (this.engine3d) {
      this.engine3d.setSkillPoseOverride(merged as Partial<TeaserWandPose3D>);
    } else if (this.engine2d) {
      this.engine2d.setSkillPoseOverride(merged);
    }
    this.bumpSkillPoseWatchdog();
  }

  public playSkillMotion(payload: Record<string, unknown>): void {
    if (this.disposed) return;
    const preset = typeof payload.preset === 'string' ? payload.preset : 'watch';
    const facing: -1 | 1 = typeof payload.facing === 'number' && payload.facing < 0 ? -1 : 1;
    const gazeX =
      typeof payload.gazeX === 'number' ? Math.max(-1, Math.min(1, payload.gazeX)) : 0;
    const gazeYUp =
      typeof payload.gazeYUp === 'number' ? Math.max(-1, Math.min(1, payload.gazeYUp)) : 0;
    const progress =
      typeof payload.progress === 'number' ? Math.max(0, Math.min(1, payload.progress)) : 0.5;
    const velX = typeof payload.velX === 'number' ? Math.max(-1, Math.min(1, payload.velX)) : 0;
    const velY = typeof payload.velY === 'number' ? Math.max(-1, Math.min(1, payload.velY)) : 0;

    const btState: TeaserWandBTState =
      preset === 'bonk'
        ? 'bonk'
        : preset === 'catch' || preset === 'celebrate'
          ? 'catch'
          : preset === 'pounce' || preset === 'skid'
            ? 'pounce'
            : preset === 'chase'
              ? 'chase'
              : preset === 'stalk' || preset === 'creep'
                ? 'stalk'
                : 'watch';

    const visuals: TeaserWandVisualState = {
      active: true,
      btState,
      moodTier:
        preset === 'bonk' ? 'grumpy' : preset === 'pounce' || preset === 'chase' ? 'heated' : 'calm',
      aloof: preset === 'idle',
      stalkMode: preset === 'creep' ? 'creep_ambush' : 'crouch_wiggle',
      stalkProgress: progress,
      creepStep: Math.floor(progress * 3),
      maxCreepSteps: 3,
      trajectory: 'parabola',
      pounceProgress: progress,
      facing,
      velX,
      velY,
      isDrifting: Math.abs(velX) > 0.72,
      isSkidding: preset === 'skid',
      gazeX,
      gazeYUp,
    };

    if (this.engine3d) {
      this.engine3d.setSkillPoseOverride(null);
      this.engine3d.setTeaserWandVisuals(visuals);
    } else if (this.engine2d) {
      this.engine2d.setSkillPoseOverride(null);
      this.engine2d.setTeaserWandVisuals(visuals);
    }
    this.bumpSkillPoseWatchdog();
  }

  public clearSkillPoseOverride(): void {
    this.clearSkillPoseWatchdog();
    const inactive: TeaserWandVisualState = {
      active: false,
      btState: 'watch',
      moodTier: 'calm',
      aloof: false,
      stalkMode: 'crouch_wiggle',
      stalkProgress: 0,
      creepStep: 0,
      maxCreepSteps: 0,
      trajectory: 'parabola',
      pounceProgress: 0,
      facing: 1,
      velX: 0,
      velY: 0,
      isDrifting: false,
      isSkidding: false,
      gazeX: 0,
      gazeYUp: 0,
    };
    if (this.engine3d) {
      this.engine3d.setSkillPoseOverride(null);
      this.engine3d.setTeaserWandVisuals(inactive);
    }
    if (this.engine2d) {
      this.engine2d.setSkillPoseOverride(null);
      this.engine2d.setTeaserWandVisuals(inactive);
    }
  }

  public capturePeerHeadDataUrl(
    pose: 'head' | 'current' | 'tired' | 'exhausted' | 'sleep' | 'happy' = 'head',
  ): string {
    if (this.disposed) return '';
    try {
      if (pose === 'head') {
        if (this.engine3d) {
          const direct = this.engine3d.captureHeadPortraitDataUrl();
          if (direct) return direct;
          return this.engine3d.capturePoseDataUrl('current', 480, 480) || '';
        }
        if (this.engine2d) {
          return (
            this.engine2d.captureCharacterFrameNoDeskDataUrl?.() ||
            this.engine2d.capturePoseDataUrl('current') ||
            ''
          );
        }
        return '';
      }
      const mappedPose: 'exhausted' | 'sleep' | 'happy' | 'current' =
        pose === 'tired' || pose === 'exhausted'
          ? 'exhausted'
          : pose === 'sleep' || pose === 'happy'
            ? pose
            : 'current';
      if (this.engine3d) {
        return this.engine3d.capturePoseDataUrl(mappedPose, 640, 480) || '';
      }
      if (this.engine2d) {
        return this.engine2d.capturePoseDataUrl(mappedPose) || '';
      }
    } catch {
      // ignore capture errors
    }
    return '';
  }

  public resize(): void {
    this.engine3d?.resize();
    this.engine2d?.resize();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearSkillPoseWatchdog();
    this.stopCompanionLoop();
    if (this.guestBubbleTimer !== null) {
      window.clearTimeout(this.guestBubbleTimer);
      this.guestBubbleTimer = null;
    }
    if (this.hostBubbleTimer !== null) {
      window.clearTimeout(this.hostBubbleTimer);
      this.hostBubbleTimer = null;
    }
    this.guestBubbleEl?.classList.add('hidden');
    this.hostBubbleEl?.classList.add('hidden');
    this.layerEl.classList.add('hidden');

    if (this.appearanceCtrl) {
      this.appearanceCtrl.dispose();
      this.appearanceCtrl = null;
    }
    if (this.companion) {
      this.companion.dispose();
      this.companion = null;
    }
    if (this.engine3d) {
      disposeCatDeskOccluderCache(this.engine3d);
      this.engine3d.dispose();
      this.engine3d = null;
    }
    if (this.engine2d) {
      this.engine2d.stop();
      this.engine2d.releaseCachedResources();
      this.engine2d = null;
    }
    clearVisitPlazaSkinCache();
    this.canvasEl.width = 1;
    this.canvasEl.height = 1;
  }
}
