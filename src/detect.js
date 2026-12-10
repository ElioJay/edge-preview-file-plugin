// Picks a renderer for files whose URL does not identify them, and tells text
// from binary. Loaded by the viewer; the content script only matches URLs
// whose extension already names a renderer.
(function () {
  const TPV = (window.TPV = window.TPV || {});

  // Content-Type -> renderer id, used when the URL has no known extension.
  // text/plain is absent on purpose: it does not name a format, so the content
  // is sniffed and TXT is only the fallback.
  const BY_TYPE = [
    [/^(?:application|text)\/json$|^application\/[^/]+\+json$/, 'json'],
    [/^(?:application|text)\/(?:x-)?yaml$/, 'yaml'],
    [/^application\/(?:x-)?toml$/, 'toml'],
    [/^text\/(?:x-)?markdown$/, 'markdown'],
    [/^(?:application|text)\/(?:x-sh|x-shellscript)$/, 'shell'],
    [/^text\/(?:x-)?log$/, 'log'],
  ];

  function parses(text) {
    try {
      JSON.parse(text);
      return true;
    } catch {
      return false;
    }
  }

  // Only formats with a cheap, reliable test are sniffed. YAML, TOML and
  // Markdown accept almost any text, so guessing them would mislabel plain
  // text. The 1 MB guard matches the size at which unknown types are taken
  // over; anything bigger is not sniffed.
  function fromText(text) {
    if (text.length > 1024 * 1024) return null;
    if (/^\s*[\[{]/.test(text) && parses(text)) {
      return TPV.registry.getById('json');
    }
    const lines = text.split('\n').filter((line) => line.trim());
    if (
      lines.length > 1 &&
      lines.every((line) => /^\s*[\[{]/.test(line) && parses(line))
    ) {
      return TPV.registry.getById('jsonl');
    }
    if (/^#!.*\b(?:ba|z)?sh\b/.test(text)) {
      return TPV.registry.getById('shell');
    }
    return null;
  }

  function fromContentType(contentType) {
    const mime = (contentType || '').split(';')[0].trim().toLowerCase();
    if (!mime) return null;
    for (const [pattern, id] of BY_TYPE) {
      if (pattern.test(mime)) return TPV.registry.getById(id);
    }
    return null;
  }

  // NUL bytes or a high share of control characters mean the bytes are not
  // text. High-bit bytes are not counted: they are ordinary UTF-8 / GBK.
  function isBinary(bytes) {
    const length = Math.min(bytes.length, 8192);
    let control = 0;
    for (let i = 0; i < length; i++) {
      const byte = bytes[i];
      if (byte === 0) return true;
      if (byte < 32 ? byte !== 9 && byte !== 10 && byte !== 13 : byte === 127) {
        control++;
      }
    }
    return length > 0 && control / length > 0.1;
  }

  TPV.detect = { fromContentType, fromText, isBinary };
})();
