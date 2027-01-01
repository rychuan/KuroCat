import { getActiveLocale } from '../i18n';
import { angerPlateCurrentText, setAngerPlateLocaleSource } from './angerPlate';

const ORCA_BRIDGE_LABEL: Record<string, string> = {
  'zh-CN': 'Orca 连接', 'zh-TW': 'Orca 連接', 'en-US': 'Orca connection', 'ja-JP': 'Orca 接続', 'ko-KR': 'Orca 연결',
  'de-DE': 'Orca-Verbindung', 'es-ES': 'Conexión Orca', 'pt-BR': 'Conexão Orca', 'ru-RU': 'Подключение Orca',
};

function pickValue<T>(table: Record<string, T>, locale: string): T {
  return table[locale] ?? (locale.toLowerCase().startsWith('zh') ? table['zh-CN'] : table['en-US']);
}

const pick = (table: Record<string, string>, locale: string): string => pickValue(table, locale);

const HEADPHONE_AUTO_LABEL: Record<string, string> = {
  'zh-CN': '自动', 'zh-TW': '自動', 'en-US': 'Auto', 'ja-JP': '自動', 'ko-KR': '자동',
  'de-DE': 'Auto', 'es-ES': 'Auto', 'pt-BR': 'Auto', 'ru-RU': 'Авто',
};

export function headphoneAutoLabel(locale: string = getActiveLocale()): string { return pick(HEADPHONE_AUTO_LABEL, locale); }
export function orcaBridgeLabel(locale: string = getActiveLocale()): string { return pick(ORCA_BRIDGE_LABEL, locale); }

const ORBIT_RESET_VIEW_LABELS: Record<string, string> = {
  'zh-CN': '恢复正面视角', 'zh-TW': '恢復正面視角', 'en-US': 'Reset front view', 'ja-JP': '正面視点に戻す', 'ko-KR': '정면 시점 복원',
  'de-DE': 'Vorderansicht wiederherstellen', 'es-ES': 'Restablecer vista frontal', 'pt-BR': 'Restaurar vista frontal', 'ru-RU': 'Вернуть вид спереди',
};

const ORBIT_CONTROLS_HINTS: Record<string, string> = {
  'zh-CN': '在猫身上按住右键拖动可转动视角',
  'zh-TW': '在貓身上按住右鍵拖動可轉動視角',
  'en-US': 'Right-drag the cat to orbit the camera',
  'ja-JP': '猫を右ドラッグして視点を回転します',
  'ko-KR': '고양이를 마우스 오른쪽 버튼으로 드래그해 시점을 회전합니다',
  'de-DE': 'Katze mit der rechten Maustaste ziehen, um die Kamera zu drehen',
  'es-ES': 'Arrastra el gato con el botón derecho para girar la cámara',
  'pt-BR': 'Arraste o gato con el botón derecho para girar la cámara',
  'ru-RU': 'Перетаскивайте кота правой кнопкой мыши, чтобы вращать камеру',
};

export function orbitResetViewLabel(locale: string = getActiveLocale()): string { return pick(ORBIT_RESET_VIEW_LABELS, locale); }
export function orbitControlsHint(locale: string = getActiveLocale()): string { return pick(ORBIT_CONTROLS_HINTS, locale); }
export function aliceLayoutLabel(): string { return 'Alice'; }
export function angerPlateText(locale: string = getActiveLocale()): string { return angerPlateCurrentText(locale); }

setAngerPlateLocaleSource(getActiveLocale);

export type AngerPlateLabelKey = 'title' | 'scale' | 'hold' | 'arcs' | 'badge' | 'position' | 'reset' | 'clamped' | 'offsetUnit' | 'low' | 'mid' | 'high' | 's2' | 's3' | 's5';

const EN_ANGER_PLATE_BASE = { title: 'Rage sign', arcs: 'Arcs', position: 'Position', reset: 'Reset', clamped: 'Clamped', offsetUnit: 'Unit: % of keyboard width (1.0 = one keyboard width)', s2: '2s', s3: '3s', s5: '5s' };

