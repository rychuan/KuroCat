/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * 「Alice / 分体式」键盘配列。**上游没有对应实现**（上游只有 65 / 98 / 108 / macbook），
 * 这是 owner 选配的第五种，住在 `src/local/` 里，合上游时整份保留。见 `LOCAL_FORK.md` #22。
 *
 * 数据不手抄：从上游的 `KEYBOARD_KEYS_65` 派生，`id` / `label` / `bubble` / `accent` /
 * `vkCodes` 原样带过来，只重算几何（`uStart` / `rowY`）。所以键位点亮、尾巴选键、气泡文案
 * 全部沿用 65 的语义 —— 上游改了 65 的某个键（比如把 W 的橙色强调挪走），这里自动跟着走。
 *
 * 几何模型里没有旋转（`KeySpec` 只有 `rowY`），所以 Alice 的弧度用「每列不同的 rowY」近似：
 *
 * 1. **中缝**：在 `x = 7.5` 处把键盘切成左右两半，右半整体右移 `SPLIT_GAP = 0.5U`，
 *    总宽 15U → 15.5U。由于 65 是错位排列，这一移刚好让每一行都在接缝处留下 0.5U 的空隙。
 * 2. **弧度**：每列按它离新中线的距离抬高（抛物线），中间最高抬 `LIFT_PEAK = 1.0U`，
 *    到最外侧回落到 `LIFT_EDGE = 0.25U`；抬完再整体下移 1.0U，让最上面一行落在 `rowY = 0`。
 * 3. **不重叠修正**：模型没有旋转，只平移的话相邻两行错开半格时会有一点点上下重叠
 *    （越靠中间越明显）。所以按行从上往下过一遍：同一列里上方的键若与当前键横向有交集，
 *    当前键的 `rowY` 至少是「上方键的 rowY + 1」。修正量只有零点几个 U，曲线形状不变。
 *
 * **空格不拆**：Alice 是左右两截空格，但一个 `KeySpec` 只有一块矩形，拆成两块就有两个矩形
 * 抢同一个 `vk = 0x20`，键位点亮和尾巴选键只能命中其中一个，另一个永远不亮。所以空格保持
 * 单个键（宽度照旧），跟着左半走，末尾正好落在中缝上。见报告。
 *
 * 硬约束（`scripts/test-local-keyboards.mjs` 逐条盯着）：键矩形互不重叠、都在
 * `totalUnits × totalRows` 内、`id` 唯一、65 的每个 vk 在 alice 下都能唯一解析。
 */

// 只借用上游的类型与 65 的键表；本模块顶层不读 `KEYBOARD_KEYS_65`（那样会和
// `keyboardLayout.ts` 的模块初始化撞上），所有派生都在函数里懒做并缓存。
import { KEYBOARD_KEYS_65, type KeyboardLayoutDef, type KeySpec } from '../keyboardLayout';

/** 本地配列的 id。上游的 `KeyboardLayoutId` 是这四个之外加上这里。 */
export const LOCAL_KEYBOARD_IDS = ['alice'] as const;
export type LocalKeyboardId = (typeof LOCAL_KEYBOARD_IDS)[number];

/** 中缝切在这里：65 的 x 中线偏左半格，正好落在 6 与 7 之间。 */
const SPLIT_AT = 7.5;
/** 中缝宽度（U）。右半整体右移这么多。 */
const SPLIT_GAP = 0.5;
/** 65 的总宽（U）。不 import `TOTAL_UNITS`：那是一个运行期值，会把循环依赖带进模块初始化。 */
const BASE_UNITS = 15;
/** 新键盘的横向中线（15.5U 的一半）。 */
const CENTER_X = (BASE_UNITS + SPLIT_GAP) / 2;
/** 中线处抬高多少 U，以及最外侧抬高多少 U。 */
const LIFT_PEAK = 1.0;
const LIFT_EDGE = 0.25;
/** 抬完整体下移，让最上面一行落在 rowY = 0。 */
const LIFT_BASE = LIFT_PEAK;
/** 几何一律量化到 1/16U，避免 0.30000000000000004 这种数进 JSON 和测试断言。 */
const QUANTUM = 16;

export function isLocalKeyboardId(raw: unknown): raw is LocalKeyboardId {
  return typeof raw === 'string' && (LOCAL_KEYBOARD_IDS as readonly string[]).includes(raw);
}

const quantize = (value: number): number => Math.round(value * QUANTUM) / QUANTUM;

