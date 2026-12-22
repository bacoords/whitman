// A file watcher can see Git's output before a status scan sees the index.
// Require a complete conflict, ignoring examples inside fenced code blocks.
export function hasConflictMarkers(text) {
  if (!text.includes('<<<<<<<')) return false;
  let fence, width = 0, separator = false;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const ticks = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (ticks) {
      if (!fence) fence = ticks[1];
      else if (ticks[1].startsWith(fence) && !line.slice(ticks[0].length).trim()) fence = null;
      continue;
    }
    if (fence) continue;
    const start = line.match(/^(<{7,})(?: |$)/);
    if (start) {
      width = start[1].length;
      separator = false;
    } else if (width && line.length === width && /^=+$/.test(line)) {
      separator = true;
    } else if (separator && line.startsWith('>'.repeat(width)) && (!line[width] || line[width] === ' ')) {
      return true;
    }
  }
  return false;
}