const ANGER_PLATE_LABELS: Record<string, Record<AngerPlateLabelKey, string>> = {
  'zh-CN': { title: '愤怒字牌', scale: '尺寸', hold: '蓄力时长', arcs: '电弧', badge: 'LV 字牌', position: '位置', reset: '重置', clamped: '已限制', offsetUnit: '单位：% 键盘宽（1.0 = 一个键盘宽）', low: '低', mid: '中', high: '高', s2: '2s', s3: '3s', s5: '5s' },
  'zh-TW': { title: '憤怒字牌', scale: '尺寸', hold: '蓄力時長', arcs: '電弧', badge: 'LV 字牌', position: '位置', reset: '重置', clamped: '已限制', offsetUnit: '單位：% 鍵盤寬（1.0 = 一個鍵盤寬）', low: '低', mid: '中', high: '高', s2: '2s', s3: '3s', s5: '5s' },
  'en-US': { ...EN_ANGER_PLATE_BASE, scale: 'Size', hold: 'Charge time', badge: 'LV badge', low: 'Low', mid: 'Mid', high: 'High' },
  'ja-JP': { title: '怒りの看板', scale: 'サイズ', hold: 'チャージ時間', arcs: 'アーク', badge: 'LV バッジ', position: '位置', reset: 'リセット', clamped: '制限中', offsetUnit: '単位：キーボード幅の %（1.0 = キーボード幅 1 個分）', low: '弱', mid: '中', high: '強', s2: '2s', s3: '3s', s5: '5s' },
  'ko-KR': { ...EN_ANGER_PLATE_BASE, scale: '크기', hold: '차지 시간', badge: 'LV 배지', low: '약', mid: '중', high: '강' },
  'de-DE': { ...EN_ANGER_PLATE_BASE, scale: 'Größe', hold: 'Ladedauer', badge: 'LV-Abzeichen', low: 'Niedrig', mid: 'Mittel', high: 'Hoch' },
  'es-ES': { ...EN_ANGER_PLATE_BASE, scale: 'Tamaño', hold: 'Duración de carga', badge: 'Insignia LV', low: 'Baja', mid: 'Media', high: 'Alta' },
  'pt-BR': { ...EN_ANGER_PLATE_BASE, scale: 'Tamanho', hold: 'Duração da carga', badge: 'Selo LV', low: 'Baixa', mid: 'Média', high: 'Alta' },
  'ru-RU': { ...EN_ANGER_PLATE_BASE, scale: 'Размер', hold: 'Длительность заряда', badge: 'Значок LV', low: 'Низкая', mid: 'Средняя', high: 'Высокая' },
};

export function angerPlateLabel(key: AngerPlateLabelKey, locale: string = getActiveLocale()): string {
  return pickValue(ANGER_PLATE_LABELS, locale)[key] ?? ANGER_PLATE_LABELS['en-US'][key];
}

export type AngerPlateHintKey = 'scale' | 'hold';

const ANGER_PLATE_HINTS: Record<string, Partial<Record<'scale', string>>> = {
  'zh-CN': { scale: '相对倍率，1.0 = 跟随宠物大小（会按窗口与猫脸自动钳制）' },
  'zh-TW': { scale: '相對倍率，1.0 = 跟隨寵物大小（會依視窗與貓臉自動鉗制）' },
  'en-US': { scale: "Relative multiplier: 1.0 follows the pet's size (auto-clamped to the window and the cat's face)" },
};

const ANGER_PLATE_HOLD_HINTS: Record<string, (holdSec: string) => string> = {
  'zh-CN': (hold) => `连续打字 ${hold} 秒触发 Lv.1；升 Lv.2 再需 2 秒、Lv.3 再需 3 秒；停手后保留 ${hold} 秒再淡出`,
  'zh-TW': (hold) => `連續打字 ${hold} 秒觸發 Lv.1；升 Lv.2 再需 2 秒、Lv.3 再需 3 秒；停手後保留 ${hold} 秒再淡出`,
  'en-US': (hold) => `Keep typing for ${hold}s to trigger Lv.1; Lv.2 needs 2s more and Lv.3 3s more; after stopping it stays ${hold}s, then fades`,
};

const wholeSeconds = (v: number): string => (Number.isInteger(v) ? String(v) : v.toFixed(1));

export function angerPlateHint(
  key: AngerPlateHintKey,
  locale: string = getActiveLocale(),
  holdSec?: number,
): string {
  if (key === 'hold') {
    const hold = Number.isFinite(holdSec) ? (holdSec as number) : 3;
    return (pickValue(ANGER_PLATE_HOLD_HINTS, locale) ?? ANGER_PLATE_HOLD_HINTS['en-US'])(wholeSeconds(hold));
  }
  return (pickValue(ANGER_PLATE_HINTS, locale) ?? {})[key] ?? ANGER_PLATE_HINTS['en-US'][key] ?? '';
}

