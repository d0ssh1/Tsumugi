/** Имя порта, по которому идёт стриминг ответа модели. */
export const PORT_NAME = 'jpm-stream';

/** id пункта контекстного меню. */
export const CONTEXT_MENU_ID = 'jpm-explain-selection';

/** id команды из manifest.commands. */
export const EXPLAIN_COMMAND = 'explain-selection';

/**
 * Жив ли контекст расширения.
 *
 * После обновления или перезагрузки расширения старый content script остаётся на
 * уже открытых страницах, но доступ к chrome.* у него отобран: любое обращение
 * бросает «Extension context invalidated», причём синхронно. Проверяем заранее,
 * чтобы не сыпать необработанными исключениями из обработчиков событий.
 */
export function extensionAlive(): boolean {
  try {
    return Boolean(chrome?.runtime?.id);
  } catch {
    return false;
  }
}
