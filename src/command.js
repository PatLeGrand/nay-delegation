import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeAlerts } from './monitor/alerts.js';
import { loadMonitorConfig } from './monitor/config.js';
import { latestEventsFile, readCallState } from './monitor/readEvents.js';
import { formatReport } from './monitor/report.js';
import { resumeCall } from './resume.js';
import { COMMIT_INSTRUCTIONS, commitAndRecord, parseCommitRequest } from './commit.js';
import { formatStory, runStory } from './story.js';
import { formatTask, parsePlan, planWorkspace, runPlan } from './plan.js';
import { runAgent } from './runAgent.js';
import { candidatesFor, chooseAgent, validateDelegation } from './delegation.js';
import { loadEngineConfig, loadEventConfig, loadModelsConfig, readConfig, repositoryRoot } from './config.js';
import { createJournal } from './eventLog.js';
import { waitCommand } from './wait.js';
import { diagnoseCommand } from './diagnose.js';
import { guideCommand, roleCommand, usageCommand } from './roleCommands.js';
import { loadRolesReport } from './roles.js';
import { readLayer, userConfigDir } from './userConfig.js';
import { startServer } from './server/app.js';
import { readProviderQuota, readQuotas, isAgentAvailable, quotaAgentConfig } from './quota/index.js';
import { remainingPct } from './quota/common.js';
import { runUpdate } from './update.js';
import { createCatalog, usesModel } from './models/catalog.js';
import { validateAgent } from './agents.js';

const USAGE = `Usage :
  nay run <agent> <brief.md|-> [--read-only] [--feature <nom>] [--role <rôle>] [--cwd <dossier>] [--commit] [--effort low|medium|high|xhigh] [--force]
      [--skip-permissions]   (agy en écriture, worktree Git lié uniquement)
  nay resume <callId> <brief.md|-> [--cwd <dossier>] [--commit]
  nay story <brief.md|-> [--cwd <dossier>] [--feature <nom>] [--rounds <n>] [--id <storyId>] [--dev <agent> [--force]] [--skip-baseline] [--no-roles] [--no-conformity]
  nay plan <plan.md> --cwd <projet> [--feature <nom>] [--parallel <n>] [--dev <agent> [--force]] [--rounds <n>]
  nay wait <id>... | --feature <nom> [--feature <nom>...] [--since 10m|<ISO>]
      [--until done,failed,needs_input] [--all] [--timeout <min>]
  nay diagnose <storyId|callId> [--explain]   (chronologie et cause d'un échec ; --explain : avis d'un explorateur)
  nay role <rôle> <brief.md|-> [--cwd <dossier>] [--feature <nom>] [--diff <révision>] [--commit] [--force]
  nay guide [--cwd <projet>]   (consignes de l'orchestrateur : modèles disponibles, rôles perso et du projet, règles, questions à poser)
  nay usage <rôle> toujours|sur-demande|proposer|selon-diff <motif>…|demander [--cwd <projet>]
  nay choose <rôle> [--author <agent>] [--unavailable a,b]   (sans --unavailable : quotas réels)
  nay check-config [--cwd <projet>]
  nay quota
  nay models [--refresh]   (modèles proposés par chaque CLI ; sans --refresh : dernier catalogue connu)
  nay ui
  nay update   (main propre → git pull → check-config → redémarre le service nay-ui)
  nay status [--file <events.jsonl>] [--feature <nom>] [--project <nom|->]
Sous le seuil de quota d'un agent demandé, Nay avertit sans rien lancer (code 2) ; --force le lance quand même.`;

// Racine du dépôt Nay : le dossier qui contient config/.
const NAY_ROOT = fileURLToPath(new URL('..', import.meta.url));

async function statusCommand(args, output, now) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    file: { type: 'string' }, feature: { type: 'string' }, project: { type: 'string' },
  } });
  if (positionals.length) throw new Error(USAGE);
  const config = loadMonitorConfig();
  const file = values.file ?? await latestEventsFile(resolve(NAY_ROOT, config.eventsDir));
  const state = await readCallState(file, config, values);
  // Un fichier sans aucun événement valide donne le même résultat qu'un fichier vide.
  if (!Object.keys(state.calls).length) {
    output.write('Aucun événement\n');
    return 0;
  }
  const nowMs = now();
  output.write(`${formatReport(state, computeAlerts(state, nowMs, config), nowMs, config).join('\n')}\n`);
  return 0;
}