const ANGER_PLATE_CLAMPED_HINTS: Record<string, (shown: string, requested: string) => string> = {
  'zh-CN': (s, r) => `当前窗口最多显示到 ${s}（你设的是 ${r}，已自动缩小）`,
  'zh-TW': (s, r) => `目前視窗最多顯示到 ${s}（你設的是 ${r}，已自動縮小）`,
  'en-US': (s, r) => `This window shows it at ${s} at most; you set ${r}, so it is scaled down`,
};

const fmtScale = (n: number): string => n.toFixed(2).replace(/(\.\d)0$/, '$1');

export function angerPlateClampedHint(shown: number, requested: number, locale: string = getActiveLocale()): string {
  return (pickValue(ANGER_PLATE_CLAMPED_HINTS, locale) ?? ANGER_PLATE_CLAMPED_HINTS['en-US'])(fmtScale(shown), fmtScale(requested));
}

export type AngerPlateEditorLabelKey =
  | 'contentTitle' | 'contentColors' | 'add' | 'remove' | 'save' | 'restore' | 'dirty' | 'saved'
  | 'colorFill' | 'colorEdge' | 'colorHardEdge' | 'colorGlow' | 'colorExtrudeFrom' | 'colorExtrudeTo';

const ANGER_PLATE_EDITOR_LABELS: Record<string, Record<AngerPlateEditorLabelKey, string>> = {
  'zh-CN': { contentTitle: '文字与颜色', contentColors: '颜色', add: '添加一句', remove: '删除此句', save: '保存字牌内容', restore: '还原默认文字与颜色', dirty: '未保存的修改', saved: '已保存', colorFill: '填充', colorEdge: '深描边', colorHardEdge: '硬边', colorGlow: '外圈', colorExtrudeFrom: '挤出起', colorExtrudeTo: '挤出终' },
  'zh-TW': { contentTitle: '文字與顏色', contentColors: '顏色', add: '新增一句', remove: '刪除此句', save: '儲存字牌內容', restore: '還原預設文字與顏色', dirty: '未儲存的修改', saved: '已儲存', colorFill: '填充', colorEdge: '深描邊', colorHardEdge: '硬邊', colorGlow: '外圈', colorExtrudeFrom: '擠出起', colorExtrudeTo: '擠出終' },
  'en-US': { contentTitle: 'Text & colours', contentColors: 'Colours', add: 'Add line', remove: 'Remove', save: 'Save plate text', restore: 'Restore default text & colours', dirty: 'Unsaved changes', saved: 'Saved', colorFill: 'Fill', colorEdge: 'Outline', colorHardEdge: 'Hard edge', colorGlow: 'Rim', colorExtrudeFrom: 'Extrude from', colorExtrudeTo: 'Extrude to' },
  'ja-JP': { contentTitle: '文字と色', contentColors: '色', add: '一行追加', remove: 'この行を削除', save: '看板の内容を保存', restore: '既定の文字と色に戻す', dirty: '未保存の変更', saved: '保存しました', colorFill: '塗り', colorEdge: '輪郭', colorHardEdge: 'ハードエッジ', colorGlow: '外側の光', colorExtrudeFrom: '押し出し開始', colorExtrudeTo: '押し出し終了' },
  'ko-KR': { contentTitle: '텍스트와 색상', contentColors: '색상', add: '한 줄 추가', remove: '이 줄 삭제', save: '간판 내용 저장', restore: '기본값 복원', dirty: '저장되지 않은 변경', saved: '저장됨', colorFill: '채우기', colorEdge: '외곽선', colorHardEdge: '단단한 테두리', colorGlow: '외곽 광', colorExtrudeFrom: '돌출 시작', colorExtrudeTo: '돌출 끝' },
  'de-DE': { contentTitle: 'Text & Farben', contentColors: 'Farben', add: 'Zeile hinzufügen', remove: 'Entfernen', save: 'Schildinhalt speichern', restore: 'Standard wiederherstellen', dirty: 'Ungespeicherte Änderungen', saved: 'Gespeichert', colorFill: 'Füllung', colorEdge: 'Kontur', colorHardEdge: 'Harte Kante', colorGlow: 'Außenring', colorExtrudeFrom: 'Extrusion von', colorExtrudeTo: 'Extrusion bis' },
  'es-ES': { contentTitle: 'Texto y colores', contentColors: 'Colores', add: 'Añadir línea', remove: 'Quitar', save: 'Guardar contenido', restore: 'Restaurar valores', dirty: 'Cambios sin guardar', saved: 'Guardado', colorFill: 'Relleno', colorEdge: 'Contorno', colorHardEdge: 'Borde duro', colorGlow: 'Aro exterior', colorExtrudeFrom: 'Extrusión desde', colorExtrudeTo: 'Extrusión hasta' },
  'pt-BR': { contentTitle: 'Texto e cores', contentColors: 'Cores', add: 'Adicionar linha', remove: 'Remover', save: 'Salvar conteúdo', restore: 'Restaurar padrões', dirty: 'Alterações não salvas', saved: 'Salvo', colorFill: 'Preenchimento', colorEdge: 'Contorno', colorHardEdge: 'Borda dura', colorGlow: 'Aro externo', colorExtrudeFrom: 'Extrusão de', colorExtrudeTo: 'Extrusão até' },
  'ru-RU': { contentTitle: 'Текст и цвета', contentColors: 'Цвета', add: 'Добавить строку', remove: 'Удалить', save: 'Сохранить содержимое', restore: 'Восстановить по умолчанию', dirty: 'Несохранённые изменения', saved: 'Сохранено', colorFill: 'Заливка', colorEdge: 'Обводка', colorHardEdge: 'Жёсткий край', colorGlow: 'Внешнее свечение', colorExtrudeFrom: 'Выдавливание от', colorExtrudeTo: 'Выдавливание до' },
};

