import { invoke } from '@tauri-apps/api/core';
import type { KuroCatEngine } from './catEngine';
import type { KuroCatEngine3D } from './catEngine3d';
import type { SkillHudBroadcastMessage } from './overheadStack';
import type { TeaserWandPose3D } from './teaserWandPose';
import type { TeaserWandBTState, TeaserWandScreenState, TeaserWandVisualState } from './teaserWandTypes';
import { TeaserWandComicVfx } from './teaserWandVfx';

export interface SkillStageBridgeHost {
  isTauri: () => boolean;
  isPrivacyActive: () => boolean;
  getEngine3D: () => KuroCatEngine3D | null;
  getEngine2D: () => KuroCatEngine | null;
  onStopConflictingModes: () => void;
  onStageClaimChanged: (active: boolean) => void;
  onSetPeripheralsHidden: (hidden: boolean) => void;
  onPeerSkillPose?: (channels: Record<string, number | boolean> | null) => void;
  onPeerSkillMotion?: (payload: Record<string, unknown>) => void;
  onClearPeerSkillPose?: () => void;
  broadcastToSkills: (msg: SkillHudBroadcastMessage) => void;
}

const MOTION_PRESET_MAP: Record<string, { btState: TeaserWandBTState; aloof?: boolean; stalkMode?: 'crouch_wiggle' | 'creep_ambush'; isSkidding?: boolean }> = {
  watch: { btState: 'watch' },
  stalk: { btState: 'stalk', stalkMode: 'crouch_wiggle' },
  creep: { btState: 'stalk', stalkMode: 'creep_ambush' },
  pounce: { btState: 'pounce' },
  chase: { btState: 'chase' },
  skid: { btState: 'pounce', isSkidding: true },
  bonk: { btState: 'bonk' },
  catch: { btState: 'catch' },
  celebrate: { btState: 'catch' },
  idle: { btState: 'watch', aloof: true },
};

const POSE_WATCHDOG_MS = 520;
const KEY_PULSE_MIN_INTERVAL_MS = 50;

// Fixed privacy-safe VK -> lane index maps for `pet.rhythm` (zero raw keycodes/characters ever emitted!)
const RHYTHM_LAYOUT_VKS: Record<string, readonly number[]> = {
  dfjk: [0x44, 0x46, 0x4a, 0x4b], // D F J K (4K)
  arrows: [0x25, 0x28, 0x26, 0x27], // Left Down Up Right (4K)
  sdfjkl: [0x53, 0x44, 0x46, 0x4a, 0x4b, 0x4c], // S D F J K L (6K)
};

/**
 * Main-window coordinator for Skills API v3 (`pet.stage`, `pet.pose`, `pet.overlay`, `pet.events`).
 *
 * Safety guarantees:
 * - Exclusive `skill-stage` arbiter claim; automatically saves & restores window position.
 * - Forced release on `Esc`, password privacy trigger, conflicting mode switch, or Skill Host close.
 * - 500ms watchdog smoothly clears pose overrides if a skill stops sending frames.
 * - Zero raw keycodes/characters forwarded in `pet.events` (strictly `{ hand, zone }`).
 */
export class SkillStageBridge {
  private readonly host: SkillStageBridgeHost;
  private readonly vfx = new TeaserWandComicVfx();

  private activeStageSkillId: string | null = null;
  private activePoseSkillId: string | null = null;
  private stageAcquireSeq = 0;
  private restoreOnRelease = true;
  private peripheralsHiddenBySkill = false;
  private savedWindowPos: { x: number; y: number } | null = null;

  private currentFacing: -1 | 1 = 1;
  private currentGazeX = 0;
  private currentGazeYUp = 0;
  private currentMotionState: TeaserWandVisualState | null = null;
  private lastPoseUpdateAt = 0;
  private watchdogTimer: number | null = null;

  private vfxRafId: number | null = null;
  private vfxLastTs = 0;

  private lastKeyPulseAt = 0;
  private rhythmSkillId: string | null = null;
  private rhythmLaneVks: readonly number[] = [];
  private rhythmDownLanes = new Set<number>();

