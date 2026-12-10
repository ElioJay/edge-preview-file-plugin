(function () {
  const TPV = window.TPV;
  const app = document.getElementById('app');
  const src = new URLSearchParams(location.search).get('src');

  document.documentElement.classList.add('tpv-active');

  // Same limit as maxBytes in src/renderers/txt.js, used when the URL does not
  // name a renderer and the type is only known after reading the file.
  const FALLBACK_MAX_BYTES = 50 * 1024 * 1024;

  function fileName(url) {
    try {
      const base = new URL(url).pathname.split('/').pop() || 'untitled';
      return decodeURIComponent(base);
    } catch {
      return 'untitled';
    }
  }

  function download(url) {
    chrome.runtime.sendMessage({ type: 'download', url }, () => {
      void chrome.runtime.lastError;
    });
  }

  // Decodes with TPV.decodeText (UTF-8 or GBK) instead of response.text(),
  // which always assumes UTF-8. Stops reading once the body passes maxBytes,
  // so an oversized file is never fully loaded. Content-Length is not
  // trusted: it may be missing or count compressed bytes.
  async function readBytes(response, maxBytes) {
    if (!maxBytes) {
      return new Uint8Array(await response.arrayBuffer());
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        reader.cancel().catch(() => {});
        const error = new Error('file too large');
        error.name = 'TooLargeError';
        throw error;
      }
      chunks.push(value);
    }
    return new Uint8Array(await new Blob(chunks).arrayBuffer());
  }

  function showError(title, detail, url, retry = true) {
    const wrap = TPV.app.el('div', 'tpv-error');
    wrap.appendChild(TPV.app.el('div', 'tpv-error-title', title));
    if (detail) wrap.appendChild(TPV.app.el('div', 'tpv-error-detail', detail));
    if (url) wrap.appendChild(TPV.app.el('code', 'tpv-error-url', url));

    const actions = TPV.app.el('div', 'tpv-error-actions');
    if (retry) {
      const retryButton = TPV.app.el('button', 'tpv-btn', '重试');
      retryButton.type = 'button';
      retryButton.addEventListener('click', () => location.reload());
      actions.appendChild(retryButton);
    }

    if (url) {
      const downloadButton = TPV.app.el('button', 'tpv-btn', '下载原文件');
      downloadButton.type = 'button';
      downloadButton.addEventListener('click', () => download(url));
      actions.appendChild(downloadButton);
    }

    wrap.appendChild(actions);
    app.replaceChildren(wrap);
  }

  if (!src) {
    showError('缺少文件地址', '请从一个 .toml / .yaml / .yml / .json / .jsonl / .txt / .log / .env / .md / .sh 下载链接重新打开预览。');
    return;
  }

  let parsed;
  try {
    parsed = new URL(src);
  } catch {
    showError('文件地址无效', '', src);
    return;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    showError('不支持的地址类型', '预览器只支持 http/https 地址。', src);
    return;
  }

  const name = fileName(src);
  const urlRenderer = TPV.registry.getByUrl(src);
  const maxBytes = urlRenderer ? urlRenderer.maxBytes : FALLBACK_MAX_BYTES;
  document.title = name + ' · Preview Any File';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);

  fetch(src, { credentials: 'include', signal: controller.signal })
    .then((response) => {
      if (!response.ok) {
        throw new Error('HTTP ' + response.status + ' ' + response.statusText);
      }
      const type = (response.headers.get('content-type') || '').toLowerCase();
      return readBytes(response, maxBytes).then((bytes) => ({ bytes, type }));
    })
    .then(({ bytes, type }) => {
      clearTimeout(timer);
      if (TPV.detect.isBinary(bytes)) {
        showError(
          '无法预览该文件',
          '这是二进制文件（如图片、压缩包或可执行文件），查看器只支持文本文件。',
          src,
          false
        );
        return;
      }
      const text = TPV.decodeText(bytes, type);
      const isHtml = type.includes('text/html');
      let renderer = urlRenderer;
      let note = '';
      if (isHtml) {
        renderer = null;
        note = '服务器返回的是 HTML 页面（可能需要登录），已按原文显示。';
      } else if (!renderer) {
        renderer = TPV.detect.fromContentType(type) || TPV.detect.fromText(text);
        if (!renderer) {
          renderer = TPV.registry.getById('txt');
          note = '未能识别文件类型，已按纯文本显示。';
        }
      }
      TPV.app.renderPage({
        text,
        url: src,
        title: name,
        renderer,
        container: app,
        download: true,
        note,
      });
    })
    .catch((error) => {
      clearTimeout(timer);
      if (error && error.name === 'TooLargeError') {
        const limit = Math.round(maxBytes / (1024 * 1024)) + ' MB';
        showError(
          '文件过大',
          '文件超过 ' + limit + '，不在查看器中打开，请下载原文件查看。',
          src
        );
        return;
      }
      const message =
        error && error.name === 'AbortError'
          ? '请求超时（20 秒）。'
          : String((error && error.message) || error);
      showError('无法读取该文件', message, src);
    });
})();