export function angerPlateEditorLabel(key: AngerPlateEditorLabelKey, locale: string = getActiveLocale()): string {
  return pickValue(ANGER_PLATE_EDITOR_LABELS, locale)[key] ?? ANGER_PLATE_EDITOR_LABELS['en-US'][key];
}

const ANGER_PLATE_LOCALE_NAMES: Record<string, string> = { 'zh-CN': '中文', 'zh-TW': '繁體中文', 'ja-JP': '日本語', 'en-US': 'English' };
export function angerPlateLocaleName(tag: string): string { return ANGER_PLATE_LOCALE_NAMES[tag] ?? tag; }

const ANGER_PLATE_EDITOR_SOURCE: Record<string, (locale: string, from: string | null) => string> = {
  'zh-CN': (l, f) => (f ? `正在编辑 ${l}，初始取自 ${angerPlateLocaleName(f)}` : `正在编辑 ${l}`),
  'zh-TW': (l, f) => (f ? `正在編輯 ${l}，初始取自 ${angerPlateLocaleName(f)}` : `正在編輯 ${l}`),
  'en-US': (l, f) => (f ? `Editing ${l} (initially ${angerPlateLocaleName(f)})` : `Editing ${l}`),
};

export function angerPlateEditorSource(locale: string, from: string | null, active: string = getActiveLocale()): string {
  return (pickValue(ANGER_PLATE_EDITOR_SOURCE, active) ?? ANGER_PLATE_EDITOR_SOURCE['en-US'])(locale, from);
}

const ANGER_PLATE_EDITOR_SENTENCES: Record<string, {
  line: (n: number) => string; empty: (n: number) => string; tooLong: (n: number) => string;
  control: (n: number) => string; count: (n: number) => string; color: (n: number, field: string) => string;
  saveFailed: string; restoreConfirm: string;
}> = {
  'zh-CN': {
    line: (n) => `第 ${n} 句`, empty: (n) => `第 ${n} 句不能为空`, tooLong: (n) => `第 ${n} 句超过 16 个字符，请缩短`,
    control: (n) => `第 ${n} 句不能包含换行或控制字符`, count: (n) => `句数必须在 3–8 之间（当前 ${n} 句）`,
    color: (n, f) => `第 ${n} 句的「${f}」不是合法的 #RRGGBB 颜色`, saveFailed: '保存失败，草稿还在',
    restoreConfirm: '所有语言的文字与颜色都会恢复默认；开关、尺寸、强度、持续不变。继续？',
  },
  'zh-TW': {
    line: (n) => `第 ${n} 句`, empty: (n) => `第 ${n} 句不能為空`, tooLong: (n) => `第 ${n} 句超過 16 個字元，請縮短`,
    control: (n) => `第 ${n} 句不能包含換行或控制字元`, count: (n) => `句數必須在 3–8 之間（目前 ${n} 句）`,
    color: (n, f) => `第 ${n} 句的「${f}」不是合法的 #RRGGBB 顏色`, saveFailed: '儲存失敗，草稿還在',
    restoreConfirm: '所有語言的文字與顏色都會恢復預設；開關、尺寸、強度、持續不變。繼續？',
  },
  'en-US': {
    line: (n) => `Line ${n}`, empty: (n) => `Line ${n} cannot be empty`, tooLong: (n) => `Line ${n} is longer than 16 characters`,
    control: (n) => `Line ${n} cannot contain line breaks or control characters`, count: (n) => `The plate needs 3–8 lines (currently ${n})`,
    color: (n, f) => `Line ${n}: “${f}” is not a #RRGGBB colour`, saveFailed: 'Save failed; your draft is still here',
    restoreConfirm: 'Every language will go back to its default text and colours. The switch, size, intensity and hold stay as they are. Continue?',
  },
};

