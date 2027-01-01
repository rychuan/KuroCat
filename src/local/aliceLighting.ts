import * as THREE from 'three';

export const ALICE_LIGHT_LAYER = 31;
export const ALICE_EMISSIVE_IDLE = 0.25;
export const ALICE_EMISSIVE_PRESSED = 0.82;
export const ALICE_HIT_COLOR = new THREE.Color('#d4f044');

export interface AliceLocalLighting { group: THREE.Group; key: THREE.DirectionalLight; fill: THREE.HemisphereLight; dispose(): void }

const LOCAL_IRRADIANCE_GLSL = `
  vec3 aliceWorldNormal = inverseTransformDirection(normal, viewMatrix);
  vec3 aliceKeyViewDirection = normalize((viewMatrix * vec4(aliceKeyDirection, 0.0)).xyz);
  float aliceKeyDiffuse = max(dot(normalize(normal), aliceKeyViewDirection), 0.0);
  vec3 aliceFill = mix(aliceFillGround, aliceFillSky, aliceWorldNormal.y * 0.5 + 0.5);
  vec3 aliceLocalIrradiance = aliceKeyColor * aliceKeyDiffuse + aliceFill;
  outgoingLight += diffuseColor.rgb * aliceLocalIrradiance * 0.318309886;
`;

export function createAliceLocalLighting(orientation: 'cat' | 'viewer'): AliceLocalLighting {
  const az = 225 * Math.PI / 180, el = 49 * Math.PI / 180;
  const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize();
  const worldDir = dir.clone();
  if (orientation === 'cat') worldDir.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
  const key = new THREE.DirectionalLight('#ffffff', 2.0);
  key.name = 'alice-key-light'; key.position.copy(dir).multiplyScalar(3); key.layers.set(ALICE_LIGHT_LAYER); key.visible = false;
  const fill = new THREE.HemisphereLight('#ffffff', '#8f96a8', 0.35);
  fill.name = 'alice-fill-light'; fill.layers.set(ALICE_LIGHT_LAYER); fill.visible = false;
  const group = new THREE.Group();
  group.name = 'alice-local-light-rig'; group.userData.aliceLightRig = true;
  group.userData.uniforms = {
    aliceKeyDirection: { value: worldDir },
    aliceKeyColor: { value: key.color.clone().multiplyScalar(key.intensity) },
    aliceFillSky: { value: fill.color.clone().multiplyScalar(fill.intensity) },
    aliceFillGround: { value: fill.groundColor.clone().multiplyScalar(fill.intensity) },
  };
  group.add(key, key.target, fill);
  return { group, key, fill, dispose() { group.userData.disposed = true; group.removeFromParent(); key.dispose(); } };
}

export function prepareAliceMaterial(material: THREE.Material, lighting: AliceLocalLighting, legend?: THREE.Texture): void {
  const std = material as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial) return;
  std.emissive.copy(std.color); std.emissiveMap = std.map; std.emissiveIntensity = ALICE_EMISSIVE_IDLE;
  std.userData.aliceLocalShading = true; std.userData.aliceLegendInMaterial = Boolean(legend); std.userData.aliceLegendTexture = legend ?? null;
  std.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, lighting.group.userData.uniforms);
    if (legend) {
      Object.assign(shader.uniforms, { aliceLegendMap: { value: legend }, aliceLegendRepeat: { value: legend.repeat }, aliceLegendOffset: { value: legend.offset } });
      shader.vertexShader = 'varying vec2 aliceLegendUv;\n' + shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\naliceLegendUv = uv;');
    }
    shader.fragmentShader = `uniform vec3 aliceKeyDirection, aliceKeyColor, aliceFillSky, aliceFillGround;\n${legend ? 'uniform sampler2D aliceLegendMap; uniform vec2 aliceLegendRepeat, aliceLegendOffset; varying vec2 aliceLegendUv;\n' : ''}` + shader.fragmentShader;
    const comp = legend ? 'vec4 aliceLegendSample = texture2D(aliceLegendMap, aliceLegendRepeat * aliceLegendUv + aliceLegendOffset); outgoingLight = mix(outgoingLight, aliceLegendSample.rgb, aliceLegendSample.a * step(0.02, aliceLegendSample.a));' : '';
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `${LOCAL_IRRADIANCE_GLSL}\n${comp}\n#include <opaque_fragment>`);
  };
  std.customProgramCacheKey = () => (legend ? 'alice-local-shading-legend-v2' : 'alice-local-shading-v2');
  std.needsUpdate = true;
}

export function prepareAliceInstancedMaterial(material: THREE.Material, lighting: AliceLocalLighting, atlas: THREE.Texture): void {
  const std = material as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial) throw new Error('Alice keycaps require standard materials');
  std.color.set('#ffffff'); std.emissive.set('#ffffff'); std.emissiveMap = null; std.emissiveIntensity = 1;
  std.userData.aliceLocalShading = true; std.userData.aliceLegendInMaterial = true; std.userData.aliceLegendTexture = atlas; std.userData.aliceInstanced = true;
  std.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, lighting.group.userData.uniforms, { aliceLegendMap: { value: atlas }, aliceHitColor: { value: ALICE_HIT_COLOR } });
    shader.vertexShader = 'attribute vec4 aliceLegendTransform; attribute vec3 aliceBaseColor; attribute float aliceGlow; varying vec2 vAliceLegendUv; varying vec3 vAliceBaseColor; varying float vAliceGlow;\n'
      + shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvAliceLegendUv = aliceLegendTransform.xy * uv + aliceLegendTransform.zw; vAliceBaseColor = aliceBaseColor; vAliceGlow = aliceGlow;');
    shader.fragmentShader = 'uniform sampler2D aliceLegendMap; uniform vec3 aliceHitColor, aliceKeyDirection, aliceKeyColor, aliceFillSky, aliceFillGround; varying vec2 vAliceLegendUv; varying vec3 vAliceBaseColor; varying float vAliceGlow;\n'
      + shader.fragmentShader
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= mix(vAliceBaseColor, aliceHitColor, vAliceGlow * 0.65);')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance = mix(vAliceBaseColor, aliceHitColor, vAliceGlow * 0.9) * mix(${ALICE_EMISSIVE_IDLE.toFixed(2)}, ${ALICE_EMISSIVE_PRESSED.toFixed(2)}, vAliceGlow);`)
        .replace('#include <opaque_fragment>', `${LOCAL_IRRADIANCE_GLSL}\nvec4 aliceLegendSample = texture2D(aliceLegendMap, vAliceLegendUv);\noutgoingLight = mix(outgoingLight, aliceLegendSample.rgb, aliceLegendSample.a * step(0.02, aliceLegendSample.a));\n#include <opaque_fragment>`);
  };
  std.customProgramCacheKey = () => 'alice-local-shading-instanced-atlas-v1';
  std.needsUpdate = true;
}
