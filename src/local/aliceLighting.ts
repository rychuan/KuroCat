import * as THREE from 'three';

export const ALICE_LIGHT_LAYER = 31;
export const ALICE_EMISSIVE_IDLE = 0.25;
export const ALICE_EMISSIVE_PRESSED = 0.82;
export const ALICE_HIT_COLOR = new THREE.Color('#d4f044');

export interface AliceLocalLighting {
  group: THREE.Group;
  key: THREE.DirectionalLight;
  fill: THREE.HemisphereLight;
  dispose(): void;
}

export function createAliceLocalLighting(orientation: 'cat' | 'viewer'): AliceLocalLighting {
  const azimuth = 225 * Math.PI / 180;
  const elevation = 49 * Math.PI / 180;
  const direction = new THREE.Vector3(
    Math.sin(azimuth) * Math.cos(elevation),
    Math.sin(elevation),
    Math.cos(azimuth) * Math.cos(elevation),
  ).normalize();
  const worldDirection = direction.clone();
  if (orientation === 'cat') worldDirection.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);

  const key = new THREE.DirectionalLight('#ffffff', 2.0);
  key.name = 'alice-key-light';
  key.position.copy(direction).multiplyScalar(3);
  key.layers.set(ALICE_LIGHT_LAYER);
  key.visible = false;
  const fill = new THREE.HemisphereLight('#ffffff', '#8f96a8', 0.35);
  fill.name = 'alice-fill-light';
  fill.layers.set(ALICE_LIGHT_LAYER);
  fill.visible = false;

  const uniforms = {
    aliceKeyDirection: { value: worldDirection },
    aliceKeyColor: { value: key.color.clone().multiplyScalar(key.intensity) },
    aliceFillSky: { value: fill.color.clone().multiplyScalar(fill.intensity) },
    aliceFillGround: { value: fill.groundColor.clone().multiplyScalar(fill.intensity) },
  };
  const group = new THREE.Group();
  group.name = 'alice-local-light-rig';
  group.userData.aliceLightRig = true;
  group.userData.uniforms = uniforms;
  group.add(key, key.target, fill);
  return {
    group,
    key,
    fill,
    dispose() {
      group.userData.disposed = true;
      group.removeFromParent();
      key.dispose();
    },
  };
}

