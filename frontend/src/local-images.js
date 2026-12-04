// Resolve Markdown image paths to files on disk and embed them as data URLs.
// The WebView page is served from wails.localhost, so a relative path like
// `doc/shot.png` would otherwise be looked up inside the embedded frontend
// assets instead of next to the opened Markdown file. In a pure web build
// there is no file access, so images are left untouched.

const cache = new Map();       // absolute path -> Promise<dataUrl | null>
const tokens = new WeakMap();  // root element -> latest render token

function hasBinding() {
  return typeof window !== 'undefined'
    && !!window.go && !!window.go.main && !!window.go.main.App
    && typeof window.go.main.App.ReadImage === 'function';
}

function decodePath(src) {
  let s = String(src).trim();
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1);
  // Keep encoded separators/question marks as part of the filename.
  const cut = s.search(/[?#]/);
  if (cut !== -1) s = s.slice(0, cut);
  try { return decodeURIComponent(s); } catch { return s; }
}

function isExternal(src) {
  return /^(?:data|blob):/i.test(src)
    || (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(src) && !/^file:/i.test(src));
}

function toForward(p) {
  return String(p).replace(/\\/g, '/');
}

function dirname(p) {
  const s = toForward(p || '');
  const i = s.lastIndexOf('/');
  return i === -1 ? '' : s.slice(0, i);
}

// Turn a Markdown src (relative, absolute, file://, Windows or UNC) into a
// filesystem path. Relative paths are based on the directory of the document
// currently open in the editor.
export function resolveLocalPath(src, basePath) {
  let raw = decodePath(src);

  if (/^file:/i.test(raw)) {
    const rest = raw.replace(/^file:\/+/i, '');
    raw = /^[a-zA-Z]:/.test(rest) ? rest : '//' + rest;
  } else {
    raw = toForward(raw);
  }

  let prefix = '';
  if (/^[a-zA-Z]:\//.test(raw)) {
    // D:/dir/img.png — already absolute.
  } else if (raw.startsWith('//')) {
    prefix = '//'; // UNC share
    raw = raw.slice(2);
  } else if (raw.startsWith('/')) {
    prefix = '/';
    raw = raw.slice(1);
  } else {
    const dir = basePath ? dirname(basePath) : '';
    raw = (dir ? dir + '/' : '') + raw;
  }

  const parts = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
      else if (!prefix) parts.push('..');
      continue;
    }
    parts.push(part);
  }

  let result = prefix + parts.join('/');
  if (/^[a-zA-Z]:/.test(result) || result.startsWith('//')) {
    result = result.replace(/\//g, '\\');
  }
  return result;
}

function loadDataUrl(absPath) {
  if (!cache.has(absPath)) {
    cache.set(absPath, (async () => {
      try {
        const result = await window.go.main.App.ReadImage(absPath);
        if (!result || !result.data) return null;
        return `data:${result.mime || 'image/png'};base64,${result.data}`;
      } catch (err) {
        console.warn('[local-images] 无法读取图片:', absPath, err);
        return null;
      }
    })());
  }
  return cache.get(absPath);
}

// Replace local <img src> values in `root` with embedded data URLs. Safe to
// call on every render: results are cached and stale async results are ignored.
export async function resolveImagesIn(root, basePath) {
  if (!root || !hasBinding()) return;
  const token = (tokens.get(root) || 0) + 1;
  tokens.set(root, token);

  const images = Array.from(root.querySelectorAll('img[src]'));
  await Promise.all(images.map(async (img) => {
    const src = img.getAttribute('src');
    if (!src || isExternal(src)) return;

    const absPath = resolveLocalPath(src, basePath);
    if (!absPath) return;
    const dataUrl = await loadDataUrl(absPath);

    // A newer render (or tab switch) may have replaced this DOM node.
    if (tokens.get(root) !== token || !img.isConnected) return;
    if (dataUrl) {
      img.src = dataUrl;
      img.dataset.localPath = absPath;
    } else {
      img.dataset.localFailed = '1';
      img.title = `图片加载失败：${absPath}`;
    }
  }));
}
