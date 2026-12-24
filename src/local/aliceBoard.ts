import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { KeySpec } from '../keyboardLayout';
import type { AliceAssetLease } from './aliceAssets';
import { ALICE_KEY_DEFS, ALICE_MODEL_IDS, ALICE_REGIONS } from './aliceLayoutData';
import {
  ALICE_LIGHT_LAYER,
  createAliceLocalLighting,
  prepareAliceInstancedMaterial,
  prepareAliceMaterial,
  type AliceLocalLighting,
} from './aliceLighting';

const ALICE_BOARD_WIDTH = 2.39;
const CASE_POSITION = new THREE.Vector3(0, -0.017966, 0.068073);

interface AliceKeyRecord {
  spec: KeySpec;
  object: THREE.Object3D;
  baseY: number;
  topY: number;
  x: number;
  z: number;
  scaleX: number;
  scaleZ: number;
  materials: THREE.Material[];
  restY: number;
  batch: THREE.InstancedMesh;
  instanceId: number;
  region: THREE.Group;
  glows: THREE.InstancedBufferAttribute;
}

interface AliceKeyBatch {
  mesh: THREE.InstancedMesh;
  material: THREE.Material;
  bounds: THREE.Box3;
  slots: Map<string, number>;
  glows: THREE.InstancedBufferAttribute;
}

export interface AliceBoard {
  root: THREE.Group;
  lighting: AliceLocalLighting;
  keys: Map<string, AliceKeyRecord>;
  frame: { width: number; depth: number; height: number; keyHeight: number; hitPlaneY: number };
  hitTest(raycaster: THREE.Raycaster): KeySpec | null;
  updateKey(id: string, depth: number, glow: number): void;
  dispose(): void;
}

function meshParts(root: THREE.Object3D): THREE.Mesh[] {
  const parts: THREE.Mesh[] = [];
  root.traverse((object) => {
    if ((object as THREE.Mesh).isMesh) parts.push(object as THREE.Mesh);
  });
  return parts;
}

function mergeStaticShell(
  shell: THREE.Object3D,
  ownedMaterials: THREE.Material[],
  ownedGeometries: THREE.BufferGeometry[],
  lighting: AliceLocalLighting,
): void {
  shell.updateMatrixWorld(true);
  const shellInverse = shell.matrixWorld.clone().invert();
  const buckets = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[]; renderOrder: number }>();
  const singles: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; renderOrder: number }> = [];
  const sourceMaterials = new Set<string>();
  let sourceMeshCount = 0;
  shell.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    sourceMeshCount += 1;
    const geometry = mesh.geometry.clone();
    const relative = new THREE.Matrix4().multiplyMatrices(shellInverse, mesh.matrixWorld);
    geometry.applyMatrix4(relative);
    if (Array.isArray(mesh.material)) {
      for (const material of mesh.material) sourceMaterials.add(material.uuid);
      singles.push({ geometry, material: mesh.material, renderOrder: mesh.renderOrder });
      return;
    }
    const material = mesh.material;
    sourceMaterials.add(material.uuid);
    const attributes = Object.entries(geometry.attributes)
      .map(([name, attribute]) => `${name}:${attribute.itemSize}:${attribute.normalized}`)
      .sort()
      .join(',');
    const key = `${material.uuid}|${geometry.index ? 1 : 0}|${attributes}`;
    const bucket = buckets.get(key) ?? { material, geometries: [], renderOrder: mesh.renderOrder };
    bucket.geometries.push(geometry);
    buckets.set(key, bucket);
  });
  shell.clear();

  const clones = new Map<string, THREE.Material>();
  const cloneMaterial = (material: THREE.Material): THREE.Material => {
    const cached = clones.get(material.uuid);
    if (cached) return cached;
    const clone = material.clone();
    const physical = clone as THREE.MeshPhysicalMaterial;
    if (physical.isMeshPhysicalMaterial && physical.transmission > 0) {
      physical.transmission = 0;
      physical.transparent = true;
      physical.opacity = 0.28;
      physical.depthWrite = false;
    }
    prepareAliceMaterial(clone, lighting);
    clones.set(material.uuid, clone);
    ownedMaterials.push(clone);
    return clone;
  };
  const addMesh = (geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], renderOrder: number): void => {
    ownedGeometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `alice-case-merged-${shell.children.length}`;
    mesh.renderOrder = renderOrder;
    shell.add(mesh);
  };
  for (const bucket of buckets.values()) {
    const material = cloneMaterial(bucket.material);
    if (bucket.geometries.length === 1) {
      addMesh(bucket.geometries[0], material, bucket.renderOrder);
      continue;
    }
    const merged = mergeGeometries(bucket.geometries, false);
    if (merged) {
      for (const geometry of bucket.geometries) geometry.dispose();
      addMesh(merged, material, bucket.renderOrder);
    } else {
      for (const geometry of bucket.geometries) addMesh(geometry, material, bucket.renderOrder);
    }
  }
  for (const single of singles) {
    const material = Array.isArray(single.material)
      ? single.material.map(cloneMaterial)
      : cloneMaterial(single.material);
    addMesh(single.geometry, material, single.renderOrder);
  }
  shell.userData.sourceMeshCount = sourceMeshCount;
  shell.userData.sourceMaterialCount = sourceMaterials.size;
  shell.userData.mergedMeshCount = meshParts(shell).length;
}