  constructor(host: SkillStageBridgeHost) {
    this.host = host;
  }

  public isStageActive(): boolean {
    return this.activeStageSkillId !== null;
  }

  public hasAnyActiveSkillRuntime(): boolean {
    return (
      this.activeStageSkillId !== null ||
      this.activePoseSkillId !== null ||
      this.rhythmSkillId !== null
    );
  }

  public getActiveStageSkillId(): string | null {
    return this.activeStageSkillId;
  }

  public handleBroadcast(msg: SkillHudBroadcastMessage): boolean {
    switch (msg.type) {
      case 'stage-acquire':
        void this.acquireStage(msg.skillId, msg.payload || {});
        return true;
      case 'stage-release':
        this.releaseStage(msg.skillId, typeof msg.payload?.reason === 'string' ? msg.payload.reason : 'release', false);
        return true;
      case 'pose-lookat':
        this.handleLookAt(msg.skillId, msg.payload || {});
        return true;
      case 'pose-facing':
        this.handleFacing(msg.skillId, msg.payload || {});
        return true;
      case 'pose-set':
        this.handleSetPose(msg.skillId, msg.payload || {});
        return true;
      case 'pose-motion':
        this.handlePlayMotion(msg.skillId, msg.payload || {});
        return true;
      case 'pose-clear':
        this.clearPose(msg.skillId);
        return true;
      case 'peer-pose-set':
        if (!this.host.isPrivacyActive()) {
          const ch =
            msg.payload?.channels && typeof msg.payload.channels === 'object'
              ? (msg.payload.channels as Record<string, number | boolean>)
              : null;
          this.host.onPeerSkillPose?.(ch);
        }
        return true;
      case 'peer-pose-motion':
        if (!this.host.isPrivacyActive()) {
          this.host.onPeerSkillMotion?.(msg.payload || {});
        }
        return true;
      case 'peer-pose-clear':
        this.host.onClearPeerSkillPose?.();
        return true;
      case 'rhythm-start':
        this.startRhythm(msg.skillId, msg.payload || {});
        return true;
      case 'rhythm-stop':
        this.stopRhythm(msg.skillId);
        return true;
      case 'overlay-vfx':
        this.handleSpawnVfx(msg.payload || {});
        return true;
      default:
        return false;
    }
  }

  public handleHostWindowClosed(label?: string): void {
    if (label && label !== 'skill-host') return;
    this.forceRelease('window_closed');
  }

  public forceRelease(reason: string): void {
    const prevStageSkill = this.activeStageSkillId;
    const prevPoseSkill = this.activePoseSkillId;
    const prevRhythmSkill = this.rhythmSkillId;
    const shouldForce =
      reason === 'privacy' ||
      reason === 'escape' ||
      reason === 'hidden' ||
      reason === 'window_closed' ||
      Boolean(prevStageSkill || prevPoseSkill || prevRhythmSkill);

    this.stopRhythm();
    this.host.onClearPeerSkillPose?.();

    if (!shouldForce) return;

    if (this.vfxRafId !== null) {
      cancelAnimationFrame(this.vfxRafId);
      this.vfxRafId = null;
    }
    this.vfx.unmount();

    const notifyId = prevStageSkill || prevPoseSkill || prevRhythmSkill || '';
    if (prevStageSkill) {
      this.releaseStage(notifyId, reason, true);
    } else {
      this.stageAcquireSeq++;
      this.clearPose(notifyId);
    }
    if (this.host.isTauri()) {
      void invoke('skill_overlay_clear_prop').catch(() => {});
      void invoke('skill_stage_set_click_through', { ignore: false }).catch(() => {});
    }
    this.host.broadcastToSkills({
      type: 'stage-force-released',
      skillId: notifyId,
      payload: { reason },
    });
  }