async function chooseCommand(args, output, quotasReader) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    author: { type: 'string' }, unavailable: { type: 'string' },
  } });
  if (positionals.length !== 1) throw new Error(USAGE);
  const [role] = positionals;
  // Valider rôle et auteur avant de lancer la lecture des quotas, qui démarre agy.
  candidatesFor(role, { author: values.author });
  const availability = values.unavailable === undefined
    ? await quotaAvailability(quotasReader) : { isAvailable: simulatedAvailability(values.unavailable) };
  const result = chooseAgent(role, { author: values.author, ...availability });
  output.write(`Agent choisi : ${result.agent}\n`);
  for (const { agent, reason } of result.skipped) output.write(`Sauté : ${agent} (${reason})\n`);
  return 0;
}

async function quotaAvailability(quotasReader) {
  const quotas = await quotasReader();
  const config = quotaAgentConfig();
  const check = (agent) => isAgentAvailable(agent, quotas, config);
  return { isAvailable: (agent) => check(agent).available,
    // Un agent peut aussi être écarté après un échec, avec un quota suffisant.
    unavailableReason: (agent) => check(agent).available ? 'indisponible' : `quota ${check(agent).reason}` };
}

// `--force` lève le seuil du seul agent imposé : les relecteurs restent choisis selon les quotas.
async function devAvailability(quotasReader, { dev, force }) {
  const availability = await quotaAvailability(quotasReader);
  return force ? { ...availability, isAvailable: (agent) => agent === dev || availability.isAvailable(agent) }
    : availability;
}

// L'orchestrateur a nommé ce modèle : on l'avertit et il décide, sans bascule vers un autre.
// Une relance avec --force ne relit pas le quota : la décision est prise.
async function lowQuota(agent, providerQuotaReader) {
  const config = quotaAgentConfig();
  const { cli, provider } = config.agents[agent] ?? {};
  // Un modèle local n'a pas de quota à lire.
  if (!cli || provider) return null;
  const { available, reason } = isAgentAvailable(agent, await providerQuotaReader(cli), config);
  return available ? null : lowQuotaWarning(agent, reason);
}

function lowQuotaWarning(agent, reason) {
  return `Quota bas : ${agent} (${reason}). Rien n’a été lancé.\n`
    + 'Pour continuer quand même, relance la même commande avec --force.\n';
}

function simulatedAvailability(list) {
  const unavailable = new Set(list.split(',').map((agent) => agent.trim()));
  return (agent) => !unavailable.has(agent);
}

const JOB_ID = /^[A-Za-z0-9_.-]{1,64}$/;

function storyJournal() {
  try {
    const config = loadEventConfig();
    return createJournal(resolve(repositoryRoot(), config.directory), config);
  } catch (error) {
    process.stderr.write(`Journal de la story désactivé : ${error.message}\n`);
    return { emit() {}, flush: async () => {} };
  }
}

function validateDev(dev, force) {
  if (force && dev === undefined) throw new Error('--force s’utilise avec --dev <agent>');
  if (dev !== undefined && !Object.hasOwn(readConfig('agents'), dev)) throw new Error(`--dev : agent inconnu : ${dev}`);
}

// Boucle complète dev → commit → revue → correction, rendue en quelques lignes.
async function storyCommand(args, { input, output, execute, quotasReader, storyRunner }) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    cwd: { type: 'string' }, feature: { type: 'string' }, rounds: { type: 'string', default: '2' },
    id: { type: 'string' }, dev: { type: 'string' }, force: { type: 'boolean', default: false },
    'skip-baseline': { type: 'boolean', default: false },
    'no-roles': { type: 'boolean', default: false },
    'no-conformity': { type: 'boolean', default: false },
  } });
  validateDev(values.dev, values.force);
  if (values.id !== undefined && !JOB_ID.test(values.id)) throw new Error('--id : 1 à 64 caractères parmi A-Z a-z 0-9 _ . -');
  if (positionals.length !== 1) throw new Error(USAGE);
  const rounds = Number(values.rounds);
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error('--rounds doit être un entier ≥ 1');
  const [brief] = positionals;
  const text = brief === '-' ? await readStdin(input) : await readFile(brief, 'utf8');
  const cwd = resolve(values.cwd ?? process.cwd());
  const journal = storyJournal();
  const report = await storyRunner(text, { cwd, feature: values.feature ?? basename(cwd), maxRounds: rounds,
    execute, ...await devAvailability(quotasReader, values), journal: journal.emit,
    ...(values.id ? { storyId: values.id } : {}), ...(values.dev ? { dev: values.dev } : {}),
    ...(values['skip-baseline'] ? { skipBaseline: true } : {}),
    ...(values['no-roles'] ? { skipRoles: true } : {}),
    ...(values['no-conformity'] ? { skipConformity: true } : {}) });
  await journal.flush();
  output.write(formatStory(report));
  return report.code;
}

