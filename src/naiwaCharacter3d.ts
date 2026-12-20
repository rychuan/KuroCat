import * as THREE from 'three';
import type { CatSkinConfig } from './catSkins';
import type {
  Character3DAccessoryFit,
  Character3DAdapter,
  Character3DCafeState,
  Character3DFishingState,
  Character3DFrameState,
  CharacterArmCaptureSpec,
} from './customCharacterTypes';
import { NaiwaDeskGlbDevOverlay, type NaiwaDeskDevHost } from './naiwaDeskGlbDev';

interface OptionalOverlayCaptureDelegation {
  getHeadFocusBox?: () => THREE.Box3 | null;
  getArmCaptureSpec?: (side: 'left' | 'right') => CharacterArmCaptureSpec | null;
}

interface ResolvedNaiwaBones {
  head: THREE.Bone | null;
  leftArm: { upper: THREE.Bone; lower: THREE.Bone; hand: THREE.Bone } | null;
  rightArm: { upper: THREE.Bone; lower: THREE.Bone; hand: THREE.Bone } | null;
}

/**
 * 3D Naiwa ("奶蛙") character adapter for KuroCatEngine3D.
 *
 * Mounts the 5189 GLB Naiwa desk rig (`NaiwaDeskGlbDevOverlay`) cleanly with
 * zero legacy procedural fallback mesh (so there is never an old-model flash
 * during initial load or Vite HMR).
 */
export class NaiwaCharacter3D implements Character3DAdapter {
  public readonly id = 'naiwa';
  public readonly root = new THREE.Group();

  private readonly devGlbOverlay: NaiwaDeskGlbDevOverlay | null = null;
  private cachedBones: ResolvedNaiwaBones | null = null;
  private lastThinkAmt = 0;

  constructor(devHost?: NaiwaDeskDevHost) {
    this.root.name = 'NaiwaCharacter3D';
    if (devHost) {
      this.devGlbOverlay = new NaiwaDeskGlbDevOverlay(devHost);
      this.root.add(this.devGlbOverlay.group);
    }
  }

  public setVisible(visible: boolean): void {
    this.root.visible = visible;
    this.devGlbOverlay?.setVisible(visible);
  }

  public isReady(): boolean {
    if (!this.devGlbOverlay) return true;
    return this.devGlbOverlay.isReady();
  }

  public preload(): void {
    this.devGlbOverlay?.preload();
  }

  public isAnimating(): boolean {
    if (!this.root.visible) return false;
    return this.lastThinkAmt > 0.02 || (this.devGlbOverlay?.isAnimating() ?? false);
  }

  public isActionBlockingKnit(): boolean {
    if (!this.root.visible) return false;
    return this.devGlbOverlay?.isActionBlockingKnit() ?? false;
  }

  public setSkin(_skin: CatSkinConfig): void {
    // 5189 GLB carries Naiwa's native clay texture & paired eye projection shader.
  }

  public onKeyDown(worldTarget: THREE.Vector3, side: -1 | 1, _useTail: boolean): void {
    this.devGlbOverlay?.onKeyDown(worldTarget, side);
  }

  public onTapZone(zone: 'nose' | 'chin' | 'tail' | 'head' | 'body'): void {
    this.devGlbOverlay?.onTapZone(zone);
  }

  public syncDeskTransform(deskHopY: number, peek: number): boolean {
    return this.devGlbOverlay?.syncDeskTransform(deskHopY, peek) ?? false;
  }

  public updateFishingPose(fishing: Character3DFishingState): void {
    if (!this.root.visible) return;
    if (fishing.active) {
      this.root.position.copy(fishing.rootPos);
      this.root.rotation.copy(fishing.rootRot);
      this.root.scale.setScalar(fishing.rootScale);
      this.root.updateMatrixWorld(true);
    }
    this.devGlbOverlay?.updateFishingPose(fishing);
  }

  public updateCafePose(cafe: Character3DCafeState): void {
    if (!this.root.visible && cafe.active) return;
    if (cafe.active) {
      this.root.position.copy(cafe.rootPos);
      this.root.rotation.copy(cafe.rootRot);
      this.root.scale.setScalar(cafe.rootScale);
      this.root.updateMatrixWorld(true);
    }
    this.devGlbOverlay?.updateCafePose(cafe);
  }

  public update(state: Character3DFrameState): void {
    if (!this.root.visible) return;

    const thinkAllowed =
      state.peekAmt < 0.08 &&
      state.privacyAmt < 0.08 &&
      state.scruffAmt < 0.08 &&
      !(this.devGlbOverlay?.isActionBlockingKnit() ?? false);
    const thinkW = thinkAllowed ? Math.max(0, Math.min(1, state.thinkAmt ?? 0)) : 0;
    const thinkPhase = state.thinkPhase ?? 0;
    this.lastThinkAmt = thinkW;

    this.root.position.copy(state.rootPos);
    this.root.rotation.copy(state.rootRot);
    if (thinkW > 0.002) {
      this.root.rotation.x += -0.032 * thinkW;
      this.root.rotation.y += (-0.055 + Math.sin(thinkPhase * 0.5) * 0.04) * thinkW;
      this.root.rotation.z += (0.065 + Math.sin(thinkPhase) * 0.024) * thinkW;
    }
    this.root.scale.setScalar(state.rootScale);
    this.root.updateMatrixWorld(true);

    this.devGlbOverlay?.update(state);
  }