export function prepareAliceMaterial(material: THREE.Material, lighting: AliceLocalLighting, legend?: THREE.Texture): void {
  const standard = material as THREE.MeshStandardMaterial;
  if (!standard.isMeshStandardMaterial) return;
  standard.emissive.copy(standard.color);
  standard.emissiveMap = standard.map;
  standard.emissiveIntensity = ALICE_EMISSIVE_IDLE;
  standard.userData.aliceLocalShading = true;
  standard.userData.aliceLegendInMaterial = Boolean(legend);
  standard.userData.aliceLegendTexture = legend ?? null;
  standard.onBeforeCompile = (shader) => {
    const lights = lighting.group.userData;
    Object.assign(shader.uniforms, lights.uniforms);
    if (legend) {
      shader.uniforms.aliceLegendMap = { value: legend };
      shader.uniforms.aliceLegendRepeat = { value: legend.repeat };
      shader.uniforms.aliceLegendOffset = { value: legend.offset };
      shader.vertexShader = 'varying vec2 aliceLegendUv;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <uv_vertex>',
        '#include <uv_vertex>\naliceLegendUv = uv;',
      );
    }
    shader.fragmentShader = `
      uniform vec3 aliceKeyDirection;
      uniform vec3 aliceKeyColor;
      uniform vec3 aliceFillSky;
      uniform vec3 aliceFillGround;
      ${legend ? 'uniform sampler2D aliceLegendMap; uniform vec2 aliceLegendRepeat; uniform vec2 aliceLegendOffset; varying vec2 aliceLegendUv;' : ''}
    ` + shader.fragmentShader;
    const legendComposite = legend ? `
      vec2 aliceSampleUv = aliceLegendRepeat * aliceLegendUv + aliceLegendOffset;
      vec4 aliceLegendSample = texture2D(aliceLegendMap, aliceSampleUv);
      float aliceLegendAlpha = aliceLegendSample.a * step(0.02, aliceLegendSample.a);
      outgoingLight = mix(outgoingLight, aliceLegendSample.rgb, aliceLegendAlpha);
    ` : '';
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
        vec3 aliceWorldNormal = inverseTransformDirection(normal, viewMatrix);
        vec3 aliceKeyViewDirection = normalize((viewMatrix * vec4(aliceKeyDirection, 0.0)).xyz);
        float aliceKeyDiffuse = max(dot(normalize(normal), aliceKeyViewDirection), 0.0);
        float aliceFillMix = aliceWorldNormal.y * 0.5 + 0.5;
        vec3 aliceFill = mix(aliceFillGround, aliceFillSky, aliceFillMix);
        vec3 aliceLocalIrradiance = aliceKeyColor * aliceKeyDiffuse + aliceFill;
        outgoingLight += diffuseColor.rgb * aliceLocalIrradiance * 0.318309886;
        ${legendComposite}
        #include <opaque_fragment>
      `,
    );
  };
  standard.customProgramCacheKey = () => legend ? 'alice-local-shading-legend-v2' : 'alice-local-shading-v2';
  standard.needsUpdate = true;
}

export function prepareAliceInstancedMaterial(
  material: THREE.Material,
  lighting: AliceLocalLighting,
  atlas: THREE.Texture,
): void {
  const standard = material as THREE.MeshStandardMaterial;
  if (!standard.isMeshStandardMaterial) throw new Error('Alice keycaps require standard materials');
  standard.color.set('#ffffff');
  standard.emissive.set('#ffffff');
  standard.emissiveMap = null;
  standard.emissiveIntensity = 1;
  standard.userData.aliceLocalShading = true;
  standard.userData.aliceLegendInMaterial = true;
  standard.userData.aliceLegendTexture = atlas;
  standard.userData.aliceInstanced = true;
  standard.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, lighting.group.userData.uniforms);
    shader.uniforms.aliceLegendMap = { value: atlas };
    shader.uniforms.aliceHitColor = { value: ALICE_HIT_COLOR };
    shader.vertexShader = `
      attribute vec4 aliceLegendTransform;
      attribute vec3 aliceBaseColor;
      attribute float aliceGlow;
      varying vec2 vAliceLegendUv;
      varying vec3 vAliceBaseColor;
      varying float vAliceGlow;
    ` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <uv_vertex>',
      `#include <uv_vertex>
       vAliceLegendUv = aliceLegendTransform.xy * uv + aliceLegendTransform.zw;
       vAliceBaseColor = aliceBaseColor;
       vAliceGlow = aliceGlow;`,
    );
    shader.fragmentShader = `
      uniform sampler2D aliceLegendMap;
      uniform vec3 aliceHitColor;
      uniform vec3 aliceKeyDirection;
      uniform vec3 aliceKeyColor;
      uniform vec3 aliceFillSky;
      uniform vec3 aliceFillGround;
      varying vec2 vAliceLegendUv;
      varying vec3 vAliceBaseColor;
      varying float vAliceGlow;
    ` + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
       diffuseColor.rgb *= mix(vAliceBaseColor, aliceHitColor, vAliceGlow * 0.65);`,
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
       totalEmissiveRadiance = mix(vAliceBaseColor, aliceHitColor, vAliceGlow * 0.9)
         * mix(${ALICE_EMISSIVE_IDLE.toFixed(2)}, ${ALICE_EMISSIVE_PRESSED.toFixed(2)}, vAliceGlow);`,
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
        vec3 aliceWorldNormal = inverseTransformDirection(normal, viewMatrix);
        vec3 aliceKeyViewDirection = normalize((viewMatrix * vec4(aliceKeyDirection, 0.0)).xyz);
        float aliceKeyDiffuse = max(dot(normalize(normal), aliceKeyViewDirection), 0.0);
        float aliceFillMix = aliceWorldNormal.y * 0.5 + 0.5;
        vec3 aliceFill = mix(aliceFillGround, aliceFillSky, aliceFillMix);
        vec3 aliceLocalIrradiance = aliceKeyColor * aliceKeyDiffuse + aliceFill;
        outgoingLight += diffuseColor.rgb * aliceLocalIrradiance * 0.318309886;
        vec4 aliceLegendSample = texture2D(aliceLegendMap, vAliceLegendUv);
        float aliceLegendAlpha = aliceLegendSample.a * step(0.02, aliceLegendSample.a);
        outgoingLight = mix(outgoingLight, aliceLegendSample.rgb, aliceLegendAlpha);
        #include <opaque_fragment>
      `,
    );
  };
  standard.customProgramCacheKey = () => 'alice-local-shading-instanced-atlas-v1';
  standard.needsUpdate = true;
}
