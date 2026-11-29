import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderBanner, renderStartupAnimation } from '../src/core/ui.js';

test('startup banner uses Nexus identity and never the old Nexi label', () => {
  const originalLog = console.log;
  const lines = [];
  console.log = (...args) => lines.push(args.join(' '));
  try {
    renderBanner({
      sessionId: 'ses_branding_test',
      mode: 'build',
      model: 'test/provider-model',
      gitBranch: 'main'
    });
  } finally {
    console.log = originalLog;
  }

  const output = lines.join('\n');
  assert.match(output, /NEXUS/);
  assert.match(output, /Nexus/);
  assert.doesNotMatch(output, /NEXI|Nexi/);
});

test('startup animation identifies the terminal companion as Nexus', async () => {
  let output = '';
  const rendered = await renderStartupAnimation({
    output: {
      isTTY: true,
      columns: 80,
      write(chunk) {
        output += String(chunk);
        return true;
      }
    },
    sleep: async () => {}
  });

  if (!rendered) return; // Animation can be disabled by NEXUS_NO_ANIMATION.
  assert.match(output, /NEXUS/);
  assert.doesNotMatch(output, /NEXI/);
});
