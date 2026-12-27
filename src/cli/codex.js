import { isSessionId } from '../session.js';
import { readConfig } from '../config.js';
import { isProviderName } from '../agents.js';
import { toolDescriptor } from './events.js';
import { emptyUsage, failResult } from './usage.js';

// skipPermissions : sandbox levé en écriture, contrôlé en amont (worktree Git lié uniquement).
// provider : fournisseur de modèles de Codex (ex. « ollama », intégré). Un modèle local a peu de
// contexte : on ignore la config perso (plugins, MCP) et on coupe les fonctions qui gonflent la
// requête (~67 000 jetons sinon, ~5 600 ainsi).
export const LOCAL_DISABLED_FEATURES = ['apps', 'browser_use', 'browser_use_external', 'computer_use',
  'image_generation', 'multi_agent', 'plugins', 'goals', 'hooks', 'in_app_browser'];

export function buildArgs({ model, effort, mode = 'write', cwd, outputFile, resume, skipPermissions = false, provider }) {
  const sandbox = mode !== 'write' ? 'read-only' : skipPermissions ? 'danger-full-access' : 'workspace-write';
  // Le nom est inséré dans une valeur TOML : un guillemet y ajouterait d'autres réglages.
  if (provider !== undefined && !isProviderName(provider)) throw new Error(`Fournisseur invalide : ${provider}`);
  const providerArgs = provider ? ['--ignore-user-config',
    ...LOCAL_DISABLED_FEATURES.flatMap((feature) => ['--disable', feature]),
    '-c', `model_provider="${provider}"`] : [];
  if (resume) return ['exec', 'resume', '--json', '--skip-git-repo-check', '-m', model,
    '-c', `model_reasoning_effort=${effort}`, ...providerArgs, '-c',
    `sandbox_mode="${sandbox}"`, '-o', outputFile, '--', resume, '-'];
  return ['exec', '--json', '--skip-git-repo-check', '-C', cwd, '-m', model,
    '-c', `model_reasoning_effort=${effort}`, ...providerArgs, '-s', sandbox, '-o', outputFile, '-'];
}

export function parseResult(stdout, outputText = '') {
  const usage = emptyUsage();
  let failure;
  let completed = false;
  let parsed = 0;
  let parseError;
  for (const line of stdout.split('\n').filter((line) => line.trim())) {
    let event;
    try {
      event = JSON.parse(line);
      parsed += 1;
    } catch (error) {
      // Une ligne de diagnostic sur stdout ne doit pas faire échouer un appel valide.
      parseError ??= error;
      continue;
    }
    if (event.type === 'turn.failed' || event.type === 'error') {
      failure = event.error?.message || event.message || 'Échec Codex';
    }
    if (event.type !== 'turn.completed') continue;
    completed = true;
    const tokens = event.usage ?? {};
    usage.input += tokens.input_tokens ?? 0;
    usage.cachedInput += tokens.cached_input_tokens ?? 0;
    usage.output += tokens.output_tokens ?? 0;
    usage.thinking += tokens.reasoning_output_tokens ?? 0;
  }
  // Le cache est inclus dans input, et la réflexion dans output chez Codex.
  usage.total = usage.input + usage.output;
  const result = { text: outputText, usage };
  if (!parsed && parseError) throw Object.assign(parseError, { result });
  if (failure) failResult(failure, result);
  if (!completed) failResult('Réponse Codex incomplète : aucun événement turn.completed reçu', result);
  return result;
}

export function toEvents(rawEvent, config = readConfig('events')) {
  if (rawEvent?.type === 'turn.completed') {
    return [{ kind: 'usage', usage: parseResult(JSON.stringify(rawEvent)).usage }];
  }
  const item = rawEvent?.item;
  if (!item) return [];
  if (item.type === 'agent_message' && rawEvent.type === 'item.completed') return [{ kind: 'message', text: item.text }];
  if (!Object.hasOwn(config.tools, item.type) || !['item.started', 'item.completed'].includes(rawEvent.type)) return [];
  const tool = toolDescriptor(item.id, item.type, item, config);
  if (rawEvent.type === 'item.started') return [{ kind: 'tool_start', tool }];
  return [{ kind: 'tool_end', tool, ok: item.status !== 'failed' && (item.exit_code == null || item.exit_code === 0),
    ...(item.exit_code != null ? { exitCode: item.exit_code } : {}), output: item.aggregated_output ?? '' }];
}

export function sessionIdFrom(event) {
  const id = event?.type === 'thread.started' ? event.thread_id : undefined;
  return isSessionId(id) ? id : undefined;
}