  private startRhythm(skillId: string, payload: Record<string, unknown>): void {
    if (!skillId || this.host.isPrivacyActive()) return;
    const lanes = payload.lanes === 6 ? 6 : 4;
    const rawLayout = typeof payload.layout === 'string' ? payload.layout.trim().toLowerCase() : '';
    const layoutKey =
      lanes === 6
        ? 'sdfjkl'
        : rawLayout === 'arrows'
          ? 'arrows'
          : 'dfjk';
    this.rhythmSkillId = skillId;
    this.rhythmLaneVks = RHYTHM_LAYOUT_VKS[layoutKey] || RHYTHM_LAYOUT_VKS.dfjk;
    this.rhythmDownLanes.clear();
  }

  private stopRhythm(skillId?: string): void {
    if (skillId && this.rhythmSkillId && this.rhythmSkillId !== skillId) return;
    this.rhythmSkillId = null;
    this.rhythmLaneVks = [];
    this.rhythmDownLanes.clear();
  }

  public emitRhythmKey(vk: number, down: boolean): void {
    if (!this.rhythmSkillId || this.rhythmLaneVks.length === 0) return;
    if (this.host.isPrivacyActive()) return;
    const lane = this.rhythmLaneVks.indexOf(vk);
    if (lane < 0) return;
    if (down) {
      if (this.rhythmDownLanes.has(lane)) return;
      this.rhythmDownLanes.add(lane);
    } else {
      if (!this.rhythmDownLanes.delete(lane)) return;
    }
    this.host.broadcastToSkills({
      type: 'rhythm-lane',
      skillId: this.rhythmSkillId,
      payload: { lane, down, ts: Date.now() },
    });
  }

  public emitKeyPulse(vk: number): void {
    if (this.host.isPrivacyActive()) return;
    const now = performance.now();
    if (now - this.lastKeyPulseAt < KEY_PULSE_MIN_INTERVAL_MS) return;
    this.lastKeyPulseAt = now;
    const zone = ((vk >>> 0) % 4) as 0 | 1 | 2 | 3;
    const hand: 'L' | 'R' = zone < 2 ? 'L' : 'R';
    this.host.broadcastToSkills({
      type: 'pet-event',
      skillId: '',
      payload: {
        event: 'keyPulse',
        data: { hand, zone, ts: Date.now() },
      },
    });
  }

  public emitPetInteraction(zone: string, extra?: string): void {
    if (this.host.isPrivacyActive()) return;
    this.host.broadcastToSkills({
      type: 'pet-event',
      skillId: '',
      payload: {
        event: 'interact',
        data: { zone, ...(extra ? { extra } : {}), ts: Date.now() },
      },
    });
  }

  public emitPrivacyChanged(active: boolean): void {
    if (active) {
      this.forceRelease('privacy');
    }
    this.host.broadcastToSkills({
      type: 'pet-event',
      skillId: '',
      payload: {
        event: 'privacyChanged',
        data: { active, ts: Date.now() },
      },
    });
  }

  private async acquireStage(skillId: string, opts: Record<string, unknown>): Promise<void> {
    if (this.host.isPrivacyActive()) {
      this.host.broadcastToSkills({
        type: 'stage-force-released',
        skillId,
        payload: { reason: 'privacy' },
      });
      return;
    }
    if (this.activeStageSkillId && this.activeStageSkillId !== skillId) {
      this.forceRelease('replaced_by_other_skill');
    }
    this.host.onStopConflictingModes();

    const seq = ++this.stageAcquireSeq;
    this.activeStageSkillId = skillId;
    this.restoreOnRelease = opts.restoreOnRelease !== false;
    this.peripheralsHiddenBySkill = Boolean(opts.hidePeripherals);

    if (this.host.isTauri() && !this.savedWindowPos) {
      try {
        const st = await invoke<TeaserWandScreenState>('skill_stage_get_screen_state');
        if (seq !== this.stageAcquireSeq || this.activeStageSkillId !== skillId || this.host.isPrivacyActive()) {
          return;
        }
        if (st && typeof st.winX === 'number' && typeof st.winY === 'number') {
          this.savedWindowPos = { x: st.winX, y: st.winY };
        }
      } catch {
        // ignore
      }
    }

    if (seq !== this.stageAcquireSeq || this.activeStageSkillId !== skillId || this.host.isPrivacyActive()) {
      return;
    }

    if (this.peripheralsHiddenBySkill) {
      this.host.onSetPeripheralsHidden(true);
    }
    this.host.onStageClaimChanged(true);
  }

