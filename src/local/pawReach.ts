export interface PawReach { minX: number; maxX: number; minZ: number; maxZ: number; splitX: number; }
export interface ReachKey { x: number; z: number; depth: number; topY?: number; }

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

export function computePawReach(keys: Iterable<ReachKey>, boardWidth: number, boardDepth: number, f?: ReachKey, j?: ReachKey): PawReach {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const k of keys) {
    minX = Math.min(minX, k.x); maxX = Math.max(maxX, k.x);
    minZ = Math.min(minZ, k.z); maxZ = Math.max(maxZ, k.z);
  }
  const splitX = f && j ? (f.x + j.x) * 0.5 : 0.05;
  if (!Number.isFinite(minX)) return { minX: -boardWidth * 0.5, maxX: boardWidth * 0.5, minZ: -boardDepth * 0.5, maxZ: boardDepth * 0.5, splitX: 0.05 };
  const bezel = 0.02, halfW = boardWidth * 0.5 - 0.012, halfD = boardDepth * 0.5 - 0.012;
  return { minX: clamp(minX - bezel, -halfW, 0), maxX: clamp(maxX + bezel, 0, halfW), minZ: clamp(minZ - bezel, -halfD, 0), maxZ: clamp(maxZ + bezel, 0, halfD), splitX };
}

export function reachKeyTopLocal(
  key: ReachKey | undefined, preferredX: number, reach: Omit<PawReach, 'splitX'>, boardH: number, capH: number,
): { x: number; y: number; z: number } {
  const baseY = boardH + 0.008 + capH;
  if (!key) return { x: clamp(preferredX, reach.minX, reach.maxX), y: baseY, z: (reach.minZ + reach.maxZ) * 0.5 };
  const x = clamp(key.x, reach.minX, reach.maxX), z = clamp(key.z, reach.minZ, reach.maxZ);
  const clamped = Math.abs(x - key.x) > 1e-4 || Math.abs(z - key.z) > 1e-4;
  return { x, y: (key.topY ?? baseY) - key.depth * (clamped ? 0.65 : 1.0), z };
}
