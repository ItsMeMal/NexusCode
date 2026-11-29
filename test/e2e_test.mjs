import { createNexusServer } from '../src/server.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

function withTimeout(promise, timeoutMs, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label)), timeoutMs);
    })
  ]).finally(() => clearTimeout(timer));
}

async function requestText(url, { method = 'GET', data = null, headers = {} } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      ...(data !== null ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    body: data
  });
  return response.text();
}

async function readSSEUntilDone(url, signal, onConnected = () => {}) {
  const response = await fetch(url, {
    headers: { Accept: 'text/event-stream' },
    signal
  });
  if (!response.ok || !response.body) {
    throw new Error(`SSE connection failed: HTTP ${response.status}`);
  }
  onConnected();

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let output = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    output += decoder.decode(value, { stream: true });
    if (output.includes('event: done')) break;
  }

  try { await reader.cancel(); } catch {}
  return output;
}

async function testE2E() {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'nexuscode-e2e-'));
  const mockChat = async (_messages, _tools, options = {}) => {
    options.onToken?.('hello world');
    return { role: 'assistant', content: 'hello world' };
  };
  const server = createNexusServer({
    workingDir: workspace,
    port: 0,
    host: '127.0.0.1',
    chatFn: mockChat
  });
  const info = await server.start();
  const url = info.url;
  let passed = 0;
  let failed = 0;

  function assert(condition, label) {
    if (condition) {
      console.log(`  ✔ ${label}`);
      passed++;
    } else {
      console.log(`  ✘ ${label}`);
      failed++;
    }
  }

  try {
    console.log('\\n▶ Test 1: POST /session creates session');
    const createOut = await requestText(`${url}/session`, {
      method: 'POST',
      data: JSON.stringify({ mode: 'build', model: 'test-model' })
    });
    const session = JSON.parse(createOut);
    assert(session.id && session.id.startsWith('ses_'), 'session ID created with ses_ prefix');
    assert(session.mode === 'build', 'mode is build');
    assert(session.model === 'test-model', 'model is preserved');

    console.log('\\n▶ Test 2: GET /session lists sessions');
    const listOut = await requestText(`${url}/session`);
    const list = JSON.parse(listOut);
    assert(Array.isArray(list), 'returns array');
    assert(list.some(item => item.id === session.id), 'created session appears in list');

    console.log('\\n▶ Test 3: GET /session/:id returns detail');
    const detailOut = await requestText(`${url}/session/${session.id}`);
    const detail = JSON.parse(detailOut);
    assert(detail.id === session.id, 'returns correct session ID');
    assert(Array.isArray(detail.messages), 'has messages array');

    console.log('\\n▶ Test 4: SSE stream receives events from a message');
    const sseController = new AbortController();
    let resolveConnected;
    const connected = new Promise(resolve => { resolveConnected = resolve; });
    const ssePromise = readSSEUntilDone(
      `${url}/session/${session.id}/events`,
      sseController.signal,
      resolveConnected
    );
    await withTimeout(connected, 5000, 'SSE connection was not established');

    const msgOut = await requestText(`${url}/session/${session.id}/message`, {
      method: 'POST',
      data: JSON.stringify({ content: 'Reply with exactly: hello world' })
    });
    const msgData = JSON.parse(msgOut);
    assert(msgData.accepted === true, 'POST /message returns accepted:true');
    assert(msgData.status === 'running', 'status is running');

    const sseOutput = await withTimeout(ssePromise, 10000, 'SSE stream did not finish');
    sseController.abort();
    assert(sseOutput.includes('event: text.delta'), 'SSE received text.delta event');
    assert(sseOutput.includes('event: done'), 'SSE received done event');

    console.log('\\n▶ Test 5: POST /permission/:id rejects an unknown ID');
    const permOut = await requestText(`${url}/permission/nonexistent`, {
      method: 'POST',
      data: JSON.stringify({ allow: true })
    });
    const permData = JSON.parse(permOut);
    assert(permData.error && permData.error.includes('No pending'), 'unknown permission is rejected');

    console.log('\\n▶ Test 6: abort on idle session returns aborted:false');
    const abortOut = await requestText(`${url}/session/${session.id}/abort`, { method: 'POST' });
    const abortData = JSON.parse(abortOut);
    assert(abortData.aborted === false, 'aborted:false for idle session');

    console.log('\\n▶ Test 7: unknown route returns 404');
    const notFoundOut = await requestText(`${url}/nonexistent`);
    const notFoundData = JSON.parse(notFoundOut);
    assert(notFoundData.error && notFoundData.error.includes('Route not found'), 'unknown route returns 404');

    console.log('\\n▶ Test 8: auth token enforcement');
    const serverWithToken = createNexusServer({
      workingDir: workspace,
      port: 0,
      host: '127.0.0.1',
      token: 'test-token'
    });
    const tokenInfo = await serverWithToken.start();
    try {
      const noAuth = await requestText(`${tokenInfo.url}/session`);
      const noAuthData = JSON.parse(noAuth);
      assert(noAuthData.error && noAuthData.error.includes('Unauthorized'), 'missing token is rejected');

      const withAuth = await requestText(`${tokenInfo.url}/session`, {
        headers: { Authorization: 'Bearer test-token' }
      });
      const withAuthData = JSON.parse(withAuth);
      assert(Array.isArray(withAuthData), 'valid token returns session data');
    } finally {
      await serverWithToken.close();
    }
  } finally {
    await server.close();
    await fs.rm(workspace, { recursive: true, force: true });
  }

  console.log(`\\n${'═'.repeat(50)}`);
  console.log(`Result: ${passed} passed, ${failed} failed`);
  console.log(`${'═'.repeat(50)}`);
  if (failed > 0) process.exitCode = 1;
}

await testE2E();
