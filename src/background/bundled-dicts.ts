import { importDict } from '../shared/freq-dict';
import { importPitchDict } from '../shared/pitch';

/**
 * Словари, положенные в само расширение (папка dicts/, команда npm run dicts).
 *
 * Импортируются один раз, сами, при первом запуске фона после сборки: пользователю не
 * нужно ничего выбирать в настройках. Каждый файл помечается как установленный — если
 * его потом удалили в настройках, заново он не появится.
 */

interface BundledDict {
  file: string;
  kind: 'freq' | 'pitch';
}

const DONE_KEY = 'bundledDicts';
let running: Promise<void> | null = null;

export function installBundledDicts(keepAlive: () => () => void): Promise<void> {
  running ??= install(keepAlive).finally(() => {
    running = null;
  });
  return running;
}

async function install(keepAlive: () => () => void): Promise<void> {
  let list: BundledDict[];
  try {
    const response = await fetch(chrome.runtime.getURL('dicts/list.json'));
    if (!response.ok) return;
    list = (await response.json()) as BundledDict[];
  } catch {
    return; // словарей в сборке нет
  }
  const done = ((await chrome.storage.local.get(DONE_KEY))[DONE_KEY] ?? {}) as Record<string, true>;
  const pending = list.filter((dict) => !done[dict.file]);
  if (pending.length === 0) return;

  const release = keepAlive();
  try {
    for (const dict of pending) {
      try {
        const blob = await (await fetch(chrome.runtime.getURL(`dicts/${dict.file}`))).blob();
        if (dict.kind === 'freq') await importDict(blob);
        else await importPitchDict(blob, dict.file);
        done[dict.file] = true;
        await chrome.storage.local.set({ [DONE_KEY]: done });
        console.info(`[Tsumugi] словарь из сборки установлен: ${dict.file}`);
      } catch (error) {
        console.warn(`[Tsumugi] не удалось установить словарь ${dict.file}`, error);
      }
    }
  } finally {
    release();
  }
}
