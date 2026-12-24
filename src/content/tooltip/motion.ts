/**
 * Переходы окна между видами.
 *
 * Весь смысл здесь в том, чтобы окно воспринималось одним предметом, который меняет
 * форму, а не двумя картинками, подменившими друг друга. Отсюда два приёма:
 *
 * - коробка панели доезжает до нового размера сама (`morphBox`), а не перескакивает;
 * - выделенное слово перелетает из предложения в заголовок компактной карточки и
 *   обратно (`flyFrom`) — это один и тот же текст, и глазу видно, что он один и тот же.
 *
 * Оба приёма построены на FLIP: элемент уже стоит на новом месте, мы лишь показываем
 * его в старом и отпускаем. Поэтому вёрстка остаётся честной, а анимация ничего не
 * ломает — её можно оборвать в любой момент, и всё окажется там, где должно.
 */

/** Плавное торможение без отскока: основной ход для содержимого. */
export const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';

/**
 * Лёгкий перелёт за цель и возврат. Коробка от этого «оседает», как настоящий
 * предмет с весом; на расстояниях в сотню пикселей разница с обычным торможением
 * заметна сразу.
 */
export const EASE_SPRING = 'cubic-bezier(0.34, 1.24, 0.64, 1)';

/** Разгон на уход: то, что исчезает, тормозить не должно. */
export const EASE_IN = 'cubic-bezier(0.4, 0, 1, 1)';

/** Длительности одного перехода, мс. */
export const TIMING = {
  /** Уход старого содержимого. */
  out: 90,
  /** Морфинг коробки. */
  box: 400,
  /** Появление нового содержимого. */
  in: 320,
  /** Перелёт общего слова. */
  fly: 440,
  /** Задержка между соседними строками карточки. */
  stagger: 45,
} as const;

export function reducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Геометрия панели вместе со скруглением: форма меняется вместе с размером. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: string;
}

export function boxOf(element: HTMLElement): Box {
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    radius: getComputedStyle(element).borderRadius,
  };
}

/**
 * Положение текста вместе с его кеглем.
 *
 * Для перелёта слова важен именно кегль, а не ширина рамки: один и тот же текст
 * в предложении и в карточке набран разным размером, и масштаб, посчитанный по
 * ширине, врал бы на каждом переносе строки.
 */
export interface Mark {
  left: number;
  top: number;
  size: number;
}

export function markOf(element: Element): Mark {
  const rect = element.getBoundingClientRect();
  const size = Number.parseFloat(getComputedStyle(element).fontSize);
  return { left: rect.left, top: rect.top, size: Number.isFinite(size) ? size : 16 };
}

/**
 * Морфинг коробки из прошлой геометрии в текущую.
 *
 * Панель к этому моменту уже переставлена и пересчитана, поэтому `fill: 'none'`:
 * по окончании анимации элемент остаётся ровно там, куда его поставила вёрстка,
 * и никакие значения за собой не тянет.
 */
export function morphBox(panel: HTMLElement, from: Box, duration = TIMING.box): Animation | null {
  const to = boxOf(panel);
  const moved =
    Math.abs(from.left - to.left) > 0.5 ||
    Math.abs(from.top - to.top) > 0.5 ||
    Math.abs(from.width - to.width) > 0.5 ||
    Math.abs(from.height - to.height) > 0.5;
  if (!moved) return null;

  return panel.animate(
    [
      {
        left: `${from.left}px`,
        top: `${from.top}px`,
        width: `${from.width}px`,
        height: `${from.height}px`,
        borderRadius: from.radius,
      },
      {
        left: `${to.left}px`,
        top: `${to.top}px`,
        width: `${to.width}px`,
        height: `${to.height}px`,
        borderRadius: to.radius,
      },
    ],
    { duration, easing: EASE_SPRING, fill: 'none' },
  );
}

/**
 * Перелёт элемента из прошлого положения в текущее.
 *
 * Масштаб берётся по кеглю, начало координат — левый верхний угол: тогда translate
 * и scale складываются без поправок и текст не «едет» относительно самого себя.
 */
export function flyFrom(element: HTMLElement, from: Mark, duration = TIMING.fly): Animation | null {
  const to = markOf(element);
  const scale = to.size > 0 ? from.size / to.size : 1;
  const dx = from.left - to.left;
  const dy = from.top - to.top;

  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(scale)) return null;
  // Слово и так на месте — лишняя анимация выглядела бы дрожью.
  if (Math.abs(dx) < 1.5 && Math.abs(dy) < 1.5 && Math.abs(scale - 1) < 0.03) return null;

  return element.animate(
    [
      {
        transformOrigin: 'top left',
        transform: `translate(${dx}px, ${dy}px) scale(${scale})`,
        opacity: 0.4,
      },
      { transformOrigin: 'top left', transform: 'none', opacity: 1 },
    ],
    { duration, easing: EASE_OUT, fill: 'none' },
  );
}

/** Уход содержимого: вниз по потоку движения, с разгоном. */
export function fadeOut(element: HTMLElement, duration = TIMING.out): Animation {
  return element.animate(
    [
      { opacity: 1, transform: 'none' },
      { opacity: 0, transform: 'scale(0.97) translateY(-4px)' },
    ],
    { duration, easing: EASE_IN, fill: 'both' },
  );
}

/**
 * Появление строк карточки лесенкой.
 *
 * Разом проявленный блок читается как подмена картинки; строки, набегающие одна за
 * другой с шагом в сорок с небольшим миллисекунд, читаются как сборка карточки.
 */
export function stagger(elements: HTMLElement[], step = TIMING.stagger, duration = TIMING.in): void {
  elements.forEach((element, index) => {
    element.animate(
      [
        { opacity: 0, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration, delay: index * step, easing: EASE_OUT, fill: 'backwards' },
    );
  });
}

/**
 * Ждёт конца анимации, но не дольше срока, и по истечении снимает её.
 *
 * В фоновой вкладке таймлайн документа стоит: анимация висит в состоянии «играет»
 * с нулевым временем и держит первый кадр — то есть прошлую геометрию окна. Просто
 * перестать её ждать мало, её нужно отменить, иначе вёрстка остаётся подменённой
 * застывшей анимацией до возвращения на вкладку.
 */
export function settled(animation: Animation | null, timeout: number): Promise<void> {
  if (!animation) return Promise.resolve();

  return new Promise<void>((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve();
    };

    void animation.finished.then(finish, finish);
    window.setTimeout(() => {
      if (!done) animation.cancel();
      finish();
    }, timeout);
  });
}

/** Поворот с подскоком для иконки переключателя: кнопка отвечает на нажатие. */
export function spinIcon(element: HTMLElement, back: boolean): void {
  element.animate(
    [
      { transform: `rotate(${back ? 90 : -90}deg) scale(0.6)`, opacity: 0 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: 280, easing: EASE_SPRING, fill: 'none' },
  );
}