function positiveInteger(value, option) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error(`${option} doit être un entier ≥ 1`);
  return number;
}

async function planCommand(args, { output, errorOutput, execute, quotasReader, storyRunner }) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    cwd: { type: 'string' }, feature: { type: 'string' }, rounds: { type: 'string' },
    dev: { type: 'string' }, force: { type: 'boolean', default: false }, parallel: { type: 'string' },
  } });
  if (positionals.length !== 1 || !values.cwd) throw new Error(USAGE);
  validateDev(values.dev, values.force);
  const maxRounds = values.rounds === undefined ? undefined : positiveInteger(values.rounds, '--rounds');
  const parallel = positiveInteger(values.parallel ?? readConfig('plan').parallel, '--parallel');
  const tasks = parsePlan(await readFile(positionals[0], 'utf8'));
  const cwd = resolve(values.cwd);
  const workspace = await planWorkspace(cwd, parallel);
  const availability = await devAvailability(quotasReader, values);
  // Averti avant la première tâche, plutôt qu'une fois par story et par worktree.
  if (values.dev && !availability.isAvailable(values.dev)) {
    errorOutput.write(lowQuotaWarning(values.dev, availability.unavailableReason(values.dev)));
    return 2;
  }
  const journal = storyJournal();
  try {
    const reports = await runPlan(tasks, { parallel, workspace, storyRunner, storyOptions: {
      execute, dev: values.dev, maxRounds, feature: values.feature ?? basename(cwd), ...availability,
      journal: journal.emit,
    } });
    for (const report of reports) output.write(`${formatTask(report)}\n`);
    return reports.every(report => report.code === 0) ? 0 : 1;
  } finally {
    await journal.flush();
  }
}

async function modelsCommand(args, output, catalog) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: { refresh: { type: 'boolean', default: false } } });
  if (positionals.length) throw new Error(USAGE);
  const data = values.refresh ? await catalog.refresh() : await catalog.get();
  output.write(formatCatalog(data, readConfig('agents')));
  return Object.values(data.providers).some((provider) => provider.status === 'ok') ? 0 : 1;
}

