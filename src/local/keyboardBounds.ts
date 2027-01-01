import type * as THREE from 'three';

export interface BoardFrame { width: number; depth: number; height: number; }
export interface CanvasClientRect { left: number; top: number; width: number; height: number; }

function projectBox(
  hw: number, minY: number, maxY: number, zs: readonly number[],
  boardGroup: THREE.Object3D, camera: THREE.Camera, rect: CanvasClientRect, point: THREE.Vector3,
): DOMRect | null {
  let minX = Infinity, maxX = -Infinity, topY = Infinity, botY = -Infinity;
  for (const x of [-hw, hw]) {
    for (const y of [minY, maxY]) {
      for (const z of zs) {
        const p = point.set(x, y, z).applyMatrix4(boardGroup.matrixWorld).project(camera);
        const px = rect.left + (p.x * 0.5 + 0.5) * rect.width;
        const py = rect.top + (-p.y * 0.5 + 0.5) * rect.height;
        minX = Math.min(minX, px); maxX = Math.max(maxX, px);
        topY = Math.min(topY, py); botY = Math.max(botY, py);
      }
    }
  }
  return Number.isFinite(minX) && Number.isFinite(topY)
    ? new DOMRect(minX, topY, Math.max(0, maxX - minX), Math.max(0, botY - topY))
    : null;
}

export function projectKeyboardClientBounds(
  frame: BoardFrame, boardGroup: THREE.Object3D, camera: THREE.Camera, rect: CanvasClientRect, point: THREE.Vector3,
): DOMRect {
  if (rect.width < 4 || rect.height < 4) return new DOMRect(0, 0, 0, 0);
  boardGroup.updateMatrixWorld(true);
  const hd = frame.depth * 0.5;
  return projectBox(frame.width * 0.5, 0, frame.height + 0.02, [-hd, hd], boardGroup, camera, rect, point) ?? new DOMRect(0, 0, 0, 0);
}

export function projectKeyboardFrontBezelClientBounds(
  frame: BoardFrame, boardGroup: THREE.Object3D, deskVisible: boolean, camera: THREE.Camera, rect: CanvasClientRect, point: THREE.Vector3,
): DOMRect | null {
  if (rect.width < 4 || rect.height < 4 || !boardGroup.visible || !deskVisible) return null;
  if (!(frame.width > 0) || !(frame.depth > 0) || !(frame.height > 0)) return null;
  boardGroup.updateMatrixWorld(true);
  const hw = frame.width * 0.5, hd = frame.depth * 0.5;
  const near = projectBox(hw, 0, frame.height, [hd], boardGroup, camera, rect, point);
  const far = projectBox(hw, 0, frame.height, [-hd], boardGroup, camera, rect, point);
  return near && far ? (near.top + near.bottom >= far.top + far.bottom ? near : far) : null;
}