const editorSentence = (locale: string) => pickValue(ANGER_PLATE_EDITOR_SENTENCES, locale) ?? ANGER_PLATE_EDITOR_SENTENCES['en-US'];

export function angerPlateEditorLine(line: number, locale: string = getActiveLocale()): string { return editorSentence(locale).line(line); }
export function angerPlateEditorTextError(reason: 'empty' | 'too-long' | 'control', line: number, locale: string = getActiveLocale()): string {
  const s = editorSentence(locale);
  return reason === 'empty' ? s.empty(line) : reason === 'too-long' ? s.tooLong(line) : s.control(line);
}
export function angerPlateEditorColorError(line: number, field: string, locale: string = getActiveLocale()): string { return editorSentence(locale).color(line, field); }
export function angerPlateEditorCountError(count: number, locale: string = getActiveLocale()): string { return editorSentence(locale).count(count); }
export function angerPlateEditorSaved(locale: string = getActiveLocale()): string { return angerPlateEditorLabel('saved', locale); }
export function angerPlateEditorSaveFailed(locale: string = getActiveLocale()): string { return editorSentence(locale).saveFailed; }
export function angerPlateEditorRestoreConfirm(locale: string = getActiveLocale()): string { return editorSentence(locale).restoreConfirm; }

const ANGER_PLATE_EDITOR_SAVED_IN_FLIGHT: Record<string, string> = {
  'zh-CN': '已保存；保存期间的修改仍未保存', 'zh-TW': '已儲存；儲存期間的修改仍未儲存', 'en-US': 'Saved; edits made during the save are still unsaved',
};
export function angerPlateEditorSavedInFlight(locale: string = getActiveLocale()): string { return pickValue(ANGER_PLATE_EDITOR_SAVED_IN_FLIGHT, locale); }

export const ANGER_PLATE_PRESET_NAMES: readonly string[] = ['素白紫焰', '赤红烈炎', '流金炽光', '翠绿疾风', '冰蓝雷击'];
export function angerPlateEditorPresetLabel(index: number): string { return ANGER_PLATE_PRESET_NAMES[index] ?? `样式 ${index + 1}`; }

const ANGER_PLATE_EDITOR_CUSTOM_LABEL: Record<string, string> = { 'zh-CN': '自定义', 'zh-TW': '自訂', 'en-US': 'Custom' };
export function angerPlateEditorCustomLabel(locale: string = getActiveLocale()): string { return pickValue(ANGER_PLATE_EDITOR_CUSTOM_LABEL, locale); }

const ANGER_PLATE_EDITOR_CONFIRM_RESTORE: Record<string, string> = { 'zh-CN': '确认还原?', 'zh-TW': '確認還原?', 'en-US': 'Confirm restore?' };
export function angerPlateEditorConfirmRestore(locale: string = getActiveLocale()): string { return pickValue(ANGER_PLATE_EDITOR_CONFIRM_RESTORE, locale); }

const ANGER_PLATE_EDITOR_CONFIRM_RESTORE_HINT: Record<string, string> = {
  'zh-CN': '3 秒内再点一次 ↺ 才会还原默认文字与颜色', 'zh-TW': '3 秒內再點一次 ↺ 才會還原預設文字與顏色', 'en-US': 'Click ↺ again within 3 seconds to restore the default text and colours',
};
export function angerPlateEditorConfirmRestoreHint(locale: string = getActiveLocale()): string { return pickValue(ANGER_PLATE_EDITOR_CONFIRM_RESTORE_HINT, locale); }

