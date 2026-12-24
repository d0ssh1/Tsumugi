import { clearHistory, formatWhen, loadHistory, removeHistoryEntry } from '../../shared/history';
import { truncate } from '../../shared/japanese';
import type { HistoryEntry } from '../../types';
import { parseAnalysis } from './analysis';
import { AnalysisView } from './analysis-view';

const ICONS = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>',
  remove: '<svg viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="M6 6l12 12"/></svg>',
};

/**
 * История разборов: список сохранённых запросов и просмотр любого из них.
 * Открытие записи ничего не запрашивает у модели — ответ лежит в chrome.storage.local.
 */
export class HistoryPanel {
  private readonly root: HTMLDivElement;
  private entries: HistoryEntry[] = [];

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'jpm-history';
    this.root.innerHTML = '<div class="jpm-history-empty">Загружаем историю…</div>';
    this.root.addEventListener('click', this.onClick);
    void this.reload();
  }

  get element(): HTMLDivElement {
    return this.root;
  }

  private async reload(): Promise<void> {
    this.entries = await loadHistory();
    this.renderList();
  }

  private renderList(): void {
    if (this.entries.length === 0) {
      this.root.innerHTML = `
        <div class="jpm-history-empty">
          История пуста. Каждый новый разбор сохраняется сюда автоматически.
        </div>`;
      return;
    }

    const rows = this.entries
      .map((entry, index) => {
        // В списке показываем перевод предложения: он короче разбора и сразу узнаётся.
        const analysis = parseAnalysis(entry.answer, true);
        const preview =
          analysis.translation || entry.answer.replace(/[#*`>|\-\d.]/g, ' ').replace(/\s+/g, ' ').trim();
        return `
          <button class="jpm-history-row" data-open="${index}">
            <span class="jpm-history-term jpm-jp">${escapeHtml(truncate(entry.selection, 40))}</span>
            <span class="jpm-history-when">${formatWhen(entry.at)}</span>
            <span class="jpm-history-preview">${escapeHtml(truncate(preview, 90))}</span>
            <span class="jpm-history-drop" data-remove="${index}" role="button" title="Удалить из истории">${ICONS.remove}</span>
          </button>`;
      })
      .join('');

    this.root.innerHTML = `
      <div class="jpm-history-list">${rows}</div>
      <div class="jpm-history-actions">
        <span class="jpm-history-count">Записей: ${this.entries.length}</span>
        <button class="jpm-chip" data-clear="1">Очистить историю</button>
      </div>`;
  }

  private renderEntry(entry: HistoryEntry): void {
    this.root.innerHTML = `
      <div class="jpm-history-head">
        <button class="jpm-btn" data-back="1" title="К списку">${ICONS.back}</button>
        <span class="jpm-history-term jpm-jp">${escapeHtml(truncate(entry.selection, 60))}</span>
      </div>
      <div class="jpm-history-meta">${formatWhen(entry.at)} · ${escapeHtml(entry.model)}</div>
      <div data-role="sentence"></div>
      <div data-role="answer"></div>
      ${entry.url ? `<a class="jpm-history-source" href="${escapeHtml(entry.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(truncate(entry.pageTitle || entry.url, 60))}</a>` : ''}`;

    const sentence = this.root.querySelector<HTMLElement>('[data-role="sentence"]');
    const answer = this.root.querySelector<HTMLElement>('[data-role="answer"]');
    if (!sentence || !answer) return;

    // Тот же вид, что и в свежем разборе. Старые записи сохранены обычным текстом —
    // они попадут в prose и покажутся как markdown.
    const view = new AnalysisView(sentence, answer, entry.context || entry.selection, entry.selection);
    view.update(parseAnalysis(entry.answer, true));
  }

  private onClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const remove = target.closest<HTMLElement>('[data-remove]');
    if (remove) {
      event.stopPropagation();
      const entry = this.entries[Number(remove.dataset['remove'])];
      if (entry) {
        void removeHistoryEntry(entry.id).then((rest) => {
          this.entries = rest;
          this.renderList();
        });
      }
      return;
    }

    const open = target.closest<HTMLElement>('[data-open]');
    if (open) {
      const entry = this.entries[Number(open.dataset['open'])];
      if (entry) this.renderEntry(entry);
      return;
    }

    if (target.closest('[data-back]')) {
      this.renderList();
      return;
    }

    if (target.closest('[data-clear]')) {
      void clearHistory().then(() => {
        this.entries = [];
        this.renderList();
      });
    }
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
