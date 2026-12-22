export const SCHEMES = ['vless', 'vmess', 'trojan', 'hysteria2', 'tuic', 'anytls', 'socks', 'socks5', 'ss'];
export const SUFFIXES = ['_vm', '_hy2', '_tuic', '_any', '_real', '_s5', '_ss', '_vless', '_trojan'];

const SOURCE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const GROUP_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

export function nodeName(line) {
  const text = String(line).trim();
  if (text.startsWith('vmess://')) {
    try {
      const b64 = text.slice('vmess://'.length).replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const json = JSON.parse(atob(padded));
      return typeof json.ps === 'string' ? json.ps : '';
    } catch {
      return '';
    }
  }
  const hash = text.lastIndexOf('#');
  if (hash < 0) return '';
  let name = text.slice(hash + 1);
  try {
    name = decodeURIComponent(name);
  } catch {
  }
  return name.split('|')[0];
}

export function isOwnedName(name, source) {
  if (name === source) return true;
  return SUFFIXES.some((suffix) => name === source + suffix);
}

function checkNodeLine(line) {
  if (typeof line !== 'string') return 'node must be a string';
  const text = line.trim();
  if (!text || text.length > 2048 || /[\r\n]/.test(text)) return 'node line is empty, too long, or multi-line';
  const match = text.match(/^([a-z0-9]+):\/\//i);
  if (!match || !SCHEMES.includes(match[1].toLowerCase())) return 'unsupported node scheme';
  if (!nodeName(text)) return 'node has no name';
  return null;
}

export function validateAdd(payload) {
  if (!payload || typeof payload !== 'object') return 'body must be a JSON object';
  const { source, group, nodes } = payload;
  if (typeof source !== 'string' || !SOURCE_RE.test(source)) return 'invalid source';
  if (group !== undefined && group !== '' && (typeof group !== 'string' || !GROUP_RE.test(group))) return 'invalid group';
  if (!Array.isArray(nodes) || nodes.length < 1 || nodes.length > 16) return 'nodes must be an array of 1-16 lines';
  const names = new Set();
  for (const line of nodes) {
    const err = checkNodeLine(line);
    if (err) return err;
    const name = nodeName(line);
    if (!isOwnedName(name, source)) return `node name "${name}" does not belong to source "${source}"`;
    if (names.has(name)) return `duplicate node name "${name}"`;
    names.add(name);
  }
  return null;
}

export function validateDelete(payload) {
  if (!payload || typeof payload !== 'object') return 'body must be a JSON object';
  const { source, nodes } = payload;
  if (source !== undefined && (typeof source !== 'string' || !SOURCE_RE.test(source))) return 'invalid source';
  if (nodes !== undefined) {
    if (!Array.isArray(nodes) || nodes.length < 1 || nodes.length > 64) return 'nodes must be an array of 1-64 lines';
    for (const line of nodes) {
      const err = checkNodeLine(line);
      if (err) return err;
    }
  }
  if (!source && !nodes) return 'provide source or nodes';
  return null;
}

function splitLines(content) {
  const lines = String(content ?? '').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function joinLines(lines) {
  return lines.join('\n') + '\n';
}

export function upsertNodes(content, { source, group, nodes }) {
  const lines = splitLines(content);
  const kept = [];
  let insertAt = -1;
  let removed = 0;
  for (const line of lines) {
    const name = line.trim() && !line.trim().startsWith('#') ? nodeName(line) : '';
    if (name && isOwnedName(name, source)) {
      if (insertAt < 0) insertAt = kept.length;
      removed += 1;
      continue;
    }
    kept.push(line);
  }

  const fresh = nodes.map((line) => line.trim());
  if (insertAt >= 0) {
    kept.splice(insertAt, 0, ...fresh);
    return { content: joinLines(kept), removed, added: fresh.length };
  }

  const heading = group ? `# ${group}` : '';
  const headingAt = heading ? kept.findIndex((line) => line.trim() === heading) : -1;
  if (headingAt >= 0) {
    kept.splice(headingAt + 1, 0, ...fresh);
  } else if (heading) {
    if (kept.length && kept[kept.length - 1].trim() !== '') kept.push('');
    kept.push(heading, ...fresh);
  } else {
    kept.push(...fresh);
  }
  return { content: joinLines(kept), removed, added: fresh.length };
}

export function deleteNodes(content, { source, nodes }) {
  const exact = new Set((nodes ?? []).map((line) => line.trim()));
  const lines = splitLines(content);
  const kept = [];
  let removed = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    const name = trimmed && !trimmed.startsWith('#') ? nodeName(line) : '';
    if (exact.has(trimmed) || (source && name && isOwnedName(name, source))) {
      removed += 1;
      continue;
    }
    kept.push(line);
  }
  return { content: joinLines(kept), removed };
}