export interface OrcaBridgeMenuCopy {
  focusLabel: string; connected: string; unavailable: string; noFocus: string;
  scopes: { focused: string; all: string };
  restartTitle: string; restartBody: string; reloadTitle: string; reloadBody: string;
  unloadedTitle: string; unloadedBody: string; cliMissingTitle: string; cliMissingBody: string;
  errorTitle: string; errorBody: string; switchLabel: string; switchBusy: string;
  switchFailedTitle: string; switchFailedBody: string; notLoadedTitle: string; notLoadedBody: string;
  copyButton: string; copiedCheck: string; installButton: string; installConfirmTitle: string;
  installConfirmBody: string; installConfirmAction: string; installWorking: string;
  installFailedTitle: string; installFailedBody: string;
  permissions: { agent: string; workspace: string; settings: string };
}

const ORCA_BRIDGE_MENU_COPY: Record<string, Omit<OrcaBridgeMenuCopy, 'copyButton'>> = {
  'zh-CN': {
    focusLabel: '聚焦的工作区', connected: '已连接', unavailable: '不可用', noFocus: '尚未报告', scopes: { focused: '聚焦的工作区', all: '全部工作区' },
    restartTitle: '需要重启猫', restartBody: '装机副本过旧；猫会在下次启动时刷新它。',
    reloadTitle: '需要重新连接', reloadBody: '装机副本已更新，但 Orca 中仍在运行旧版连接。',
    unloadedTitle: '插件未运行', unloadedBody: '插件已登记但未运行；请先在 Orca 中批准或启用，这不等于完全未加载。',
    cliMissingTitle: '找不到 orca 命令', cliMissingBody: '请确认 Orca 已安装且 CLI 可用。',
    errorTitle: '读取连接状态失败', errorBody: '未能读取连接状态，请稍后重试。',
    switchLabel: '气泡范围', switchBusy: '正在切换…', switchFailedTitle: '切换失败', switchFailedBody: '范围保持原值，请重试。',
    notLoadedTitle: '完全未加载', notLoadedBody: '两个只读查询都未找到连接；只有这种情况可以安装。', copiedCheck: '已复制检查命令',
    installButton: '安装 Orca 连接', installConfirmTitle: '再次点击，确认安装 Orca 连接',
    installConfirmBody: '将授予下列权限；第一次点击没有执行任何命令，第二次点击前还会重新检查是否已加载。',
    installConfirmAction: '确认并安装', installWorking: '正在复核并安装…',
    installFailedTitle: '安装失败', installFailedBody: '未执行重复批准；范围与连接状态保持原样，请重试。',
    permissions: { agent: '读取 agent 状态', workspace: '读取工作区信息', settings: '读写插件自己的设置' },
  },
  'zh-TW': {
    focusLabel: '聚焦的工作區', connected: '已連接', unavailable: '不可用', noFocus: '尚未回報', scopes: { focused: '聚焦的工作區', all: '全部工作區' },
    restartTitle: '需要重新啟動貓', restartBody: '裝機副本過舊；貓會在下次啟動時刷新它。',
    reloadTitle: '需要重新連接', reloadBody: '裝機副本已更新，但 Orca 中仍在執行舊版連接。',
    unloadedTitle: '插件未執行', unloadedBody: '插件已登記但未執行；請先在 Orca 中批准或啟用，這不等於完全未載入。',
    cliMissingTitle: '找不到 orca 命令', cliMissingBody: '請確認 Orca 已安裝且 CLI 可用。',
    errorTitle: '讀取連接狀態失敗', errorBody: '未能讀取連接狀態，請稍后重試。',
    switchLabel: '氣泡範圍', switchBusy: '正在切換…', switchFailedTitle: '切換失敗', switchFailedBody: '範圍保持原值，請重試。',
    notLoadedTitle: '完全未載入', notLoadedBody: '兩個唯讀查詢都未找到連接；只有這種情況可以安裝。', copiedCheck: '已複製檢查命令',
    installButton: '安裝 Orca 連接', installConfirmTitle: '再次點擊，確認安裝 Orca 連接',
    installConfirmBody: '將授予下列權限；第一次點擊沒有執行任何命令，第二次點擊前還會重新檢查是否已載入。',
    installConfirmAction: '確認並安裝', installWorking: '正在複核並安裝…',
    installFailedTitle: '安裝失敗', installFailedBody: '未執行重複批准；範圍與連接狀態保持原樣，請重試。',
    permissions: { agent: '讀取 agent 狀態', workspace: '讀取工作區資訊', settings: '讀寫插件自己的設定' },
  },
  'en-US': {
    focusLabel: 'Focused workspace', connected: 'Connected', unavailable: 'Unavailable', noFocus: 'Not reported yet', scopes: { focused: 'Focused workspace', all: 'All workspaces' },
    restartTitle: 'Restart KuroCat', restartBody: 'The installed copy is old; KuroCat refreshes it on its next start.',
    reloadTitle: 'Reload the Orca connection', reloadBody: 'The installed copy is current, but Orca is still running an older connection.',
    unloadedTitle: 'Plugin is not running', unloadedBody: 'The plugin is registered but not running; approve or enable it in Orca first. This is not proven unloaded.',
    cliMissingTitle: 'The orca command was not found', cliMissingBody: 'Check that Orca is installed and its CLI is available.',
    errorTitle: 'Could not read connection status', errorBody: 'The connection status could not be read; try again shortly.',
    switchLabel: 'Bubble scope', switchBusy: 'Switching…', switchFailedTitle: 'Could not switch scope', switchFailedBody: 'The scope is unchanged; try again.',
    notLoadedTitle: 'Completely unloaded', notLoadedBody: 'Both read-only queries found no connection; only this state may be installed.', copiedCheck: 'Check commands copied',
    installButton: 'Install Orca connection', installConfirmTitle: 'Click again to install the Orca connection',
    installConfirmBody: 'These permissions are granted. The first click ran no command; the second checks again that the connection is still unloaded.',
    installConfirmAction: 'Confirm and install', installWorking: 'Rechecking and installing…',
    installFailedTitle: 'Installation failed', installFailedBody: 'No repeated approval was attempted; the previous connection state is unchanged. Try again.',
    permissions: { agent: 'Read agent status', workspace: 'Read workspace information', settings: 'Read and write the plugin’s own settings' },
  },
};

