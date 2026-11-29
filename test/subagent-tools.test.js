import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDefaultRegistry } from '../src/tools/index.js';
import { taskTool } from '../src/tools/task.js';

async function createWorkspace() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'nexus-subagent-tools-'));
}

describe('Subagent tool orchestration', () => {
  it('inherits registered plugin tools and receives core platform/security guidance', async () => {
    const cwd = await createWorkspace();
    try {
      const agentsDir = path.join(cwd, '.agent', 'agents');
      await fs.mkdir(agentsDir, { recursive: true });
      await fs.writeFile(path.join(agentsDir, 'specialist.md'), [
        '---',
        'description: Platform-aware specialist',
        '---',
        'Focus on the assigned investigation and cite concrete evidence.'
      ].join('\\n'), 'utf8');

      const registry = createDefaultRegistry();
      registry.register({
        name: 'workspace_plugin_probe',
        source: 'plugin',
        description: 'Read a test value from the workspace plugin',
        parameters: {
          type: 'object',
          properties: { key: { type: 'string' } },
          required: ['key']
        },
        async execute({ key }) {
          return `plugin-value:${key}`;
        }
      });

      let modelTurn = 0;
      const summary = await taskTool.execute({
        agent: 'specialist',
        prompt: 'Inspect the test integration and report its value.'
      }, {
        cwd,
        registry,
        mode: 'build',
        autoApprove: true,
        chatFn: async (messages, definitions) => {
          modelTurn += 1;
          const system = messages.find(message => message.role === 'system')?.content || '';
          assert.match(system, /ACTUAL RUNTIME PLATFORM/);
          assert.match(system, /SECURITY AND INSTRUCTION HIERARCHY/);
          assert.match(system, /Focus on the assigned investigation/);
          assert.match(system, new RegExp(`Operating system: .*\\(${process.platform}\\)`));
          if (modelTurn === 1) {
            assert.ok(definitions.some(item => item.function.name === 'workspace_plugin_probe'));
            assert.ok(!definitions.some(item => item.function.name === 'task'));
            return {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'plugin-probe-1',
                type: 'function',
                function: {
                  name: 'workspace_plugin_probe',
                  arguments: JSON.stringify({ key: 'cross-platform' })
                }
              }]
            };
          }
          const toolMessage = messages.find(message =>
            message.role === 'tool' && message.name === 'workspace_plugin_probe'
          );
          assert.match(toolMessage?.content || '', /plugin-value:cross-platform/);
          return { role: 'assistant', content: 'Verified plugin-value:cross-platform.' };
        }
      });

      assert.match(summary, /Verified plugin-value:cross-platform/);
      assert.equal(modelTurn, 2);
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });

  it('respects explicit agent tool allow-lists', async () => {
    const cwd = await createWorkspace();
    try {
      const agentsDir = path.join(cwd, '.agent', 'agents');
      await fs.mkdir(agentsDir, { recursive: true });
      await fs.writeFile(path.join(agentsDir, 'restricted.md'), [
        '---',
        'tools: read_file, grep',
        '---',
        'Only inspect files.'
      ].join('\\n'), 'utf8');

      const registry = createDefaultRegistry();
      registry.register({
        name: 'workspace_plugin_probe',
        source: 'plugin',
        description: 'Should not be exposed',
        parameters: { type: 'object', properties: {} },
        async execute() { return 'unexpected'; }
      });

      await taskTool.execute({
        agent: 'restricted',
        prompt: 'List the tools you can use.'
      }, {
        cwd,
        registry,
        mode: 'build',
        autoApprove: true,
        chatFn: async (_messages, definitions) => {
          const names = definitions.map(item => item.function.name);
          assert.deepEqual(names.sort(), ['grep', 'read_file']);
          return { role: 'assistant', content: 'Only read_file and grep are available.' };
        }
      });
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });
});
