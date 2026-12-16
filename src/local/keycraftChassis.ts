import * as THREE from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import manifestJson from '../assets/keycraft/manifest.json';
import type {
  KeycraftChassisMaterial,
  KeycraftChassisPart,
  KeycraftManifest,
} from './keycraftLayout';

const manifest = manifestJson as unknown as KeycraftManifest;
const CHASSIS_URLS = import.meta.glob<string>('../assets/keycraft/chassis/*.glb', {
  query: '?url',
  import: 'default',
  eager: true,
});

export function keycraftNodeKey(value: string): string {
  return value.replace(/^carnival_alice_/, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
}

export function keycraftUnlitMaterial(
  source: THREE.Material,
  override?: KeycraftChassisMaterial,
): THREE.MeshBasicMaterial {
  const standard = source as THREE.MeshStandardMaterial;
  const replace = override?.sourcePolicy === 'replace';
  const color = replace && override
    ? new THREE.Color().setRGB(...override.linearRgb, THREE.LinearSRGBColorSpace)
    : standard.color.clone();
  const material = new THREE.MeshBasicMaterial({
    color,
    map: replace ? null : standard.map ?? null,
    side: standard.side,
    transparent: standard.transparent,
    opacity: standard.opacity,
    alphaTest: standard.alphaTest,
    depthWrite: standard.depthWrite,
    toneMapped: false,
  });
  material.name = source.name;
  return material;
}

function materialFor(
  source: THREE.Material,
  part: KeycraftChassisPart | undefined,
  cache: Map<string, THREE.Material>,
): THREE.Material {
  const key = `${part?.id ?? ''}:${source.uuid}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const material = keycraftUnlitMaterial(source, part?.materials[source.name]);
  cache.set(key, material);
  return material;
}

function prepareMaterials(root: THREE.Object3D, parts: KeycraftChassisPart[]): void {
  const partByNode = new Map<string, KeycraftChassisPart>();
  for (const part of parts) {
    for (const node of part.nodes) partByNode.set(keycraftNodeKey(node), part);
  }
  const cache = new Map<string, THREE.Material>();
  root.traverse((object) => {
    const part = partByNode.get(keycraftNodeKey(object.name));
    if (part?.replacesGeometry) {
      object.visible = false;
      return;
    }
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map((material) => materialFor(material, part, cache));
    } else {
      mesh.material = materialFor(mesh.material, part, cache);
    }
  });
}

export async function createKeycraftChassis(
  boardGroup: THREE.Object3D,
  loader: GLTFLoader,
  boardWidth: number,
): Promise<THREE.Group> {
  const chassisUrl = Object.entries(CHASSIS_URLS).find(([file]) => file.endsWith('/chassis.glb'))?.[1];
  const badgesUrl = Object.entries(CHASSIS_URLS).find(([file]) => file.endsWith('/badges.glb'))?.[1];
  if (!chassisUrl || !badgesUrl) throw new Error('missing keycraft chassis assets');
  const [main, badges] = await Promise.all([
    loader.loadAsync(chassisUrl),
    loader.loadAsync(badgesUrl),
  ]);
  prepareMaterials(main.scene, manifest.chassis.parts);
  prepareMaterials(badges.scene, []);

  const content = new THREE.Group();
  content.name = 'keycraft-stonewash-silver-assembly';
  content.add(main.scene, badges.scene);
  content.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(content);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const scale = boardWidth / Math.max(1e-6, size.x);
  content.scale.setScalar(scale);
  content.position.set(-center.x * scale, -bounds.max.y * scale, -center.z * scale);

  const chassis = new THREE.Group();
  chassis.name = 'keycraft-chassis';
  chassis.position.copy(boardGroup.position);
  chassis.quaternion.copy(boardGroup.quaternion);
  chassis.userData.triangles = manifest.chassis.triangles;
  chassis.userData.hiddenNodes = 'configurable base nodes replaced by visible assembly parts';
  chassis.add(content);
  if (boardGroup.parent) boardGroup.parent.add(chassis);
  return chassis;
}
