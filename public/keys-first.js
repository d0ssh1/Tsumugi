// Самый первый слушатель клавиш на странице. Плеер сайта вешает свои при загрузке, а content.js
// приходит позже: стрелку успевали обработать оба, и видео уезжало ещё на 5 секунд. Здесь только
// место в очереди; что делать с нажатием, решает content.js (общий мир расширения, страница его не видит).
(() => {
  const first = { handle: null };
  globalThis.tsumugiKeys = first;
  for (const type of ['keydown', 'keypress', 'keyup']) {
    window.addEventListener(type, (event) => first.handle?.(event), true);
  }
})();
