/**
 * Стрелки ← → по субтитрам: какое нажатие — перемотка, а какое нужно странице.
 *
 * Сама перемотка — в caption-lines.ts: там известно, какие строки сейчас на экране.
 */

/** Где стрелки уже заняты: громкость, меню плеера, вкладки, списки, ползунки. */
const BUSY =
  '.ytp-volume-panel, .ytp-settings-menu, .ytp-popup, [role="menu"], [role="listbox"], [role="tablist"], [role="radiogroup"], ' +
  '[role="combobox"], [role="textbox"], [role="grid"], [role="slider"]:not(.ytp-progress-bar)';

/** -1 — к прошлой строке, 1 — к следующей, 0 — нажатие не наше. */
/** Печатают в поле: сочетания с буквами там не наши. */
export function isTyping(event: KeyboardEvent): boolean {
  const target = event.composedPath()[0];
  return target instanceof HTMLElement && (target.isContentEditable || target.matches('input:not([type=range], [type=checkbox], [type=radio], [type=button]), textarea'));
}

export function arrowStep(event: KeyboardEvent): -1 | 0 | 1 {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return 0;
  if (event.altKey || event.ctrlKey || event.shiftKey || event.metaKey || event.isComposing || event.defaultPrevented) return 0;
  // Путь, а не target: поле ввода может лежать внутри Shadow DOM.
  const target = event.composedPath()[0];
  if (target instanceof HTMLElement) {
    if (target.isContentEditable || target.matches('input, textarea, select') || target.closest(BUSY)) return 0;
  }
  return event.key === 'ArrowLeft' ? -1 : 1;
}
