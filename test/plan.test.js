import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { runCommand } from '../src/command.js';

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'nay-plan-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const plan = join(cwd, 'plan.md');
  return async (markdown, storyRunner, args = [], project = cwd) => {
    await writeFile(plan, markdown);
    let output = '', errors = '', quotas = 0;
    const code = await runCommand(['plan', plan, '--cwd', project, ...args], {
      storyRunner, quotasReader: () => { quotas++; return {}; },
      output: { write(chunk) { output += chunk; } },
      errorOutput: { write(chunk) { errors += chunk; } },
    });
    return { code, output, errors, quotas };
  };
}

function task(id, after = '') {
  return `## ${id} : Tâche ${id}\n${after ? `Après : ${after}\n` : ''}Brief ${id}\n`;
}
const success = { status: 'OK', code: 0, dev: 'sol', reviews: [{ verdict: 'PASS' }] };

test('Plan invalide : aucun quota ni story, même avec une première tâche valide', async t => {
  const plan = await fixture(t);
  let calls = 0;
  for (const [suffix, reason] of [
    [task('A'), /double/], [task('B', 'X'), /inconnue/],
    [task('B', 'C') + task('C', 'B'), /Cycle/], [task('B', 'B'), /Cycle/],
  ]) {
    const result = await plan(task('A') + suffix, () => calls++);
    assert.equal(result.code, 1);
    assert.match(result.errors, reason);
    assert.equal(result.quotas, 0);
  }
  assert.equal(calls, 0);
});

test('Mode série : ordre des dépendances, options de story et rapport en ordre du plan', async t => {
  const plan = await fixture(t);
  const calls = [];
  const result = await plan(task('C', 'A, B') + task('A') + task('B'), (brief, options) => {
    calls.push({ brief, ...options });
    return success;
  }, ['--feature', 'exemple', '--rounds', '3', '--dev', 'sol']);
  assert.equal(result.code, 0, result.errors);
  assert.deepEqual(calls.map(c => c.brief), ['A', 'B', 'C'].map(id => `Tâche ${id}\n\nBrief ${id}`));
  assert.equal(new Set(calls.map(c => c.storyId)).size, 3);
  for (const call of calls) {
    assert.equal(call.feature, 'exemple');
    assert.equal(call.dev, 'sol');
    assert.equal(call.maxRounds, 3);
    assert.equal(typeof call.journal, 'function');
  }
  assert.deepEqual(result.output.trim().split('\n'), [calls[2], calls[0], calls[1]].map(call =>
    `${call.brief.at(-1)} · OK · storyId ${call.storyId} · dev sol · verdict PASS`));
});

test('Un échec bloque tous ses descendants et laisse continuer les autres stories', async t => {
  const plan = await fixture(t);
  const calls = [];
  const result = await plan(task('C', 'B') + task('B', 'A') + task('A') + task('D'), brief => {
    const id = brief.at(-1);
    calls.push(id);
    return id === 'A' ? { status: 'AUCUN AGENT', code: 2 } : success;
  });
  assert.deepEqual(calls, ['A', 'D']);
  assert.equal(result.code, 1);
  assert.match(result.output, /^B · non lancée/m);
  assert.match(result.output, /^C · non lancée/m);
});

test('Parallélisme refusé hors git avant tout appel', async t => {
  const plan = await fixture(t);
  const result = await plan(task('A'), assert.fail, ['--parallel', '2']);
  assert.equal(result.code, 1);
  assert.match(result.errors, /dépôt git/);
  assert.equal(result.quotas, 0);
});

