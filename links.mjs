const extension = /\.(?:md|markdown)$/i;
const stem = path => path.replace(extension, '');
const basename = path => path.split('/').at(-1);
const key = path => path.normalize().toLowerCase();
const searchable = path => key(path).normalize('NFD').replace(/\p{M}/gu, '');

// Resolve protocol-relative web links without using the canvas's blob: URL as a base.
export function webUrl(href) {
  const value = href.trim();
  if (!/^(?:https?:)?\/\/[^/\\]/i.test(value)) return null;
  try {
    return new URL(value.startsWith('//') ? 'https:' + value : value).href;
  } catch {
    return null;
  }
}

export function wikiLink(raw) {
  const pipe = raw.indexOf('|');
  const target = (pipe < 0 ? raw : raw.slice(0, pipe)).trim();
  const [path, ...fragment] = target.split('#');
  const title = [stem(basename(path)), ...fragment].filter(Boolean).join(' > ');
  const label = (pipe < 0 ? '' : raw.slice(pipe + 1).trim()) || title;
  if (!label || !target || /[\[\]\r\n]/.test(raw)) return null;
  // A fragment keeps the canvas from requesting a local path as a web URL.
  return { target, label, href: '#' + encodeURIComponent(raw) };
}

export function parseWikiHref(href) {
  if (!href?.startsWith('#')) return null;
  try { return decodeURIComponent(href.slice(1)); } catch { return null; }
}

export function relativeUrl(from, to) {
  const base = from.split('/').slice(0, -1);
  const path = to.split('/');
  while (base.length && base[0] === path[0]) { base.shift(); path.shift(); }
  return ('../'.repeat(base.length) || './') + path.map(encodeURIComponent).join('/');
}

function localPath(base, path) {
  const parts = base ? base.split('/').slice(0, -1) : [];
  for (const part of path.replace(/^\//, '').split('/')) {
    if (part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      if (!part || part.startsWith('.') || part === 'node_modules' || /[\\:\0]/.test(part)) return null;
      parts.push(part);
    }
  }
  return parts.join('/');
}

export function createLinkIndex(files) {
  const byName = new Map();
  const entries = files.map(path => {
    const name = stem(basename(path));
    const lookup = key(name);
    if (!byName.has(lookup)) byName.set(lookup, []);
    byName.get(lookup).push(path);
    return { path, name, search: searchable(path) };
  });

  function search(query, from) {
    const words = searchable(query.trim()).split(/\s+/);
    return entries.filter(item => item.path !== from && words.every(word => item.search.includes(word)))
      .sort((a, b) => Number(basename(b.search).startsWith(words[0])) - Number(basename(a.search).startsWith(words[0])))
      .slice(0, 10);
  }

  function wikiTarget({ path, name }) {
    const matches = byName.get(key(name));
    if (matches.length === 1) return name;
    const qualified = matches.some(other => path !== other && stem(other) === stem(path)) ? path : stem(path);
    return qualified.includes('/') ? qualified : '/' + qualified;
  }

  function resolve(from, target, wiki = false) {
    if (!target || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) return null;
    const [file, ...parts] = target.split('#');
    let heading = parts.join('#');
    let path = file;
    if (!wiki) {
      try {
        path = decodeURIComponent(file.split('?')[0]);
        heading = decodeURIComponent(heading);
      } catch { return null; }
      if (path && !extension.test(path) && /\.[^./]+$/.test(basename(path))) return null;
    }
    if (!path) return heading ? { path: from, heading } : null;
    const relative = !path.startsWith('/') && (!wiki || /^\.\.?\//.test(path));
    const wanted = localPath(relative ? from : '', path);
    if (!wanted) return { invalid: true };
    const qualified = !wiki || path.includes('/');
    const explicit = extension.test(wanted);
    const compare = path => explicit ? path : stem(path);
    const matches = (byName.get(key(stem(basename(wanted)))) || []).filter(candidate => {
      const name = qualified ? candidate : basename(candidate);
      return key(compare(name)) === key(wanted);
    });
    if (!matches.length) return { missing: explicit ? wanted : wanted + '.md' };
    if (matches.length === 1) return { path: matches[0], heading };
    const local = qualified ? wanted : localPath(from, wanted);
    const exact = matches.filter(candidate => compare(candidate) === local);
    if (exact.length === 1) return { path: exact[0], heading };
    return { choices: matches, heading };
  }
  return { search, resolve, wikiTarget };
}

export function headingKey(text) {
  return key(text.trim()).replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');
}
