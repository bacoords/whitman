import moment from 'moment';

export const formats = [
  'YYYY-MM-DD',
  'YYYY/YYYY-MM-DD',
  'YYYY/MM/YYYY-MM-DD',
  'YYYY/MM/YYYY-MM-DD-dddd',
  'YYYY/MMMM/YYYY-MMM-DD',
];

// Only migrate saved workspaces that used the original daily-note layout.
export function dailySettings(workspace, session) {
  if (session?.daily) return session.daily;
  if (session && workspace.name) {
    const folder = workspace.name === 'Daily Notes' ? '' : 'Daily Notes';
    const base = folder ? folder + '/' : '';
    if (workspace.files.some(path => path.startsWith(base) &&
      /^(\d{4})\/(\d{2})\/\1-\2-\d{2}-(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\.md$/.test(path.slice(base.length)))) {
      return { enabled: true, folder, format: 'YYYY/MM/YYYY-MM-DD-dddd' };
    }
  }
  return { enabled: false, folder: '', format: formats[0] };
}

function validPath(path) {
  return path.length <= 1024 && path.split('/').every(part =>
    part.trim() && !part.startsWith('.') && !/^node_modules$/i.test(part) &&
    !/[\\:\x00-\x1f]/.test(part) && new TextEncoder().encode(part).length <= 255);
}

// Preview and creation use the same local calendar, including across midnight.
export function dailyPath({ folder, format }, date = new Date()) {
  const base = folder.trim().replace(/\/$/, '');
  if (folder.trim() && !validPath(base)) {
    throw new Error('Enter a folder inside this workspace, or leave it blank for the workspace root.');
  }
  const pattern = format.trim().replace(/\.md$/i, '');
  // Only allow calendar tokens. A time of day could produce a new file on each invocation.
  const tokens = pattern.match(/\[[^\[\]]+\]|YYYY|YY|MMMM|MMM|MM|M|DDDD|DDD|DD|Do|D|dddd|ddd|dd|d|WW|W|Q|[^a-zA-Z\[\]]+/g) || [];
  if (tokens.join('') !== pattern) {
    throw new Error('Use date tokens such as YYYY-MM-DD. Put literal words in brackets, like [Journal].');
  }
  if (!tokens.some(t => /^Y/.test(t)) || !(tokens.some(t => /^DDD/.test(t)) ||
    (tokens.some(t => /^M/.test(t)) && tokens.some(t => /^D/.test(t))))) {
    throw new Error('Include a year, month and day so each date has its own note.');
  }
  const name = moment(date).locale('en').format(pattern);
  const path = (base ? base + '/' : '') + name + '.md';
  if (!validPath(path)) throw new Error('Use a relative date format without empty or hidden folders.');
  return path;
}