test('Deux stories simultanées au plus, chacune sur une branche isolée', async t => {
  const plan = await fixture(t);
  const repo = await mkdtemp(join(tmpdir(), 'nay-plan-git-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const run = promisify(execFile);
  const git = async (cwd, ...args) => (await run('git', args, { cwd })).stdout.trim();
  await git(process.cwd(), 'clone', '--quiet', '--shared', '.', repo);
  const initial = await git(repo, 'rev-parse', 'HEAD');
  const branches = new Map(), finished = new Set();
  let active = 0, peak = 0;
  const gate = Promise.withResolvers();
  const result = await plan(task('A') + task('B') + task('C') + task('D', 'A, B') + task('E', 'A'), async (brief, { cwd }) => {
    const id = brief.at(-1);
    assert.ok(cwd.startsWith(join(repo, '.nay/worktrees/')));
    const branch = await git(cwd, 'branch', '--show-current');
    branches.set(id, branch);
    if (id === 'E') {
      const creation = await git(cwd, 'reflog', 'show', '--format=%gs', branch);
      assert.ok(creation.includes(branches.get('A')));
    }
    if (id === 'D') assert.ok(finished.has('A') && finished.has('B'));
    active++;
    peak = Math.max(peak, active);
    if (active === 2) gate.resolve();
    await gate.promise;
    await setImmediate();
    active--;
    finished.add(id);
    return success;
  }, ['--parallel', '2'], repo);
  assert.equal(result.code, 0, result.errors + result.output);
  assert.equal(peak, 2);
  assert.equal(new Set(branches.values()).size, 5);
  for (const branch of branches.values()) assert.ok(result.output.includes(`branche à fusionner ${branch}`));
  assert.equal(await git(repo, 'rev-parse', 'HEAD'), initial);
});

async function gitRepo(t) {
  const repo = await mkdtemp(join(tmpdir(), 'nay-plan-merge-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const run = promisify(execFile);
  const git = async (cwd, ...args) => (await run('git', args, { cwd })).stdout.trim();
  await git(repo, 'init', '--quiet');
  await git(repo, 'config', 'user.name', 'Test');
  await git(repo, 'config', 'user.email', 'test@example.invalid');
  await writeFile(join(repo, 'base.txt'), 'base\n');
  await git(repo, 'add', '.');
  await git(repo, 'commit', '--quiet', '-m', 'base');
  return { repo, git };
}

// Chaque story commite un fichier ; `files` donne son nom et son contenu par tâche.
function committingStory(git, files, seen) {
  return async (brief, { cwd }) => {
    const id = brief.at(-1);
    seen.set(id, cwd);
    const [name, content] = files[id] ?? [`${id}.txt`, `${id}\n`];
    await writeFile(join(cwd, name), content);
    await git(cwd, 'add', '.');
    await git(cwd, 'commit', '--quiet', '-m', id);
    return success;
  };
}

test('Plusieurs dépendances : leurs branches sont fusionnées avant la story', async t => {
  const plan = await fixture(t);
  const { repo, git } = await gitRepo(t);
  const seen = new Map();
  const result = await plan(task('A') + task('B') + task('C', 'A, B'),
    committingStory(git, {}, seen), ['--parallel', '2'], repo);
  assert.equal(result.code, 0, result.errors + result.output);
  const files = await git(seen.get('C'), 'ls-files');
  assert.deepEqual(files.split('\n').sort(), ['A.txt', 'B.txt', 'C.txt', 'base.txt']);
});

test('Conflit entre dépendances : tâche en échec, fusion annulée, story non lancée', async t => {
  const plan = await fixture(t);
  const { repo, git } = await gitRepo(t);
  const seen = new Map();
  const files = { A: ['base.txt', 'A\n'], B: ['base.txt', 'B\n'] };
  const result = await plan(task('A') + task('B') + task('C', 'A, B') + task('D', 'C'),
    committingStory(git, files, seen), ['--parallel', '2'], repo);
  assert.equal(result.code, 1);
  assert.ok(!seen.has('C') && !seen.has('D'));
  const line = result.output.split('\n').find(text => text.startsWith('C · '));
  assert.match(line, /^C · ÉCHEC · .*branche à examiner nay\/plan-(\w+) · Fusion de B/);
  const worktree = join(repo, '.nay/worktrees', /nay\/plan-(\w+)/.exec(line)[1]);
  assert.equal(await git(worktree, 'status', '--porcelain'), '');
  assert.match(result.output, /^D · non lancée/m);
});

test('Trois dépendances : toutes fusionnées, ou tâche en échec si la dernière est en conflit', async t => {
  const plan = await fixture(t);
  const markdown = task('A') + task('B') + task('C') + task('D', 'A, B, C');
  const run = async files => {
    const { repo, git } = await gitRepo(t);
    const seen = new Map();
    const result = await plan(markdown, committingStory(git, files, seen), ['--parallel', '3'], repo);
    return { repo, git, seen, result };
  };
  const [merged, conflict] = [await run({}), await run({ A: ['base.txt', 'A\n'], C: ['base.txt', 'C\n'] })];
  assert.equal(merged.result.code, 0, merged.result.errors + merged.result.output);
  assert.deepEqual((await merged.git(merged.seen.get('D'), 'ls-files')).split('\n').sort(),
    ['A.txt', 'B.txt', 'C.txt', 'D.txt', 'base.txt']);
  assert.ok(!conflict.seen.has('D'));
  const line = conflict.result.output.split('\n').find(text => text.startsWith('D · '));
  assert.match(line, /ÉCHEC .* Fusion de C .*base\.txt/);
  const worktree = join(conflict.repo, '.nay/worktrees', /nay\/plan-(\w+)/.exec(line)[1]);
  assert.equal(await conflict.git(worktree, 'status', '--porcelain'), '');
});

test('Fusion des dépendances malgré merge.ff = only', async t => {
  const plan = await fixture(t);
  const { repo, git } = await gitRepo(t);
  await git(repo, 'config', 'merge.ff', 'only');
  const result = await plan(task('A') + task('B') + task('C', 'A, B'),
    committingStory(git, {}, new Map()), ['--parallel', '2'], repo);
  assert.equal(result.code, 0, result.errors + result.output);
});

test('Panne pendant la fusion : la cause de stderr est affichée avec la sortie de git', async t => {
  const plan = await fixture(t);
  const { repo, git } = await gitRepo(t);
  const lines = Array.from({ length: 20 }, (_, index) => `ligne ${index}`);
  await writeFile(join(repo, 'base.txt'), `${lines.join('\n')}\n`);
  await git(repo, 'commit', '--quiet', '-am', 'long');
  const edited = (index, text) => `${lines.with(index, text).join('\n')}\n`;
  const story = committingStory(git, { A: ['base.txt', edited(0, 'A')], B: ['base.txt', edited(19, 'B')] }, new Map());
  let done = 0;
  const result = await plan(task('A') + task('B') + task('C', 'A, B'), async (...args) => {
    const report = await story(...args);
    // Signature impossible à partir de la fusion seulement : les stories ont déjà committé.
    if (++done === 2) {
      await git(repo, 'config', 'gpg.program', 'nay-gpg-absent');
      await git(repo, 'config', 'commit.gpgsign', 'true');
    }
    return report;
  }, ['--parallel', '2'], repo);
  const line = result.output.split('\n').find(text => text.startsWith('C · '));
  assert.match(line, /ÉCHEC .*nay-gpg-absent.*base\.txt/);
});