  private releaseStage(skillId: string, _reason: string, force: boolean): void {
    if (!force && this.activeStageSkillId && skillId && this.activeStageSkillId !== skillId) {
      return;
    }
    this.stageAcquireSeq++;
    const wasActive = this.activeStageSkillId !== null;
    this.activeStageSkillId = null;

    if (this.peripheralsHiddenBySkill) {
      this.peripheralsHiddenBySkill = false;
      this.host.onSetPeripheralsHidden(false);
    }

    if (this.restoreOnRelease && this.savedWindowPos && this.host.isTauri()) {
      const pos = this.savedWindowPos;
      this.savedWindowPos = null;
      void invoke('skill_stage_move_window', { x: pos.x, y: pos.y }).catch(() => {});
    } else {
      this.savedWindowPos = null;
    }

    this.clearPose(skillId);
    if (wasActive) {
      this.host.onStageClaimChanged(false);
    }
  }

  private handleLookAt(skillId: string, payload: Record<string, unknown>): void {
    if (this.host.isPrivacyActive()) return;
    this.activePoseSkillId = skillId;
    this.currentGazeX = typeof payload.nx === 'number' ? Math.max(-1, Math.min(1, payload.nx)) : 0;
    this.currentGazeYUp = typeof payload.ny === 'number' ? Math.max(-1, Math.min(1, payload.ny)) : 0;
    this.applyVisualState();
    this.bumpWatchdog();
  }

  private handleFacing(skillId: string, payload: Record<string, unknown>): void {
    if (this.host.isPrivacyActive()) return;
    this.activePoseSkillId = skillId;
    this.currentFacing = typeof payload.dir === 'number' && payload.dir < 0 ? -1 : 1;
    this.applyVisualState();
    this.bumpWatchdog();
  }

  private handlePlayMotion(skillId: string, payload: Record<string, unknown>): void {
    if (this.host.isPrivacyActive()) return;
    this.activePoseSkillId = skillId;
    const preset = typeof payload.preset === 'string' ? payload.preset : 'watch';
    const mapped = MOTION_PRESET_MAP[preset] || MOTION_PRESET_MAP.watch;
    this.currentFacing = typeof payload.facing === 'number' && payload.facing < 0 ? -1 : 1;
    if (typeof payload.gazeX === 'number') this.currentGazeX = Math.max(-1, Math.min(1, payload.gazeX));
    if (typeof payload.gazeYUp === 'number') this.currentGazeYUp = Math.max(-1, Math.min(1, payload.gazeYUp));
    const progress = typeof payload.progress === 'number' ? Math.max(0, Math.min(1, payload.progress)) : 0.5;
    const velX = typeof payload.velX === 'number' ? Math.max(-1, Math.min(1, payload.velX)) : 0;
    const velY = typeof payload.velY === 'number' ? Math.max(-1, Math.min(1, payload.velY)) : 0;

    this.currentMotionState = {
      active: true,
      btState: mapped.btState,
      moodTier: preset === 'bonk' ? 'grumpy' : preset === 'pounce' || preset === 'chase' ? 'heated' : 'calm',
      aloof: Boolean(mapped.aloof),
      stalkMode: mapped.stalkMode || 'crouch_wiggle',
      stalkProgress: progress,
      creepStep: Math.floor(progress * 3),
      maxCreepSteps: 3,
      trajectory: 'parabola',
      pounceProgress: progress,
      facing: this.currentFacing,
      velX,
      velY,
      isDrifting: Math.abs(velX) > 0.72,
      isSkidding: Boolean(mapped.isSkidding),
      gazeX: this.currentGazeX,
      gazeYUp: this.currentGazeYUp,
    };

    const e3d = this.host.getEngine3D();
    e3d?.setSkillPoseOverride(null);
    e3d?.setTeaserWandVisuals(this.currentMotionState);
    const e2d = this.host.getEngine2D();
    e2d?.setSkillPoseOverride(null);
    e2d?.setTeaserWandVisuals(this.currentMotionState);
    this.bumpWatchdog();
  }