export function createAliceBoard(
  lease: AliceAssetLease,
  orientation: 'cat' | 'viewer',
): AliceBoard {
  const ownedMaterials: THREE.Material[] = [];
  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedInstances: THREE.InstancedMesh[] = [];
  const root = new THREE.Group();
  root.name = 'alice-board';
  const lighting = createAliceLocalLighting(orientation);
  root.add(lighting.group);
  try {
    const assembly = new THREE.Group();
    assembly.name = 'alice-assembly';
    root.add(assembly);

    const shell = lease.assets.caseModel.clone(true);
    shell.name = 'alice-carnival-case';
    shell.position.copy(CASE_POSITION);
    const badges = lease.assets.badgesModel.clone(true);
    badges.name = 'alice-badges';
    shell.add(badges);
    mergeStaticShell(shell, ownedMaterials, ownedGeometries, lighting);
    assembly.add(shell);

    const keyRoot = new THREE.Group();
    keyRoot.name = 'alice-key-root';
    assembly.add(keyRoot);
    const regions = new Map<'left' | 'right', THREE.Group>();
    for (const side of ['left', 'right'] as const) {
      const region = new THREE.Group();
      region.name = `alice-region-${side}`;
      region.position.fromArray(ALICE_REGIONS[side].origin_mm.map((value) => value / 1000));
      region.rotation.x = ALICE_REGIONS[side].rotation_x_rad;
      regions.set(side, region);
      keyRoot.add(region);
    }

    const batches = new Map<string, AliceKeyBatch>();
    const hitMeshes: THREE.Object3D[] = [];
    const baseColor = new THREE.Color();
    for (const modelId of ALICE_MODEL_IDS) {
      const defs = ALICE_KEY_DEFS.filter((key) => key.modelId === modelId);
      const model = lease.assets.keycapModels.get(modelId);
      if (!model) throw new Error(`Incomplete Alice keycap model ${modelId}`);
      const parts = meshParts(model);
      if (parts.length !== 1 || Array.isArray(parts[0].material)) throw new Error(`Unsupported Alice keycap shape ${modelId}`);
      model.updateMatrixWorld(true);
      const relative = new THREE.Matrix4().multiplyMatrices(model.matrixWorld.clone().invert(), parts[0].matrixWorld);
      const geometry = parts[0].geometry.clone().applyMatrix4(relative);
      geometry.computeBoundingBox();
      if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) throw new Error(`Empty Alice keycap ${modelId}`);
      ownedGeometries.push(geometry);
      const material = parts[0].material.clone();
      prepareAliceInstancedMaterial(material, lighting, lease.assets.legendAtlas.texture);
      ownedMaterials.push(material);
      const mesh = new THREE.InstancedMesh(geometry, material, defs.length);
      mesh.name = `alice-key-group-${modelId}`;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.userData.aliceModelId = modelId;
      mesh.userData.aliceInstanceIds = defs.map((key) => key.spec.id);
      const colors = new THREE.InstancedBufferAttribute(new Float32Array(defs.length * 3), 3);
      const glows = new THREE.InstancedBufferAttribute(new Float32Array(defs.length), 1);
      const transforms = new THREE.InstancedBufferAttribute(new Float32Array(defs.length * 4), 4);
      glows.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('aliceBaseColor', colors);
      geometry.setAttribute('aliceGlow', glows);
      geometry.setAttribute('aliceLegendTransform', transforms);
      const slots = new Map<string, number>();
      for (let index = 0; index < defs.length; index += 1) {
        const def = defs[index];
        const transform = lease.assets.legendAtlas.transforms.get(def.rawId);
        if (!transform || !lease.assets.textures.has(def.rawId)) throw new Error(`Incomplete Alice assets for ${def.rawId}`);
        baseColor.set(def.placement.color);
        colors.setXYZ(index, baseColor.r, baseColor.g, baseColor.b);
        transforms.setXYZW(index, transform[0], transform[1], transform[2], transform[3]);
        slots.set(def.spec.id, index);
      }
      keyRoot.add(mesh);
      ownedInstances.push(mesh);
      hitMeshes.push(mesh);
      batches.set(modelId, { mesh, material, bounds: geometry.boundingBox.clone(), slots, glows });
    }

    const records = new Map<string, AliceKeyRecord>();
    for (const keyDef of ALICE_KEY_DEFS) {
      const batch = batches.get(keyDef.modelId)!;
      const key = new THREE.Object3D();
      key.name = `alice-key-${keyDef.spec.id}`;
      const bounds = batch.bounds;
      key.position.set(
        keyDef.placement.local_mm[0] / 1000,
        keyDef.placement.local_mm[1] / 1000 - bounds.min.y,
        keyDef.placement.local_mm[2] / 1000,
      );
      key.rotation.y = keyDef.placement.rotY_deg * Math.PI / 180;
      key.userData.aliceRawId = keyDef.rawId;
      key.userData.aliceModelId = keyDef.modelId;
      const region = regions.get(keyDef.placement.side)!;
      region.add(key);
      records.set(keyDef.spec.id, {
        spec: keyDef.spec,
        object: key,
        baseY: 0,
        topY: 0,
        x: 0,
        z: 0,
        scaleX: 0,
        scaleZ: 0,
        materials: [batch.material],
        restY: key.position.y,
        batch: batch.mesh,
        instanceId: batch.slots.get(keyDef.spec.id)!,
        region,
        glows: batch.glows,
      });
    }

    const instanceMatrix = new THREE.Matrix4();
    const writeInstance = (record: AliceKeyRecord): void => {
      record.region.updateMatrix();
      record.object.updateMatrix();
      instanceMatrix.multiplyMatrices(record.region.matrix, record.object.matrix);
      record.batch.setMatrixAt(record.instanceId, instanceMatrix);
    };
    for (const record of records.values()) writeInstance(record);
    for (const batch of batches.values()) {
      batch.mesh.instanceMatrix.needsUpdate = true;
      batch.mesh.computeBoundingSphere();
    }

    root.updateMatrixWorld(true);
    const rawCaseBounds = new THREE.Box3().setFromObject(shell);
    if (rawCaseBounds.isEmpty()) throw new Error('Empty Alice case');
    const rawSize = rawCaseBounds.getSize(new THREE.Vector3());
    const rawCenter = rawCaseBounds.getCenter(new THREE.Vector3());
    const scale = ALICE_BOARD_WIDTH / rawSize.x;
    assembly.scale.setScalar(scale);
    assembly.position.set(-rawCenter.x * scale, -rawCaseBounds.min.y * scale, -rawCenter.z * scale);
    root.rotation.y = orientation === 'cat' ? Math.PI : 0;
    root.updateMatrixWorld(true);

    const caseBounds = new THREE.Box3().setFromObject(shell);
    const caseSize = caseBounds.getSize(new THREE.Vector3());
    const position = new THREE.Vector3();
    let keyHeight = 0;
    let hitPlaneY = 0;
    for (const record of records.values()) {
      const batch = batches.get(record.object.userData.aliceModelId)!;
      const bounds = batch.bounds.clone().applyMatrix4(record.object.matrixWorld);
      record.object.getWorldPosition(position);
      record.x = position.x;
      record.baseY = position.y;
      record.z = position.z;
      record.topY = bounds.max.y;
      record.scaleX = bounds.getSize(new THREE.Vector3()).x;
      record.scaleZ = bounds.getSize(new THREE.Vector3()).z;
      keyHeight = Math.max(keyHeight, record.topY - record.baseY);
      hitPlaneY += record.topY;
    }
    hitPlaneY /= records.size;

    const hitResults: THREE.Intersection[] = [];
    let disposed = false;
    root.userData.alice = true;
    root.userData.keyCount = records.size;
    root.userData.badgeCount = meshParts(badges).length;
    root.userData.instancedKeyGroups = batches.size;
    root.traverse((object) => object.layers.enable(ALICE_LIGHT_LAYER));
    return {
      root,
      lighting,
      keys: records,
      frame: { width: caseSize.x, depth: caseSize.z, height: caseSize.y, keyHeight, hitPlaneY },
      hitTest(raycaster) {
        hitResults.length = 0;
        const hits = raycaster.intersectObjects(hitMeshes, false, hitResults);
        for (const hit of hits) {
          const ids = hit.object.userData.aliceInstanceIds as string[] | undefined;
          const id = hit.instanceId === undefined ? undefined : ids?.[hit.instanceId];
          const record = id ? records.get(id) : undefined;
          if (record?.spec.vkCodes.length) return record.spec;
        }
        return null;
      },
      updateKey(id, depth, glow) {
        const record = records.get(id);
        if (!record || disposed) return;
        record.object.position.y = record.restY - depth / scale;
        writeInstance(record);
        record.batch.instanceMatrix.needsUpdate = true;
        record.glows.setX(record.instanceId, glow);
        record.glows.needsUpdate = true;
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        root.removeFromParent();
        lighting.dispose();
        for (const mesh of ownedInstances) mesh.dispose();
        for (const material of ownedMaterials) material.dispose();
        for (const geometry of ownedGeometries) geometry.dispose();
        records.clear();
        lease.release();
      },
    };
  } catch (error) {
    root.removeFromParent();
    lighting.dispose();
    for (const mesh of ownedInstances) mesh.dispose();
    for (const material of ownedMaterials) material.dispose();
    for (const geometry of ownedGeometries) geometry.dispose();
    lease.release();
    throw error;
  }
}
