import type { ProviderId } from '../../types';
import { isRetryable } from './errors';
import { getProviderStream } from './index';
import type { StreamParams } from './types';

export interface FallbackParams extends StreamParams {
  provider: ProviderId;
  /** Сообщить, что дальше отвечает запасная модель, — чтобы подпись в подвале не врала. */
  onFallback?: (model: string) => void;
}

/**
 * Поток с запасной моделью.
 *
 * Квота считается для каждой модели отдельно, поэтому на 429 и сбоях сервиса запасная
 * модель обычно ещё жива. Раньше это умел только разбор, а карточка в компактном
 * режиме на том же 429 просто падала. Переключаемся, только если основная модель не
 * успела напечатать ни символа: склеивать два разных ответа нельзя.
 *
 * @returns модель, которая в итоге ответила
 */
export async function streamWithFallback(params: FallbackParams): Promise<string> {
  const { provider, config, signal, onDelta, onFallback } = params;
  const stream = getProviderStream(provider);
  let received = false;

  const run = (model: string): Promise<void> =>
    stream({
      ...params,
      config: { ...config, model },
      onDelta: (text) => {
        received = true;
        onDelta(text);
      },
    });

  try {
    await run(config.model);
    return config.model;
  } catch (error) {
    const canFallback =
      isRetryable(error) &&
      !received &&
      Boolean(config.fallbackModel) &&
      config.fallbackModel !== config.model &&
      !signal.aborted;
    if (!canFallback) throw error;

    onFallback?.(config.fallbackModel);
    await run(config.fallbackModel);
    return config.fallbackModel;
  }
}
