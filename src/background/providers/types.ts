import type { ChatMessage, ProviderConfig, Settings } from '../../types';

export interface StreamParams {
  settings: Settings;
  config: ProviderConfig;
  systemPrompt: string;
  /** Диалог целиком: первый разбор + уточняющие вопросы. Всегда начинается с роли user. */
  messages: ChatMessage[];
  signal: AbortSignal;
  /** Вызывается на каждый кусочек текста от модели. */
  onDelta: (text: string) => void;
}

export type StreamFn = (params: StreamParams) => Promise<void>;
