import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { KeySpec } from '../keyboardLayout';
import type { AliceAssetLease } from './aliceAssets';
import { ALICE_KEY_DEFS, ALICE_MODEL_IDS, ALICE_REGIONS } from './aliceLayoutData';
import { ALICE_LIGHT_LAYER, createAliceLocalLighting, prepareAliceInstancedMaterial, prepareAliceMaterial, type AliceLocalLighting } from './aliceLighting';

const ALICE_BOARD_WIDTH = 2.39;
const CASE_POSITION = new THREE.Vector3(0, -0.017966, 0.068073);

interface AliceKeyRecord {
  spec: KeySpec; object: THREE.Object3D; baseY: number; topY: number; x: number; z: number; scaleX: number; scaleZ: number;
  materials: THREE.Material[]; restY: number; batch: THREE.InstancedMesh; instanceId: number; region: THREE.Group; glows: THREE.InstancedBufferAttribute;
}
interface AliceKeyBatch { mesh: THREE.InstancedMesh; material: THREE.Material; bounds: THREE.Box3; slots: Map<string, number>; glows: THREE.InstancedBufferAttribute }

export interface AliceBoard {
  root: THREE.Group; lighting: AliceLocalLighting; keys: Map<string, AliceKeyRecord>;
  frame: { width: number; depth: number; height: number; keyHeight: number; hitPlaneY: number };
  hitTest(raycaster: THREE.Raycaster): KeySpec | null;
  updateKey(id: string, depth: number, glow: number): void;
  dispose(): void;
}

function meshParts(root: THREE.Object3D): THREE.Mesh[] {
  const parts: THREE.Mesh[] = [];
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) parts.push(o as THREE.Mesh); });
  return parts;
}

function mergeStaticShell(shell: THREE.Object3D, ownedMaterials: THREE.Material[], ownedGeometries: THREE.BufferGeometry[], lighting: AliceLocalLighting): void {
  shell.updateMatrixWorld(true);
  const shellInverse = shell.matrixWorld.clone().invert();
  const buckets = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[]; renderOrder: number }>();
  const singles: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; renderOrder: number }> = [];
  const sourceMaterials = new Set<string>();
  let sourceMeshCount = 0;
  shell.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    sourceMeshCount += 1;
    const geometry = mesh.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(shellInverse, mesh.matrixWorld));
    if (Array.isArray(mesh.material)) {
      for (const m of mesh.material) sourceMaterials.add(m.uuid);
      singles.push({ geometry, material: mesh.material, renderOrder: mesh.renderOrder });
      return;
    }
    const m = mesh.material;
    sourceMaterials.add(m.uuid);
    const attrs = Object.entries(geometry.attributes).map(([n, a]) => `${n}:${a.itemSize}:${a.normalized}`).sort().join(',');
    const key = `${m.uuid}|${geometry.index ? 1 : 0}|${attrs}`;
    const b = buckets.get(key) ?? { material: m, geometries: [], renderOrder: mesh.renderOrder };
    b.geometries.push(geometry); buckets.set(key, b);
  });
  shell.clear();
  const clones = new Map<string, THREE.Material>();
  const cloneMat = (m: THREE.Material): THREE.Material => {
    const hit = clones.get(m.uuid);
    if (hit) return hit;
    const c = m.clone(), phys = c as THREE.MeshPhysicalMaterial;
    if (phys.isMeshPhysicalMaterial && phys.transmission > 0) { phys.transmission = 0; phys.transparent = true; phys.opacity = 0.28; phys.depthWrite = false; }
    prepareAliceMaterial(c, lighting); clones.set(m.uuid, c); ownedMaterials.push(c);
    return c;
  };
  const addMesh = (g: THREE.BufferGeometry, m: THREE.Material | THREE.Material[], renderOrder: number): void => {
    ownedGeometries.push(g);
    const mesh = new THREE.Mesh(g, m);
    mesh.name = `alice-case-merged-${shell.children.length}`; mesh.renderOrder = renderOrder;
    shell.add(mesh);
  };
  for (const b of buckets.values()) {
    const m = cloneMat(b.material);
    if (b.geometries.length === 1) { addMesh(b.geometries[0], m, b.renderOrder); continue; }
    const merged = mergeGeometries(b.geometries, false);
    if (merged) { for (const g of b.geometries) g.dispose(); addMesh(merged, m, b.renderOrder); }
    else for (const g of b.geometries) addMesh(g, m, b.renderOrder);
  }
  for (const s of singles) addMesh(s.geometry, Array.isArray(s.material) ? s.material.map(cloneMat) : cloneMat(s.material), s.renderOrder);
  shell.userData.sourceMeshCount = sourceMeshCount;
  shell.userData.sourceMaterialCount = sourceMaterials.size;
  shell.userData.mergedMeshCount = meshParts(shell).length;
}

