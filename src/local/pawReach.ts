export interface PawReach {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  splitX: number;
}

export interface ReachKey {
  x: number;
  z: number;
  depth: number;
  topY?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function computePawReach(
  keys: Iterable<ReachKey>,
  boardWidth: number,
  boardDepth: number,
  f?: ReachKey,
  j?: ReachKey,
): PawReach {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const key of keys) {
    minX = Math.min(minX, key.x);
    maxX = Math.max(maxX, key.x);
    minZ = Math.min(minZ, key.z);
    maxZ = Math.max(maxZ, key.z);
  }
  const splitX = f && j ? (f.x + j.x) * 0.5 : 0.05;
  if (!Number.isFinite(minX)) {
    return {
      minX: -boardWidth * 0.5,
      maxX: boardWidth * 0.5,
      minZ: -boardDepth * 0.5,
      maxZ: boardDepth * 0.5,
      splitX: 0.05,
    };
  }
  const bezel = 0.02;
  const halfW = boardWidth * 0.5 - 0.012;
  const halfD = boardDepth * 0.5 - 0.012;
  return {
    minX: clamp(minX - bezel, -halfW, 0),
    maxX: clamp(maxX + bezel, 0, halfW),
    minZ: clamp(minZ - bezel, -halfD, 0),
    maxZ: clamp(maxZ + bezel, 0, halfD),
    splitX,
  };
}

export function reachKeyTopLocal(
  key: ReachKey | undefined,
  preferredX: number,
  reach: Omit<PawReach, 'splitX'>,
  boardH: number,
  capH: number,
): { x: number; y: number; z: number } {
  if (!key) {
    return {
      x: clamp(preferredX, reach.minX, reach.maxX),
      y: boardH + 0.008 + capH,
      z: (reach.minZ + reach.maxZ) * 0.5,
    };
  }
  const x = clamp(key.x, reach.minX, reach.maxX);
  const z = clamp(key.z, reach.minZ, reach.maxZ);
  const wasClamped = Math.abs(x - key.x) > 1e-4 || Math.abs(z - key.z) > 1e-4;
  const pressDrop = key.depth * (wasClamped ? 0.65 : 1.0);
  return { x, y: (key.topY ?? boardH + 0.008 + capH) - pressDrop, z };
}
