/*
 * Tsumugi: перехват дорожки субтитров YouTube.
 *
 * Работает в мире самой страницы (world: MAIN), потому что только там видны fetch и
 * XMLHttpRequest плеера. Свой запрос к YouTube не делается: плеер сам загружает всю
 * дорожку субтитров, когда они включены, и сам подписывает запрос токеном, который
 * YouTube теперь требует. Здесь лишь читается копия ответа и передаётся расширению
 * через window.postMessage. Ошибки глушатся: плеер не должен пострадать ни при каких
 * обстоятельствах.
 */
(() => {
  if (window.__tsumugiTimedtext) return;
  window.__tsumugiTimedtext = true;

  const isTrack = (url) => typeof url === 'string' && url.includes('/api/timedtext');
  const send = (url, body) => {
    try {
      if (typeof body === 'string' && body.length > 0) {
        window.postMessage({ source: 'tsumugi-timedtext', url, body }, location.origin);
      }
    } catch {
      /* молча */
    }
  };

  const originalFetch = window.fetch;
  window.fetch = function (input, init) {
    const result = originalFetch.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : input && input.url;
      if (isTrack(url)) {
        result
          .then((response) => response.clone().text())
          .then((body) => send(url, body))
          .catch(() => undefined);
      }
    } catch {
      /* молча */
    }
    return result;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      this.__tsumugiUrl = String(url);
    } catch {
      /* молча */
    }
    return originalOpen.apply(this, arguments);
  };

  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    try {
      if (isTrack(this.__tsumugiUrl)) {
        this.addEventListener('load', () => {
          try {
            const body =
              this.responseType === '' || this.responseType === 'text'
                ? this.responseText
                : typeof this.response === 'string'
                  ? this.response
                  : JSON.stringify(this.response);
            send(this.__tsumugiUrl, body);
          } catch {
            /* молча */
          }
        });
      }
    } catch {
      /* молча */
    }
    return originalSend.apply(this, arguments);
  };
})();
