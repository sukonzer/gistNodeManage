import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nodeName, validateAdd, upsertNodes, deleteNodes } from '../src/nodes.js';
import { handleRequest } from '../src/index.js';

const vmess = (name) =>
  'vmess://' + Buffer.from(JSON.stringify({ v: '2', ps: name, add: 'cf.example.com', port: 443 })).toString('base64');
const hy2 = (name, host = '1.2.3.4') => `hysteria2://uuid@${host}:8443/?sni=www.bing.com&insecure=1#${name}`;
const tuic = (name) => `tuic://uuid:uuid@1.2.3.4:8444?sni=www.bing.com#${name}`;

const GIST = [
  '# botkeep',
  hy2('PL-botkeep_hy2', '5.6.7.8'),
  tuic('PL-botkeep_tuic'),
  '# cf',
  'vless://uuid@cf.example.com:443#US-AWS_ohio-dsa',
  '',
].join('\n');

test('nodeName reads vmess ps and fragment, strips chain suffix', () => {
  assert.equal(nodeName(vmess('DE-test_vm')), 'DE-test_vm');
  assert.equal(nodeName(hy2('DE-test_hy2') + '|US-AWS_ohio-dsa'), 'DE-test_hy2');
});

test('upsert replaces the whole source set in place', () => {
  const fresh = [hy2('PL-botkeep_hy2', '9.9.9.9')];
  const { content, removed, added } = upsertNodes(GIST, { source: 'PL-botkeep', group: 'botkeep', nodes: fresh });
  assert.equal(removed, 2);
  assert.equal(added, 1);
  assert.ok(content.includes('9.9.9.9'));
  assert.ok(!content.includes('PL-botkeep_tuic'));
  assert.ok(content.indexOf('# botkeep') < content.indexOf('PL-botkeep_hy2'));
  assert.ok(content.indexOf('PL-botkeep_hy2') < content.indexOf('# cf'));
});

test('upsert does not eat a longer name sharing the prefix', () => {
  const { content, removed } = upsertNodes(GIST, {
    source: 'US-AWS',
    group: 'cf',
    nodes: [hy2('US-AWS_hy2')],
  });
  assert.equal(removed, 0);
  assert.ok(content.includes('US-AWS_ohio-dsa'));
  assert.ok(content.includes('US-AWS_hy2'));
});

test('upsert into a new group appends heading at the end', () => {
  const { content } = upsertNodes(GIST, { source: 'DE-new', group: 'newhost', nodes: [vmess('DE-new_vm')] });
  assert.ok(content.endsWith(`# newhost\n${vmess('DE-new_vm')}\n`));
});

test('upsert is idempotent', () => {
  const once = upsertNodes(GIST, { source: 'PL-botkeep', group: 'botkeep', nodes: [hy2('PL-botkeep_hy2')] });
  const twice = upsertNodes(once.content, { source: 'PL-botkeep', group: 'botkeep', nodes: [hy2('PL-botkeep_hy2')] });
  assert.equal(twice.content, once.content);
});

test('validateAdd rejects foreign names, duplicates, bad schemes', () => {
  assert.match(validateAdd({ source: 'DE-a', nodes: [hy2('DE-b_hy2')] }), /does not belong/);
  assert.match(validateAdd({ source: 'DE-a', nodes: [hy2('DE-a_hy2'), hy2('DE-a_hy2')] }), /duplicate/);
  assert.match(validateAdd({ source: 'DE-a', nodes: ['http://example.com#DE-a_hy2'] }), /scheme/);
  assert.equal(validateAdd({ source: 'DE-a', group: 'host ship', nodes: [hy2('DE-a_hy2')] }), null);
});

test('deleteNodes by source and by exact line', () => {
  const bySource = deleteNodes(GIST, { source: 'PL-botkeep' });
  assert.equal(bySource.removed, 2);
  assert.ok(!bySource.content.includes('PL-botkeep'));
  const byLine = deleteNodes(GIST, { nodes: [tuic('PL-botkeep_tuic')] });
  assert.equal(byLine.removed, 1);
  assert.ok(byLine.content.includes('PL-botkeep_hy2'));
});

function mockGist(initial) {
  let content = initial;
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push(options.method || 'GET');
    if (options.method === 'PATCH') {
      content = JSON.parse(options.body).files.nodes.content;
      return new Response('{}', { status: 200 });
    }
    return Response.json({ files: { nodes: { content } } });
  };
  return { fetchImpl, calls, get content() { return content; } };
}

const ENV = { REGISTER_TOKEN: 'test-register-token', GIST_TOKEN: 'test-gist-token', GIST_ID: 'abc123' };

function post(path, body, token = ENV.REGISTER_TOKEN) {
  return new Request(`https://registrar.example.com${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('handler rejects bad token and unknown routes', async () => {
  const gist = mockGist(GIST);
  const bad = await handleRequest(post('/api/add-nodes', { source: 'DE-a', nodes: [hy2('DE-a_hy2')] }, 'wrong'), ENV, gist.fetchImpl);
  assert.equal(bad.status, 401);
  const missing = await handleRequest(new Request('https://registrar.example.com/sub'), ENV, gist.fetchImpl);
  assert.equal(missing.status, 404);
  assert.deepEqual(gist.calls, []);
});

test('handler adds nodes through the gist API and verifies', async () => {
  const gist = mockGist(GIST);
  const resp = await handleRequest(
    post('/api/add-nodes', { source: 'PL-botkeep', group: 'botkeep', nodes: [hy2('PL-botkeep_hy2', '9.9.9.9')] }),
    ENV,
    gist.fetchImpl,
  );
  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.deepEqual([body.added, body.removed, body.changed], [1, 2, true]);
  assert.ok(gist.content.includes('9.9.9.9'));
  assert.ok(!JSON.stringify(body).includes('9.9.9.9'));
});

test('handler retries when a concurrent write clobbers the first patch', async () => {
  let content = GIST;
  let patches = 0;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'PATCH') {
      patches += 1;
      if (patches > 1) content = JSON.parse(options.body).files.nodes.content;
      return new Response('{}', { status: 200 });
    }
    return Response.json({ files: { nodes: { content } } });
  };
  const resp = await handleRequest(
    post('/api/add-nodes', { source: 'DE-a', group: 'newhost', nodes: [hy2('DE-a_hy2')] }),
    ENV,
    fetchImpl,
  );
  assert.equal(resp.status, 200);
  assert.equal(patches, 2);
  assert.ok(content.includes('DE-a_hy2'));
});