// Les modèles qu'aucun agent n'utilise sont marqués « nouveau » : ce sont les candidats à ajouter.
export function formatCatalog(data, agents) {
  const lines = [];
  for (const [cli, provider] of Object.entries(data.providers)) {
    const when = provider.fetchedAt ? ` · lu le ${provider.fetchedAt.slice(0, 16).replace('T', ' ')} UTC` : '';
    lines.push(provider.status === 'ok' ? `${cli}${when}`
      : `${cli} · erreur : ${provider.reason}${provider.stale ? ` (dernier catalogue${when.replace(' · lu', ', lu')})` : ''}`);
    for (const entry of provider.models) {
      const users = Object.entries(agents).filter(([, agent]) => usesModel(agent, cli, entry.model))
        .map(([name]) => name);
      lines.push(`  ${entry.model.padEnd(32)} ${(entry.efforts.join(',') || '-').padEnd(24)} ${users.join(', ') || 'nouveau'}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

// Les rôles de projet invalides sont signalés sans faire échouer la commande : Nay les ignore.
function checkConfigCommand(args, output, engineLoader = loadEngineConfig) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { cwd: { type: 'string' } } });
  if (positionals.length) throw new Error(USAGE);
  const agents = readConfig('agents');
  const { maxTimeoutMin } = loadModelsConfig();
  // Un agent écrit à la main n'est pas passé par la validation de l'interface.
  const errors = [...Object.entries(agents).flatMap(([name, agent]) =>
    validateAgent(agent, { maxTimeoutMin }).map((error) => `agent ${name} : ${error}`)),
  ...validateDelegation(readConfig('delegation'), Object.keys(agents))];
  if (errors.length) throw new Error(errors.join('\n'));
  const report = loadRolesReport({ cwd: resolve(values.cwd ?? process.cwd()) });
  output.write('Configuration de délégation valide\n');
  const fromProject = Object.keys(report.roles).filter((id) => report.roles[id].source === 'projet');
  if (report.project && (fromProject.length || report.errors.length)) {
    output.write(`Rôles du projet ${report.project.name} : ${fromProject.join(', ') || 'aucun'}\n`);
    for (const id of report.masked) output.write(`${id} (global) masqué par le rôle de projet\n`);
    for (const error of report.errors) output.write(`Attention : ${error}\n`);
  }
  const dir = userConfigDir();
  const personal = ['agents', 'delegation', 'roles']
    .map((name) => [name, Object.keys(readLayer(dir, name))]).filter(([, keys]) => keys.length);
  output.write(personal.length
    ? `Config perso (${dir}) : ${personal.map(([name, keys]) => `${name} → ${keys.join(', ')}`).join(' ; ')}\n`
    : 'Config perso : aucune (valeurs du dépôt)\n');
  for (const { cli, configured, fallback } of engineLoader().fallbacks ?? []) {
    output.write(`${cli} : ${configured} introuvable, « ${fallback} » pris dans le PATH\n`);
  }
  return 0;
}

async function readStdin(stream) {
  stream.setEncoding('utf8');
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text;
}

export async function runCommand(args, { input = process.stdin, output = process.stdout,
  errorOutput = process.stderr, execute = runAgent, resumer = resumeCall, quotasReader = readQuotas,
  providerQuotaReader = readProviderQuota, now = Date.now,
  committer = commitAndRecord, storyRunner = runStory, updater = runUpdate,
  catalog = createCatalog({ root: repositoryRoot() }), waitOptions = {}, diagnoseOptions = {},
  engineLoader = loadEngineConfig } = {}) {
  try {
    if (args[0] === 'update') {
      if (args.length !== 1) throw new Error(USAGE);
      const { code, lines } = await updater({ root: NAY_ROOT.replace(/\/$/, '') });
      (code === 0 ? output : errorOutput).write(`${lines.join('\n')}\n`);
      return code;
    }
    if (args.length === 1 && ['--help', '-h', 'help'].includes(args[0])) {
      output.write(`${USAGE}\n`);
      return 0;
    }
    if (args[0] === 'ui') {
      if (args.length !== 1) throw new Error(USAGE);
      await startServer({ root: NAY_ROOT, dataRoot: repositoryRoot(), output, quotasReader, now });
      return 0;
    }
    if (args[0] === 'resume') return await resumeCommand(args.slice(1), { input, output, errorOutput, resumer, committer });
    if (args[0] === 'status') return await statusCommand(args.slice(1), output, now);
    if (args[0] === 'plan') return await planCommand(args.slice(1), { output, errorOutput, execute, quotasReader, storyRunner });
    if (args[0] === 'story') return await storyCommand(args.slice(1), { input, output, execute, quotasReader, storyRunner });
    if (args[0] === 'choose') return await chooseCommand(args.slice(1), output, quotasReader);
    if (args[0] === 'check-config') return checkConfigCommand(args.slice(1), output, engineLoader);
    if (args[0] === 'guide') return guideCommand(args.slice(1), output);
    if (args[0] === 'usage') return usageCommand(args.slice(1), output);
    if (args[0] === 'role') {
      return await roleCommand(args.slice(1), { input, output, errorOutput, execute, committer, readStdin, finish,
        ...await quotaAvailability(quotasReader) });
    }
    if (args[0] === 'models') return await modelsCommand(args.slice(1), output, catalog);
    if (args[0] === 'wait') return await waitCommand(args.slice(1), { output, now, ...waitOptions });
    if (args[0] === 'diagnose') {
      return await diagnoseCommand(args.slice(1), { output, now, execute,
        availability: async () => (await quotaAvailability(quotasReader)).isAvailable, ...diagnoseOptions });
    }
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
      'read-only': { type: 'boolean', default: false },
      feature: { type: 'string' }, role: { type: 'string' }, cwd: { type: 'string' },
      commit: { type: 'boolean', default: false }, effort: { type: 'string' },
      'skip-permissions': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
    } });
    const [command, agent, brief] = positionals;
    if (command === 'quota' && positionals.length === 1 && args.length === 1) {
      printQuotas(await quotasReader(), quotaAgentConfig(), output);
      return 0;
    }
    if (command !== 'run' || positionals.length !== 3) throw new Error(USAGE);
    if (values.commit && values['read-only']) throw new Error('--commit est incompatible avec --read-only');
    const warning = values.force ? null : await lowQuota(agent, providerQuotaReader);
    if (warning) {
      errorOutput.write(warning);
      return 2;
    }
    const briefText = brief === '-' ? await readStdin(input) : await readFile(brief, 'utf8');
    const prompt = values.commit ? `${briefText}${COMMIT_INSTRUCTIONS}` : briefText;
    const result = await execute(agent, prompt, { mode: values['read-only'] ? 'read' : 'write',
      cwd: values.cwd, feature: values.feature, role: values.role,
      ...(values.effort ? { effort: values.effort } : {}),
      ...(values['skip-permissions'] ? { skipPermissions: true } : {}) });
    return await finish(result, { commit: values.commit, cwd: values.cwd, output, errorOutput, committer,
      meta: { feature: values.feature ?? null, role: values.role ?? null } });
  } catch (error) {
    errorOutput.write(`${error.message}\n`);
    return 1;
  }
}

// Après un appel réussi avec --commit, Nay committe hors sandbox les fichiers annoncés par l'agent.
async function finish(result, { commit, cwd, output, errorOutput, committer, meta = {} }) {
  printResult(result, output);
  if (result.status !== 'ok') {
    errorOutput.write(`${result.error ?? result.status}\n`);
    return 1;
  }
  if (!commit) return 0;
  const request = parseCommitRequest(result.text);
  if (!request) {
    output.write('Commit : aucun (pas de lignes NAY-COMMIT / NAY-FILES)\n');
    return 0;
  }
  try {
    const call = { callId: result.callId, agent: result.agent, model: result.model,
      feature: meta.feature ?? null, role: meta.role ?? null };
    output.write(`Commit : ${await committer(request, { cwd: cwd ?? process.cwd(), call })}\n`);
    return 0;
  } catch (error) {
    errorOutput.write(`Commit : échec — ${error.stderr?.trim() || error.message}\n`);
    return 1;
  }
}

function printResult(result, output) {
  const duration = `${(result.durationMs / 1000).toFixed(1)}s`;
  output.write(`[${result.agent} · ${result.model ?? '?'}/${result.effort ?? '?'} · ${duration} · in ${result.usage.input} / out ${result.usage.output}]\n`);
  output.write(`callId : ${result.callId ?? '?'}\nsession : ${result.sessionId ?? 'inconnue'}\n`);
  if (result.text) output.write(`${result.text}${result.text.endsWith('\n') ? '' : '\n'}`);
}

function printQuotas(quotas, config, output) {
  for (const [provider, quota] of Object.entries(quotas)) {
    if (quota.status !== 'ok') {
      output.write(`${provider} : inconnu (${quota.reason})\n`);
      continue;
    }
    const windows = quota.windows.map((window) =>
      `${window.label}${window.scope ? ` ${window.scope}` : ''} ${remainingPct(window)} %`).join(' · ');
    const age = quota.measuredAt ? ` (relevé il y a ${Math.max(0, Math.floor((Date.now() - Date.parse(quota.measuredAt)) / 60000))} min${quota.stale ? ', périmé' : ''})` : '';
    output.write(`${provider} : ${windows}${age}\n`);
  }
  const unavailable = Object.keys(config.agents).map((name) => [name, isAgentAvailable(name, quotas, config)])
    .filter(([, result]) => !result.available);
  if (unavailable.length) output.write(`Agents sous leur seuil (--force pour les lancer quand même) : ${unavailable.map(([name, result]) => `${name} (${result.reason})`).join(', ')}\n`);
}

async function resumeCommand(args, { input, output, errorOutput, resumer, committer }) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: { cwd: { type: 'string' }, commit: { type: 'boolean', default: false } } });
  if (positionals.length !== 2) throw new Error(USAGE);
  const [callId, brief] = positionals;
  const text = brief === '-' ? await readStdin(input) : await readFile(brief, 'utf8');
  const prompt = values.commit ? `${text}${COMMIT_INSTRUCTIONS}` : text;
  const result = await resumer(callId, prompt, { cwd: values.cwd });
  return finish(result, { commit: values.commit, cwd: result.cwd ?? values.cwd, output, errorOutput, committer });
}