const ORCA_BRIDGE_COPY_BUTTON: Record<string, string> = {
  'zh-CN': '复制给agent', 'zh-TW': '複製給agent', 'en-US': 'Copy for agent', 'ja-JP': 'agentにコピー', 'ko-KR': 'agent에 복사',
  'de-DE': 'Für Agent kopieren', 'es-ES': 'Copiar para el agente', 'pt-BR': 'Copiar para o agente', 'ru-RU': 'Копировать агенту', 'ar-EG': 'نسخ إلى الوكيل',
};

export function orcaBridgeMenuCopy(locale: string = getActiveLocale()): OrcaBridgeMenuCopy {
  return { ...pickValue(ORCA_BRIDGE_MENU_COPY, locale), copyButton: pickValue(ORCA_BRIDGE_COPY_BUTTON, locale) };
}

export interface HermesChatMenuCopy {
  title: string; open: string; refresh: string; tip: string;
  states: { unsupported: string; cliMissing: string; idle: string; connecting: string; ready: string; busy: string; offline: string; error: string };
  toolLabel: string; hermesTool: string; orcaTool: string; botLabel: string; chatLabel: string; openInOrca: string; paused: string; noBots: string; noChats: string;
  identityLabel: string; generalIdentity: string; customIdentity: string; customPlaceholder: string; apply: string;
  profileLabel: string; profileDefault: string; hideOnBlur: string;
  hotkeyLabel: string; hotkeyPlaceholder: string; hotkeyApply: string;
  cliMissingBody: string; askOffBody: string; unsupportedBody: string; busyBody: string;
  failedTitle: string;
}