/** Alice 的弧度：中线最高，向两侧按抛物线回落到最外侧。 */
function liftFor(centerX: number): number {
  const halfSpan = CENTER_X;
  const t = Math.min(1, Math.abs(centerX - CENTER_X) / halfSpan);
  return -LIFT_PEAK + t * t * (LIFT_PEAK - LIFT_EDGE);
}

function overlapsX(a: KeySpec, b: KeySpec): boolean {
  return a.uStart < b.uStart + b.uWidth && b.uStart < a.uStart + a.uWidth;
}

/** 把 65 的键表搬成 Alice 的几何，保持顺序与 id 不变。 */
function buildAliceKeys(): KeySpec[] {
  const placed = KEYBOARD_KEYS_65.map((spec) => {
    const center = spec.uStart + spec.uWidth / 2;
    const rightHalf = center >= SPLIT_AT;
    const shift = rightHalf ? SPLIT_GAP : 0;
    const movedCenter = center + shift;
    return {
      ...spec,
      uStart: quantize(spec.uStart + shift),
      rowY: quantize(spec.row + liftFor(movedCenter) + LIFT_BASE),
    };
  });

  // 不重叠修正：按行从上往下，同列里上方的键把下方的键顶下去，至少留 1U。
  const rows = [...new Set(placed.map((key) => key.row))].sort((a, b) => a - b);
  const byRow = new Map<number, KeySpec[]>();
  for (const key of placed) {
    const bucket = byRow.get(key.row);
    if (bucket) bucket.push(key);
    else byRow.set(key.row, [key]);
  }
  for (const row of rows) {
    const above = byRow.get(row - 1) ?? [];
    for (const key of byRow.get(row) ?? []) {
      let rowY = key.rowY ?? key.row;
      for (const neighbour of above) {
        if (!overlapsX(key, neighbour)) continue;
        rowY = Math.max(rowY, (neighbour.rowY ?? neighbour.row) + 1);
      }
      key.rowY = quantize(rowY);
    }
  }

  return placed;
}

let layouts: Record<LocalKeyboardId, KeyboardLayoutDef> | null = null;

function localLayouts(): Record<LocalKeyboardId, KeyboardLayoutDef> {
  if (layouts) return layouts;
  const keys = buildAliceKeys();
  let maxBottom = 0;
  for (const key of keys) {
    maxBottom = Math.max(maxBottom, (key.rowY ?? key.row) + (key.rowSpan ?? 1));
  }
  layouts = {
    alice: {
      id: 'alice',
      totalUnits: BASE_UNITS + SPLIT_GAP,
      // 曲线让最下面一行被顶下去一点，行数按实际占用向上取整到 1/4U。
      totalRows: quantize(Math.ceil(maxBottom * 4) / 4),
      keys,
    },
  };
  return layouts;
}

/** Alice 布局本体（`id` / 键表 / 总宽总高），给 `getKeyboardLayout` 用。 */
export const LOCAL_KEYBOARD_LAYOUTS: Record<LocalKeyboardId, KeyboardLayoutDef> = {
  get alice(): KeyboardLayoutDef {
    return localLayouts().alice;
  },
};

/** 本地 id → 布局；不是本地 id 就返回 `null`，调用方继续走上游。 */
export function localKeyboardLayout(id: string): KeyboardLayoutDef | null {
  return isLocalKeyboardId(id) ? localLayouts()[id] : null;
}

let vkIndex: Map<number, KeySpec> | null = null;

function aliceVkIndex(layout: KeyboardLayoutDef): Map<number, KeySpec> {
  if (vkIndex) return vkIndex;
  vkIndex = new Map<number, KeySpec>();
  for (const key of layout.keys) {
    for (const vk of key.vkCodes) vkIndex.set(vk, key);
  }
  return vkIndex;
}

/**
 * 本地配列的 vk → 键。解析规则与上游的 65 完全一致：
 * 先查键表，未命中时把 F1..F12（0x70..0x7b，上游还宽到 0x87）复用到数字那一排，
 * 这样 F 键点亮的是数字键、气泡上写的是 `F1`（`formatBubbleForVk` 负责）。
 */
export function localKeyByVk(vk: number, id: string): KeySpec | null {
  const layout = localKeyboardLayout(id);
  if (!layout) return null;
  const hit = aliceVkIndex(layout).get(vk);
  if (hit) return hit;
  if (vk >= 0x70 && vk <= 0x87) {
    const index = Math.min(12, Math.max(1, vk - 0x6f));
    const base = KEYBOARD_KEYS_65[index];
    if (!base) return null;
    return layout.keys.find((key) => key.id === base.id) ?? null;
  }
  return null;
}
