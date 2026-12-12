/**
 * LOCAL FORK — the anger plate editor's copy bundle (round 46).
 *
 * This used to be a ~20-line function in `src/menuMain.ts` that closed over nine `strings.ts`
 * functions. It is pure composition and owns no menu state, so it belongs here: the upstream hot
 * file keeps one import and one `copy:` argument, and a change to the editor's copy never touches
 * `menuMain.ts`.
 *
 * `angerPlateEditor.ts` deliberately does not import `strings.ts` itself — its pure half and its
 * controller run in Node tests, and `strings.ts` pulls the locale catalogs. This module is the
 * bridge, imported only by the menu window through `src/local/index.ts`.
 */

import type { AngerPlateEditorCopy } from './angerPlateEditor';
import {
  angerPlateEditorColorError,
  angerPlateEditorConfirmRestore,
  angerPlateEditorConfirmRestoreHint,
  angerPlateEditorCountError,
  angerPlateEditorCustomLabel,
  angerPlateEditorLabel,
  angerPlateEditorLine,
  angerPlateEditorPresetLabel,
  angerPlateEditorSaveFailed,
  angerPlateEditorSaved,
  angerPlateEditorSavedInFlight,
  angerPlateEditorSource,
  angerPlateEditorTextError,
} from './strings';

/** The editor's copy, resolved per call so the menu's active locale is always the one in force. */
export const ANGER_PLATE_EDITOR_COPY: AngerPlateEditorCopy = {
  label: (key) => angerPlateEditorLabel(key),
  source: (locale, from) => angerPlateEditorSource(locale, from),
  lineLabel: (line) => angerPlateEditorLine(line),
  customLabel: () => angerPlateEditorCustomLabel(),
  presetLabel: (index) => angerPlateEditorPresetLabel(index),
  textError: (reason, line) => angerPlateEditorTextError(reason, line),
  colorError: (line, fieldLabel) => angerPlateEditorColorError(line, fieldLabel),
  countError: (count) => angerPlateEditorCountError(count),
  saved: () => angerPlateEditorSaved(),
  savedInFlight: () => angerPlateEditorSavedInFlight(),
  saveFailed: () => angerPlateEditorSaveFailed(),
  confirmRestore: () => angerPlateEditorConfirmRestore(),
  confirmRestoreHint: () => angerPlateEditorConfirmRestoreHint(),
};