  public getAccessoryFit(): Character3DAccessoryFit | null {
    return this.devGlbOverlay?.getAccessoryFit() ?? null;
  }

  private resolveOverlayBones(): ResolvedNaiwaBones | null {
    if (!this.devGlbOverlay || !this.devGlbOverlay.isReady()) return null;
    if (this.cachedBones) return this.cachedBones;
    let skeleton: THREE.Skeleton | null = null;
    this.devGlbOverlay.group.traverse((obj) => {
      if (skeleton) return;
      const sm = obj as THREE.SkinnedMesh;
      if (sm.isSkinnedMesh && sm.skeleton) {
        skeleton = sm.skeleton;
      }
    });
    if (!skeleton) return null;
    const sk = skeleton as THREE.Skeleton;
    const head = sk.getBoneByName('head') ?? null;
    const lU = sk.getBoneByName('leftUpperArm') ?? null;
    const lL = sk.getBoneByName('leftLowerArm') ?? null;
    const lH = sk.getBoneByName('leftHand') ?? null;
    const rU = sk.getBoneByName('rightUpperArm') ?? null;
    const rL = sk.getBoneByName('rightLowerArm') ?? null;
    const rH = sk.getBoneByName('rightHand') ?? null;
    this.cachedBones = {
      head,
      leftArm: lU && lL && lH ? { upper: lU, lower: lL, hand: lH } : null,
      rightArm: rU && rL && rH ? { upper: rU, lower: rL, hand: rH } : null,
    };
    return this.cachedBones;
  }

  public getHeadFocusBox(): THREE.Box3 | null {
    if (!this.devGlbOverlay || !this.devGlbOverlay.isReady()) return null;
    const delegate = this.devGlbOverlay as unknown as OptionalOverlayCaptureDelegation;
    if (typeof delegate.getHeadFocusBox === 'function') {
      return delegate.getHeadFocusBox();
    }
    this.root.updateMatrixWorld(true);
    const fullBox = new THREE.Box3();
    this.devGlbOverlay.group.traverse((obj) => {
      const sm = obj as THREE.SkinnedMesh;
      if (sm.isSkinnedMesh && sm.visible) {
        fullBox.expandByObject(sm);
      }
    });
    if (fullBox.isEmpty()) {
      fullBox.setFromObject(this.devGlbOverlay.group);
    }
    if (fullBox.isEmpty()) return null;
    const bones = this.resolveOverlayBones();
    if (bones?.head) {
      const headPos = bones.head.getWorldPosition(new THREE.Vector3());
      const fullH = Math.max(0.4, fullBox.max.y - fullBox.min.y);
      const topSpan = Math.max(0.18, fullBox.max.y - headPos.y);
      const r = Math.max(0.22, Math.min(topSpan * 0.85, fullH * 0.26));
      const cy = Math.min(fullBox.max.y - r * 0.85, headPos.y + r * 0.35);
      return new THREE.Box3(
        new THREE.Vector3(headPos.x - r, cy - r, headPos.z - r),
        new THREE.Vector3(headPos.x + r, cy + r, headPos.z + r),
      );
    }
    const fullH = Math.max(0.2, fullBox.max.y - fullBox.min.y);
    const fullW = Math.max(0.2, fullBox.max.x - fullBox.min.x);
    const headH = fullH * 0.38;
    const halfW = Math.min(fullW * 0.5, headH * 0.65);
    const cx = (fullBox.min.x + fullBox.max.x) * 0.5;
    const cz = (fullBox.min.z + fullBox.max.z) * 0.5;
    const halfZ = Math.max(0.15, (fullBox.max.z - fullBox.min.z) * 0.5);
    return new THREE.Box3(
      new THREE.Vector3(cx - halfW, fullBox.max.y - headH, cz - halfZ),
      new THREE.Vector3(cx + halfW, fullBox.max.y, cz + halfZ),
    );
  }

  public getArmCaptureSpec(side: 'left' | 'right'): CharacterArmCaptureSpec | null {
    if (!this.devGlbOverlay || !this.devGlbOverlay.isReady()) return null;
    const delegate = this.devGlbOverlay as unknown as OptionalOverlayCaptureDelegation;
    if (typeof delegate.getArmCaptureSpec === 'function') {
      return delegate.getArmCaptureSpec(side);
    }
    const bones = this.resolveOverlayBones();
    if (!bones) return null;
    this.root.updateMatrixWorld(true);
    const rootX = this.root.getWorldPosition(new THREE.Vector3()).x;
    const candidates = [bones.leftArm, bones.rightArm].filter(
      (a): a is { upper: THREE.Bone; lower: THREE.Bone; hand: THREE.Bone } => a !== null,
    );
    if (candidates.length === 0) return null;
    const scored = candidates.map((arm) => {
      const sx = arm.upper.getWorldPosition(new THREE.Vector3()).x;
      const sideSign: -1 | 1 = sx >= rootX ? 1 : -1;
      return { arm, sx, sideSign };
    });
    scored.sort((a, b) => a.sx - b.sx);
    const pick = side === 'left' ? scored[0] : scored[scored.length - 1];
    return {
      kind: 'skinned',
      root: this.root,
      upperArmBone: pick.arm.upper,
      lowerArmBone: pick.arm.lower,
      handBone: pick.arm.hand,
      sideSign: pick.sideSign,
    };
  }

  public dispose(): void {
    this.cachedBones = null;
    this.devGlbOverlay?.dispose();
    this.root.clear();
  }
}
