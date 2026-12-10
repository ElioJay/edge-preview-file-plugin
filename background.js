importScripts('src/dotenv-names.js');

const PREVIEW_PATH =
  /\.(?:toml|ya?ml|json[c5l]?|txt|log|env|md|markdown|sh|bash|zsh)$/i;
const SIZE_LIMITED_PATH = /\.(?:txt|log|sh|bash|zsh)$/i;
// Same limit as maxBytes in src/renderers/txt.js, log.js and shell.js.
// Checked here only when the server reports a size; otherwise the viewer
// enforces it while reading.
const MAX_PREVIEW_BYTES = 50 * 1024 * 1024;
// Types the extension does not know are taken over only when the server
// reports at most this size.
const MAX_UNKNOWN_BYTES = 1024 * 1024;
// Binary files keep downloading normally, even when the server labels them
// application/octet-stream. A binary that slips past both this list and the
// Content-Type check is caught by the viewer's byte check instead.
const BINARY_PATH =
  /\.(?:png|jpe?g|gif|webp|bmp|ico|avif|tiff?|psd|mp3|wav|ogg|flac|m4a|aac|mp4|webm|mkv|mov|avi|zip|rar|7z|tar|gz|tgz|bz2|xz|zst|jar|war|pdf|docx?|xlsx?|pptx?|odt|ods|odp|exe|msi|dmg|pkg|deb|rpm|apk|ipa|iso|wasm|class|dll|so|dylib|gpg|pgp|asc|enc|age|aes|woff2?|ttf|otf|eot|sqlite3?|db)$/i;
// URLs the viewer explicitly asked to download; the next onCreated for them
// must not be treated as a preview request.
const allowedDownloads = new Set();

function isHttpPreviewUrl(value) {
  try {
    const url = new URL(value);
    const base = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      (PREVIEW_PATH.test(url.pathname) || TPV.dotenvNames.test(base))
    );
  } catch {
    return false;
  }
}

function isBinaryType(contentType) {
  const mime = (contentType || '').split(';')[0].trim().toLowerCase();
  if (!mime) return false;
  // +json / +xml types are text even under an application/* vendor prefix.
  if (mime.endsWith('+json') || mime.endsWith('+xml')) return false;
  return (
    /^(?:image|audio|video|font)\//.test(mime) ||
    /^application\/(?:pdf|zip|x-zip-compressed|gzip|x-gzip|x-7z-compressed|x-rar-compressed|vnd\.ms-|vnd\.openxmlformats-|vnd\.oasis\.opendocument|wasm|x-executable|x-msdownload|x-msi|x-tar|x-bzip2|x-xz|java-archive|epub\+zip|sqlite3?)/.test(
      mime
    )
  );
}

function allowDownload(url) {
  allowedDownloads.add(url);
  setTimeout(() => allowedDownloads.delete(url), 15000);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'download' || typeof message.url !== 'string') {
    return;
  }
  let parsed;
  try {
    parsed = new URL(message.url);
  } catch {
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;

  allowDownload(message.url);
  chrome.downloads.download({ url: message.url }, (id) => {
    const error = chrome.runtime.lastError;
    if (error) allowedDownloads.delete(message.url);
    sendResponse({ ok: !error, id });
  });
  return true;
});

// Resolves null when the server gives no usable answer in time, so the caller
// falls back to its own size policy.
function probe(url) {
  return fetch(url, {
    method: 'HEAD',
    credentials: 'include',
    signal: AbortSignal.timeout(5000),
  })
    .then((response) => {
      if (!response.ok) return null;
      const raw = response.headers.get('content-length');
      const length = raw === null ? null : Number(raw);
      return {
        length: Number.isFinite(length) ? length : null,
        type: response.headers.get('content-type') || '',
      };
    })
    .catch(() => null);
}

// Holds the download while the server is asked, so a file that is about to be
// previewed is not written to disk. overLimit(info) says the file should have
// been a normal download after all; it is resumed then.
function holdDownload(item, overLimit) {
  chrome.downloads.pause(item.id, () => {
    void chrome.runtime.lastError;
    probe(item.url).then((info) => {
      if (!overLimit(info)) {
        openInViewer(item);
        return;
      }
      chrome.downloads.resume(item.id, () => {
        void chrome.runtime.lastError;
      });
    });
  });
}

// The tab each recent top-level navigation came from. A download item carries
// no tab id; this lets the viewer replace the page the link was clicked on,
// so Back returns to it, instead of opening a new tab. Every navigation is
// remembered because an unknown type can turn out to be a download too.
const navigationTabs = new Map();

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    navigationTabs.set(details.url, details.tabId);
    setTimeout(() => {
      if (navigationTabs.get(details.url) === details.tabId) {
        navigationTabs.delete(details.url);
      }
    }, 30000);
  },
  { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] }
);

// A tab with no page of its own (opened by Ctrl- or middle-click just for
// this link) is closed by the browser once the download starts, so it gets a
// new tab, as does a download whose tab is unknown.
function showViewer(tabId, url) {
  const openNewTab = () => chrome.tabs.create({ url });
  if (tabId === undefined) {
    openNewTab();
    return;
  }
  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError || !tab.url) {
      openNewTab();
      return;
    }
    chrome.tabs.update(tabId, { url }, () => {
      if (chrome.runtime.lastError) openNewTab();
    });
  });
}

function openInViewer(item) {
  const tabId = navigationTabs.get(item.url);
  navigationTabs.delete(item.url);
  chrome.downloads.cancel(item.id, () => {
    void chrome.runtime.lastError;
    Promise.resolve(chrome.downloads.erase({ id: item.id })).catch(() => {});
    showViewer(
      tabId,
      chrome.runtime.getURL('viewer.html') +
        '?src=' +
        encodeURIComponent(item.url)
    );
  });
}

chrome.downloads.onCreated.addListener((item) => {
  // The browser replays its download history through onCreated at startup;
  // those items are already complete or interrupted, never in progress.
  if (item.state !== 'in_progress') return;
  if (allowedDownloads.delete(item.url)) return;
  if (item.byExtensionId) return;

  let url;
  try {
    url = new URL(item.url);
  } catch {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (isHttpPreviewUrl(item.url)) {
    if (!SIZE_LIMITED_PATH.test(url.pathname)) {
      openInViewer(item);
      return;
    }
    // totalBytes is still 0 when a download is created, so hold the download
    // while asking the server. Over the limit it resumes as a normal download;
    // an unknown size falls back to the viewer, which enforces the limit while
    // reading.
    holdDownload(
      item,
      (info) =>
        info !== null &&
        info.length !== null &&
        info.length > MAX_PREVIEW_BYTES
    );
    return;
  }

  // A type the extension does not know: take over only small files that do not
  // look binary, so ordinary downloads keep working. Without a usable size the
  // file resumes as a normal download.
  if (BINARY_PATH.test(url.pathname)) return;
  if (item.mime && isBinaryType(item.mime)) return;
  holdDownload(
    item,
    (info) =>
      info === null ||
      info.length === null ||
      info.length > MAX_UNKNOWN_BYTES ||
      isBinaryType(info.type)
  );
});