export function createAliceBoard(lease: AliceAssetLease, orientation: 'cat' | 'viewer'): AliceBoard {
  const ownedMaterials: THREE.Material[] = [], ownedGeometries: THREE.BufferGeometry[] = [], ownedInstances: THREE.InstancedMesh[] = [];
  const root = new THREE.Group();
  root.name = 'alice-board';
  const lighting = createAliceLocalLighting(orientation);
  root.add(lighting.group);
  const teardown = (): void => {
    root.removeFromParent(); lighting.dispose();
    for (const m of ownedInstances) m.dispose();
    for (const m of ownedMaterials) m.dispose();
    for (const g of ownedGeometries) g.dispose();
    lease.release();
  };
  try {
    const assembly = new THREE.Group(); assembly.name = 'alice-assembly'; root.add(assembly);
    const shell = lease.assets.caseModel.clone(true);
    shell.name = 'alice-carnival-case'; shell.position.copy(CASE_POSITION);
    const badges = lease.assets.badgesModel.clone(true); badges.name = 'alice-badges';
    shell.add(badges); mergeStaticShell(shell, ownedMaterials, ownedGeometries, lighting); assembly.add(shell);

    const keyRoot = new THREE.Group(); keyRoot.name = 'alice-key-root'; assembly.add(keyRoot);
    const regions = new Map<'left' | 'right', THREE.Group>();
    for (const side of ['left', 'right'] as const) {
      const r = new THREE.Group(); r.name = `alice-region-${side}`;
      r.position.fromArray(ALICE_REGIONS[side].origin_mm.map((v) => v / 1000)); r.rotation.x = ALICE_REGIONS[side].rotation_x_rad;
      regions.set(side, r); keyRoot.add(r);
    }

    const batches = new Map<string, AliceKeyBatch>(), hitMeshes: THREE.Object3D[] = [], baseColor = new THREE.Color();
    for (const modelId of ALICE_MODEL_IDS) {
      const defs = ALICE_KEY_DEFS.filter((k) => k.modelId === modelId), model = lease.assets.keycapModels.get(modelId);
      if (!model) throw new Error(`Incomplete Alice keycap model ${modelId}`);
      const parts = meshParts(model);
      if (parts.length !== 1 || Array.isArray(parts[0].material)) throw new Error(`Unsupported Alice keycap shape ${modelId}`);
      model.updateMatrixWorld(true);
      const geometry = parts[0].geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(model.matrixWorld.clone().invert(), parts[0].matrixWorld));
      geometry.computeBoundingBox();
      if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) throw new Error(`Empty Alice keycap ${modelId}`);
      ownedGeometries.push(geometry);
      const material = parts[0].material.clone();
      prepareAliceInstancedMaterial(material, lighting, lease.assets.legendAtlas.texture); ownedMaterials.push(material);
      const mesh = new THREE.InstancedMesh(geometry, material, defs.length);
      mesh.name = `alice-key-group-${modelId}`; mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.userData.aliceModelId = modelId; mesh.userData.aliceInstanceIds = defs.map((k) => k.spec.id);
      const colors = new THREE.InstancedBufferAttribute(new Float32Array(defs.length * 3), 3);
      const glows = new THREE.InstancedBufferAttribute(new Float32Array(defs.length), 1);
      const transforms = new THREE.InstancedBufferAttribute(new Float32Array(defs.length * 4), 4);
      glows.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('aliceBaseColor', colors); geometry.setAttribute('aliceGlow', glows); geometry.setAttribute('aliceLegendTransform', transforms);
      const slots = new Map<string, number>();
      for (let i = 0; i < defs.length; i += 1) {
        const def = defs[i], tr = lease.assets.legendAtlas.transforms.get(def.rawId);
        if (!tr || !lease.assets.textures.has(def.rawId)) throw new Error(`Incomplete Alice assets for ${def.rawId}`);
        baseColor.set(def.placement.color); colors.setXYZ(i, baseColor.r, baseColor.g, baseColor.b);
        transforms.setXYZW(i, tr[0], tr[1], tr[2], tr[3]); slots.set(def.spec.id, i);
      }
      keyRoot.add(mesh); ownedInstances.push(mesh); hitMeshes.push(mesh);
      batches.set(modelId, { mesh, material, bounds: geometry.boundingBox.clone(), slots, glows });
    }

    const records = new Map<string, AliceKeyRecord>();
    for (const def of ALICE_KEY_DEFS) {
      const batch = batches.get(def.modelId)!, key = new THREE.Object3D();
      key.name = `alice-key-${def.spec.id}`;
      key.position.set(def.placement.local_mm[0] / 1000, def.placement.local_mm[1] / 1000 - batch.bounds.min.y, def.placement.local_mm[2] / 1000);
      key.rotation.y = def.placement.rotY_deg * Math.PI / 180;
      key.userData.aliceRawId = def.rawId; key.userData.aliceModelId = def.modelId;
      const region = regions.get(def.placement.side)!; region.add(key);
      records.set(def.spec.id, { spec: def.spec, object: key, baseY: 0, topY: 0, x: 0, z: 0, scaleX: 0, scaleZ: 0, materials: [batch.material], restY: key.position.y, batch: batch.mesh, instanceId: batch.slots.get(def.spec.id)!, region, glows: batch.glows });
    }

    const instanceMatrix = new THREE.Matrix4();
    const writeInstance = (r: AliceKeyRecord): void => {
      r.region.updateMatrix(); r.object.updateMatrix();
      instanceMatrix.multiplyMatrices(r.region.matrix, r.object.matrix);
      r.batch.setMatrixAt(r.instanceId, instanceMatrix);
    };
    for (const r of records.values()) writeInstance(r);
    for (const b of batches.values()) { b.mesh.instanceMatrix.needsUpdate = true; b.mesh.computeBoundingSphere(); }

    root.updateMatrixWorld(true);
    const rawCaseBounds = new THREE.Box3().setFromObject(shell);
    if (rawCaseBounds.isEmpty()) throw new Error('Empty Alice case');
    const rawSize = rawCaseBounds.getSize(new THREE.Vector3()), rawCenter = rawCaseBounds.getCenter(new THREE.Vector3());
    const scale = ALICE_BOARD_WIDTH / rawSize.x;
    assembly.scale.setScalar(scale);
    assembly.position.set(-rawCenter.x * scale, -rawCaseBounds.min.y * scale, -rawCenter.z * scale);
    root.rotation.y = orientation === 'cat' ? Math.PI : 0; root.updateMatrixWorld(true);

    const caseSize = new THREE.Box3().setFromObject(shell).getSize(new THREE.Vector3());
    const position = new THREE.Vector3();
    let keyHeight = 0, hitPlaneY = 0;
    for (const r of records.values()) {
      const bounds = batches.get(r.object.userData.aliceModelId)!.bounds.clone().applyMatrix4(r.object.matrixWorld);
      r.object.getWorldPosition(position); r.x = position.x; r.baseY = position.y; r.z = position.z; r.topY = bounds.max.y;
      const sz = bounds.getSize(new THREE.Vector3()); r.scaleX = sz.x; r.scaleZ = sz.z;
      keyHeight = Math.max(keyHeight, r.topY - r.baseY); hitPlaneY += r.topY;
    }
    hitPlaneY /= records.size;

    const hitResults: THREE.Intersection[] = [];
    let disposed = false;
    root.userData.alice = true; root.userData.keyCount = records.size;
    root.userData.badgeCount = meshParts(badges).length; root.userData.instancedKeyGroups = batches.size;
    root.traverse((o) => o.layers.enable(ALICE_LIGHT_LAYER));
    return {
      root, lighting, keys: records,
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
        records.clear();
        teardown();
      },
    };
  } catch (error) {
    teardown();
    throw error;
  }
}
