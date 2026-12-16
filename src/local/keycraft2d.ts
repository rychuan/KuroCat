import { getKeyboardLayout } from '../keyboardLayout';
import type { KeyboardOrientation } from '../tailKeyTypes';
import { ALICE_FILLS } from './keycraftKeys';

type RoundRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) => void;

function shade(hex: string, factor: number): string {
  const value = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, Math.round(((value >> 16) & 255) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(((value >> 8) & 255) * factor)));
  const b = Math.max(0, Math.min(255, Math.round((value & 255) * factor)));
  return `rgb(${r},${g},${b})`;
}

export function drawAliceKeyboard2D(
  ctx: CanvasRenderingContext2D,
  keyboardWidth: number,
  keyboardHeight: number,
  centerX: number,
  centerY: number,
  bounce: number,
  deskHopY: number,
  tiltRad: number,
  orientation: KeyboardOrientation,
  keyAnims: ReadonlyMap<string, { pressAmount: number }>,
  roundRect: RoundRect,
): void {
  const layout = getKeyboardLayout('alice');
  const isCatFacing = orientation === 'cat';
  const padX = 7;
  const padY = 6;
  const innerW = keyboardWidth - padX * 2;
  const innerH = keyboardHeight - padY * 2;
  const rowH = innerH / layout.totalRows;
  const unitW = innerW / layout.totalUnits;
  const gap = 0.9;
  ctx.save();
  ctx.translate(centerX, centerY + bounce * 1.1 + deskHopY);
  ctx.rotate(tiltRad);
  for (const key of layout.keys) {
    const screenUStart = isCatFacing ? layout.totalUnits - (key.uStart + key.uWidth) : key.uStart;
    const row = isCatFacing ? layout.totalRows - (key.row + 1) : key.row;
    const w = key.uWidth * unitW - gap;
    const h = rowH - gap - 0.8;
    const x = -innerW / 2 + screenUStart * unitW + gap * 0.5;
    const y = -innerH / 2 + row * rowH + gap * 0.5;
    const press = keyAnims.get(key.id)?.pressAmount ?? 0;
    const fill = ALICE_FILLS[key.id] ?? '#B6ACDF';
    ctx.save();
    ctx.translate(x + w / 2, y + h / 2 + press * 2);
    ctx.rotate(((isCatFacing ? -1 : 1) * (key.angle ?? 0) * Math.PI) / 180);
    ctx.fillStyle = shade(fill, 0.62);
    roundRect(ctx, -w / 2, -h / 2 + 1.2, w, h, 2.2);
    ctx.fill();
    ctx.fillStyle = shade(fill, 0.92);
    roundRect(ctx, -w / 2, -h / 2, w, h - 0.7, 2.2);
    ctx.fill();
    ctx.fillStyle = 'rgba(20,18,28,0.88)';
    ctx.font = `600 ${Math.max(4.2, Math.min(6.4, w * 0.52)).toFixed(1)}px "Hiragino Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(key.label, 0, 0.2);
    ctx.restore();
  }
  ctx.restore();
}
