import * as THREE from 'three';

export interface BoardFrame {
  width: number;
  depth: number;
  height: number;
}

export interface CanvasClientRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function projectKeyboardClientBounds(
  frame: BoardFrame,
  boardGroup: THREE.Object3D,
  camera: THREE.Camera,
  rect: CanvasClientRect,
): DOMRect {
  if (rect.width < 4 || rect.height < 4) return new DOMRect(0, 0, 0, 0);
  boardGroup.updateMatrixWorld(true);
  const hw = frame.width * 0.5;
  const hd = frame.depth * 0.5;
  const top = frame.height + 0.02;
  const point = new THREE.Vector3();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const x of [-hw, hw]) {
    for (const y of [0, top]) {
      for (const z of [-hd, hd]) {
        const p = point.set(x, y, z).applyMatrix4(boardGroup.matrixWorld).project(camera);
        const px = (p.x * 0.5 + 0.5) * rect.width;
        const py = (-p.y * 0.5 + 0.5) * rect.height;
        minX = Math.min(minX, px);
        maxX = Math.max(maxX, px);
        minY = Math.min(minY, py);
        maxY = Math.max(maxY, py);
      }
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return new DOMRect(0, 0, 0, 0);
  return new DOMRect(
    rect.left + minX,
    rect.top + minY,
    Math.max(0, maxX - minX),
    Math.max(0, maxY - minY),
  );
}

export function projectKeyboardFrontBezelClientBounds(
  frame: BoardFrame,
  boardGroup: THREE.Object3D,
  deskVisible: boolean,
  camera: THREE.Camera,
  rect: CanvasClientRect,
): DOMRect | null {
  if (rect.width < 4 || rect.height < 4 || !boardGroup.visible || !deskVisible) return null;
  if (!(frame.width > 0) || !(frame.depth > 0) || !(frame.height > 0)) return null;
  boardGroup.updateMatrixWorld(true);
  const hw = frame.width * 0.5;
  const hd = frame.depth * 0.5;
  const point = new THREE.Vector3();
  const projectFace = (z: number): DOMRect | null => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const x of [-hw, hw]) {
      for (const y of [0, frame.height]) {
        const p = point.set(x, y, z).applyMatrix4(boardGroup.matrixWorld).project(camera);
        const px = rect.left + (p.x * 0.5 + 0.5) * rect.width;
        const py = rect.top + (-p.y * 0.5 + 0.5) * rect.height;
        minX = Math.min(minX, px);
        maxX = Math.max(maxX, px);
        minY = Math.min(minY, py);
        maxY = Math.max(maxY, py);
      }
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
    return new DOMRect(minX, minY, Math.max(0, maxX - minX), Math.max(0, maxY - minY));
  };
  const near = projectFace(hd);
  const far = projectFace(-hd);
  if (!near || !far) return null;
  return near.top + near.bottom >= far.top + far.bottom ? near : far;
}