  private handleSetPose(skillId: string, payload: Record<string, unknown>): void {
    if (this.host.isPrivacyActive()) return;
    this.activePoseSkillId = skillId;
    const channels = (payload.channels && typeof payload.channels === 'object'
      ? payload.channels
      : {}) as Partial<TeaserWandPose3D>;
    if (!this.currentMotionState) {
      this.applyVisualState();
    }
    this.host.getEngine3D()?.setSkillPoseOverride({ weight: 1, ...channels });
    this.host.getEngine2D()?.setSkillPoseOverride({ weight: 1, ...(channels as Record<string, number | boolean>) });
    this.bumpWatchdog();
  }

  private applyVisualState(): void {
    const base: TeaserWandVisualState = this.currentMotionState
      ? {
          ...this.currentMotionState,
          facing: this.currentFacing,
          gazeX: this.currentGazeX,
          gazeYUp: this.currentGazeYUp,
        }
      : {
          active: true,
          btState: 'watch',
          moodTier: 'calm',
          aloof: false,
          stalkMode: 'crouch_wiggle',
          stalkProgress: 0,
          creepStep: 0,
          maxCreepSteps: 3,
          trajectory: 'parabola',
          pounceProgress: 0,
          facing: this.currentFacing,
          velX: 0,
          velY: 0,
          isDrifting: false,
          isSkidding: false,
          gazeX: this.currentGazeX,
          gazeYUp: this.currentGazeYUp,
        };
    this.currentMotionState = base;
    this.host.getEngine3D()?.setTeaserWandVisuals(base);
    this.host.getEngine2D()?.setTeaserWandVisuals(base);
  }

  private clearPose(skillId?: string): void {
    if (skillId && this.activePoseSkillId && this.activePoseSkillId !== skillId) return;
    const hadMotion = this.activePoseSkillId !== null || this.currentMotionState !== null;
    this.activePoseSkillId = null;
    this.currentMotionState = null;
    if (this.watchdogTimer !== null) {
      window.clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    const e3d = this.host.getEngine3D();
    e3d?.setSkillPoseOverride(null);
    const e2d = this.host.getEngine2D();
    e2d?.setSkillPoseOverride(null);
    if (!hadMotion) return;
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
    e3d?.setTeaserWandVisuals(inactive);
    e2d?.setTeaserWandVisuals(inactive);
  }

  private bumpWatchdog(): void {
    this.lastPoseUpdateAt = performance.now();
    if (this.watchdogTimer !== null) {
      window.clearTimeout(this.watchdogTimer);
    }
    this.watchdogTimer = window.setTimeout(() => {
      this.watchdogTimer = null;
      if (performance.now() - this.lastPoseUpdateAt >= POSE_WATCHDOG_MS - 20) {
        this.clearPose();
      }
    }, POSE_WATCHDOG_MS);
  }

  private handleSpawnVfx(payload: Record<string, unknown>): void {
    if (this.host.isPrivacyActive()) return;
    const kind = typeof payload.kind === 'string' ? payload.kind : 'spark';
    const x = typeof payload.x === 'number' ? payload.x : 0.5;
    const y = typeof payload.y === 'number' ? payload.y : 0.45;
    const color = typeof payload.color === 'string' ? payload.color : '#ff4d6d';
    this.vfx.spawnCustomBurst(kind, x, y, color);
    if (this.vfxRafId === null) {
      this.vfxLastTs = performance.now();
      const tick = (ts: number) => {
        const dt = Math.min(0.05, Math.max(0.001, (ts - this.vfxLastTs) / 1000));
        this.vfxLastTs = ts;
        const alive = this.vfx.stepStandalone(dt);
        if (alive) {
          this.vfxRafId = requestAnimationFrame(tick);
        } else {
          this.vfxRafId = null;
          this.vfx.unmount();
        }
      };
      this.vfxRafId = requestAnimationFrame(tick);
    }
  }
}
