import type { AngerPlateEditorCopy } from './angerPlateEditor';
import {
  angerPlateEditorColorError, angerPlateEditorConfirmRestore, angerPlateEditorConfirmRestoreHint,
  angerPlateEditorCountError, angerPlateEditorCustomLabel, angerPlateEditorLabel,
  angerPlateEditorLine, angerPlateEditorPresetLabel, angerPlateEditorSaveFailed,
  angerPlateEditorSaved, angerPlateEditorSavedInFlight, angerPlateEditorSource,
  angerPlateEditorTextError,
} from './strings';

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