const HERMES_CHAT_MENU_COPY: Record<string, HermesChatMenuCopy> = {
  'zh-CN': {
    title: '桌宠总管对话框', open: '打开对话框', refresh: '刷新', tip: '支持全局快捷键或双击小猫头部唤起/收起；对话历史会自动保留。',
    states: { unsupported: '仅 macOS', cliMissing: '未找到 hermes', idle: '待机', connecting: '连接中…', ready: '已就绪', busy: '回复中…', offline: '未连接', error: '出错了' },
    toolLabel: '工具', hermesTool: 'Hermes', orcaTool: 'Orca', botLabel: 'Orca Bot', chatLabel: '已有会话', openInOrca: '在 Orca 打开当前会话', paused: '已暂停', noBots: '未发现 Orca Bot', noChats: '没有未关闭会话',
    identityLabel: '身份', generalIdentity: '通用助手', customIdentity: '自定义目录…', customPlaceholder: '~/orca/workspaces/某项目', apply: '应用',
    profileLabel: 'Hermes Profile', profileDefault: 'default', hideOnBlur: '失焦时自动收起',
    hotkeyLabel: '全局快捷键', hotkeyPlaceholder: 'Alt+Shift+K（留空禁用）', hotkeyApply: '保存',
    cliMissingBody: '没有找到 hermes 命令，请先安装 Hermes Agent。', askOffBody: '桌宠确认气泡已关闭：Hermes 的高危操作会被一律拒绝。',
    unsupportedBody: '这个对话框目前只在 macOS 上提供。', busyBody: 'Hermes 正在回复，结束后才能切换身份或 Profile。',
    failedTitle: '设置没有保存',
  },
  'zh-TW': {
    title: '桌寵總管對話框', open: '開啟對話框', refresh: '重新整理', tip: '支援全域快捷鍵或雙擊小貓頭部喚起/收起；對話歷史會自動保留。',
    states: { unsupported: '僅 macOS', cliMissing: '找不到 hermes', idle: '待機', connecting: '連線中…', ready: '已就緒', busy: '回覆中…', offline: '未連線', error: '發生錯誤' },
    toolLabel: '工具', hermesTool: 'Hermes', orcaTool: 'Orca', botLabel: 'Orca Bot', chatLabel: '既有會話', openInOrca: '在 Orca 開啟目前會話', paused: '已暫停', noBots: '找不到 Orca Bot', noChats: '沒有未關閉會話',
    identityLabel: '身份', generalIdentity: '通用助手', customIdentity: '自訂目錄…', customPlaceholder: '~/orca/workspaces/某專案', apply: '套用',
    profileLabel: 'Hermes Profile', profileDefault: 'default', hideOnBlur: '失去焦點時自動收起',
    hotkeyLabel: '全域快捷鍵', hotkeyPlaceholder: 'Alt+Shift+K（留空停用）', hotkeyApply: '儲存',
    cliMissingBody: '沒有找到 hermes 命令，請先安裝 Hermes Agent。', askOffBody: '桌寵確認氣泡已關閉：Hermes 的高危操作會被一律拒絕。',
    unsupportedBody: '這個對話框目前只在 macOS 上提供。', busyBody: 'Hermes 正在回覆，結束後才能切換身份或 Profile。',
    failedTitle: '設定沒有儲存',
  },
  'en-US': {
    title: 'Desktop manager chat', open: 'Open the chat', refresh: 'Refresh', tip: 'Use the global hotkey or double-click the cat\'s head to toggle; conversations survive hiding.',
    states: { unsupported: 'macOS only', cliMissing: 'hermes not found', idle: 'Idle', connecting: 'Connecting…', ready: 'Ready', busy: 'Replying…', offline: 'Not connected', error: 'Error' },
    toolLabel: 'Tool', hermesTool: 'Hermes', orcaTool: 'Orca', botLabel: 'Orca Bot', chatLabel: 'Existing chat', openInOrca: 'Open current chat in Orca', paused: 'Paused', noBots: 'No Orca Bots found', noChats: 'No open chats',
    identityLabel: 'Identity', generalIdentity: 'General assistant', customIdentity: 'Custom folder…', customPlaceholder: '~/orca/workspaces/project', apply: 'Apply',
    profileLabel: 'Hermes profile', profileDefault: 'default', hideOnBlur: 'Hide when focus leaves',
    hotkeyLabel: 'Global hotkey', hotkeyPlaceholder: 'Alt+Shift+K (blank disables)', hotkeyApply: 'Save',
    cliMissingBody: 'The hermes command was not found. Install Hermes Agent first.', askOffBody: 'The desktop confirmation bubble is off, so every risky Hermes step is denied.',
    unsupportedBody: 'This chat window is available on macOS only.', busyBody: 'Hermes is replying. Identity and profile can be switched once it finishes.',
    failedTitle: 'The setting was not saved',
  },
};

export function hermesChatMenuCopy(locale: string = getActiveLocale()): HermesChatMenuCopy {
  return pickValue(HERMES_CHAT_MENU_COPY, locale);
}

const DECISION_TEXT: Record<string, string> = { 'zh-CN': '需要你做决定', 'zh-TW': '需要你做決定', 'en-US': 'You need to make a decision' };
export function decisionText(locale: string = getActiveLocale()): string { return pickValue(DECISION_TEXT, locale); }
