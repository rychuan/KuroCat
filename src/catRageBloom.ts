import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/**
 * Real UnrealBloom for the rage background. Mirrors the reference page's composer chain
 * (RenderPass -> UnrealBloomPass with strength .5 / radius .5 / threshold .1), with OutputPass
 * appended so the pet's sRGB colours survive the render-target round trip.
 */
export class RageBloom {
  private readonly composer: EffectComposer;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
  ) {
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    this.composer.addPass(
      new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.5, 0.1),
    );
    this.composer.addPass(new OutputPass());
  }

  public setPixelRatio(value: number): void {
    this.composer.setPixelRatio(value);
  }

  public setSize(width: number, height: number): void {
    this.composer.setSize(width, height);
  }

  public render(): void {
    this.composer.render();
  }

  public dispose(): void {
    this.composer.dispose();
  }
}
