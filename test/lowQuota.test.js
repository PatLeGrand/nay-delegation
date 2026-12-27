import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../src/command.js';
import { readProviderQuota } from '../src/quota/index.js';
import { roleCommand } from '../src/roleCommands.js';
import { runStory } from '../src/story.js';

const low = { codex: { status: 'ok', windows: [{ label: '5h', remainingPct: 24, resetsAt: '2099-01-01T00:00:00Z' }] } };
const answer = { agent: 'sol', model: 'm', effort: 'medium', status: 'ok', callId: 'c', sessionId: 's', text: 'fait',
  durationMs: 1000, usage: { input: 1, output: 1 } };

async function nay(args, options = {}) {
  let stdout = '', stderr = '';
  const code = await runCommand(args, { input: Readable.from(['brief']), quotasReader: async () => low,
    providerQuotaReader: async () => low,
    output: { write: (text) => { stdout += text; } }, errorOutput: { write: (text) => { stderr += text; } }, ...options });
  return { code, stdout, stderr };
}

test('nay run sous le seuil : avertit sans lancer, --force lance sans relire le quota', async () => {
  let calls = 0;
  const execute = async () => { calls++; return answer; };
  const warned = await nay(['run', 'sol', '-'], { execute });
  assert.equal(warned.code, 2);
  assert.equal(calls, 0);
  assert.match(warned.stderr, /Quota bas : sol \(5h : 24 % restants, seuil 25 %\)\. Rien n’a été lancé/);
  assert.match(warned.stderr, /--force/);
  const forced = await nay(['run', 'sol', '-', '--force'], { execute,
    providerQuotaReader: () => assert.fail('quota relu malgré --force') });
  assert.equal(forced.code, 0);
  assert.equal(calls, 1);
  const enough = await nay(['run', 'sonnet', '-'], { execute });
  assert.equal(enough.code, 0, 'quota inconnu : lancé');
  const local = await nay(['run', 'gemma-local', '-'], { execute,
    providerQuotaReader: () => assert.fail('quota lu pour un modèle local') });
  assert.equal(local.code, 0);
});

test('Quota d’un seul fournisseur : les autres CLI ne sont pas interrogés', async () => {
  const forbidden = () => assert.fail('fournisseur non demandé');
  const options = { loadConfig: () => ({}), agyReader: forbidden, claudeReader: forbidden };
  assert.deepEqual(await readProviderQuota('codex', { ...options, codexReader: async () => low.codex }), low);
  const failed = await readProviderQuota('codex', { ...options, codexReader: async () => { throw new Error('illisible'); } });
  assert.equal(failed.codex.status, 'unknown');
});

test('nay story --dev : --force lève le seuil du dev imposé, pas celui des autres', async () => {
  let options;
  const storyRunner = async (brief, given) => {
    options = given;
    return { dev: 'sol', devSkipped: [], commits: [], reviews: [], status: 'OK', code: 0 };
  };
  // luna n'a pas de seuil (0 %) ; terra suit le seuil par défaut (5 %).
  const empty = { codex: { status: 'ok', windows: [{ label: '5h', remainingPct: 3, resetsAt: '2099-01-01T00:00:00Z' }] } };
  const quotasReader = async () => empty;
  await nay(['story', '-', '--dev', 'sol'], { storyRunner, quotasReader });
  assert.equal(options.isAvailable('sol'), false);
  await nay(['story', '-', '--dev', 'sol', '--force'], { storyRunner, quotasReader });
  assert.equal(options.isAvailable('sol'), true);
  assert.equal(options.isAvailable('terra'), false);
  const alone = await nay(['story', '-', '--force'], { storyRunner });
  assert.equal(alone.code, 1);
  assert.match(alone.stderr, /--force s’utilise avec --dev/);
});

test('story : dev imposé sous le seuil expliqué, dev écarté signalé une seule fois', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'nay-quota-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const calls = [];
  const execute = async (agent) => { calls.push(agent); return { ...answer, agent, status: 'error', error: 'panne' }; };
  const quota = { isAvailable: (agent) => agent !== 'sol', unavailableReason: () => 'quota 5h : 24 % restants, seuil 25 %' };
  const delegation = { developpeur: ['sol', 'sonnet', 'terra'], relecteur: { parDefaut: ['hydrogen'] } };
  const imposed = await runStory('brief', { cwd, execute, delegation, dev: 'sol', ...quota });
  assert.equal(imposed.code, 2);
  assert.match(imposed.detail, /sol \(imposé par --dev\) est indisponible : quota 5h : 24 % .*--force/);
  assert.deepEqual(calls, []);
  const automatic = await runStory('brief', { cwd, execute, delegation, ...quota });
  assert.deepEqual(calls, ['sonnet', 'terra']);
  assert.deepEqual(automatic.devSkipped.map(({ agent }) => agent), ['sol', 'sonnet', 'terra']);
  assert.match(automatic.devSkipped[0].reason, /24 % restants/);
});

test('nay plan --dev sous le seuil : averti avant la première tâche, --force continue', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'nay-quota-plan-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const plan = join(cwd, 'plan.md');
  await writeFile(plan, '## a : Tâche\nBrief\n');
  let stories = 0;
  const storyRunner = async () => { stories++; return { status: 'OK', code: 0, dev: 'sol', reviews: [] }; };
  const warned = await nay(['plan', plan, '--cwd', cwd, '--dev', 'sol'], { storyRunner });
  assert.equal(warned.code, 2);
  assert.match(warned.stderr, /Quota bas : sol .*Rien n’a été lancé/);
  assert.equal(stories, 0);
  assert.equal((await nay(['plan', plan, '--cwd', cwd, '--dev', 'sol', '--force'], { storyRunner })).code, 0);
  assert.equal(stories, 1);
});

test('nay role : tous les modèles sous leur seuil, --force prend le premier', async (t) => {
  const { writeLayer } = await import('../src/userConfig.js');
  const dir = await mkdtemp(join(tmpdir(), 'nay-quota-role-'));
  const previous = process.env.NAY_CONFIG_DIR;
  process.env.NAY_CONFIG_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.NAY_CONFIG_DIR; else process.env.NAY_CONFIG_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  writeLayer(dir, 'roles', { expert: { label: 'Expert', description: 'code sensible', mode: 'write', usage: 'proposer' } });
  writeLayer(dir, 'delegation', { expert: ['opus', 'astra'] });
  const calls = [];
  const context = { output: { write() {} }, errorOutput: { write() {} }, readStdin: async () => 'brief',
    isAvailable: () => false, unavailableReason: () => 'quota 5h : 3 % restants, seuil 5 %',
    execute: async (agent) => { calls.push(agent); return { ...answer, agent }; }, finish: async () => 0 };
  await assert.rejects(roleCommand(['expert', '-', '--cwd', dir], context), /opus \(quota 5h : 3 %.*--force/);
  assert.deepEqual(calls, []);
  assert.equal(await roleCommand(['expert', '-', '--cwd', dir, '--force'], context), 0);
  assert.deepEqual(calls, ['opus']);
});
