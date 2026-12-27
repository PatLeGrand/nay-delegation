---
name: nay
description: Déléguer du code, de l'exploration ou de la relecture à d'autres agents IA (Sol, Terra, Luna, Hydrogen, Argon, Gemini Flash, Sonnet, Haiku…) avec la commande `nay` installée sur la machine. Met ces modèles à disposition sans imposer de parcours. À utiliser quand l'utilisateur demande de déléguer une tâche, d'appeler un de ces modèles, de faire relire par un autre modèle, de suivre ou d'attendre des agents, de lancer une story ou un plan, ou de passer par Nay.
---

# Nay : déléguer à d'autres agents

Nay met d'autres modèles à ta disposition, derrière une seule commande. **Aucun parcours n'est
imposé** : tu choisis quoi déléguer, à quel modèle, et comment vérifier. Tu peux aussi faire le
travail toi-même. Nay s'occupe de l'appel des CLI, des quotas, des commits et du journal.

`nay` est une commande installée dans le `PATH` (lien vers `<dépôt Nay>/bin/nay.js`). Si elle est
introuvable, utilise `node <dépôt Nay>/bin/nay.js` ; le dépôt est d'habitude
`~/Documents/Projets/nay-delegation`. Une seule copie de Nay par machine.

## Au début d'une session

Lance `nay guide --cwd <projet>`. Il liste les modèles disponibles (avec les rôles où l'utilisateur
les place, à titre indicatif), puis les rôles perso de l'utilisateur (adversaire, sécurité, UI…) et
les rôles du projet (ses sous-agents `.claude/agents`). Les règles de ces rôles viennent de
l'utilisateur, respecte-les :
- `toujours` : lancé sans demander ; `sur-demande` : seulement si l'utilisateur le demande ;
  `proposer` : le proposer en une ligne après le travail concerné ; `selon-diff` (rôles de projet) :
  comme `toujours`, si le diff touche les chemins indiqués.
- Règle pas encore fixée : pose la question avec les réponses proposées, enregistre le choix avec
  `nay usage <rôle> <règle> --cwd <projet>`, et ne lance pas le rôle avant.
- Sans rôle perso, rien ne change.

## Appeler un modèle : `nay run`

```bash
nay run <modèle> <brief.md|-> --cwd <projet> --feature <nom> [--role <rôle>] [--read-only | --commit]
```

- `--read-only` pour explorer ou relire.
- `--commit` pour que Nay committe : l'agent ne peut souvent pas écrire dans `.git` depuis son sandbox.
- `--effort low|medium|high|xhigh` pour changer l'effort du modèle.
- **Quota bas** : sous le seuil du modèle demandé, Nay avertit et ne lance rien (code `2`,
  `Quota bas : sol (5h : 24 % restants, seuil 25 %)`). Ce n'est pas un refus : à toi de décider.
  Relance la même commande avec `--force` pour continuer (choix de l'utilisateur, tâche courte, pas
  d'équivalent), ou prends un autre modèle. Dis à l'utilisateur ce que tu as choisi. `--force` vaut
  aussi pour `nay role`, et pour `nay story` et `nay plan` avec `--dev <agent>`.

Pour choisir : le modèle que l'utilisateur nomme, sinon celui qui convient à la tâche dans la liste
de `nay guide`. `nay quota` montre ce qui reste, `nay choose <rôle>` donne le premier modèle
disponible pour un rôle.

## Autres commandes

| Besoin | Commande |
|---|---|
| Reprendre un appel | `nay resume <callId> <retours\|-> [--commit]` (même session, contexte gardé) |
| Lancer un rôle perso | `nay role <rôle> <brief> --cwd <projet> [--diff HEAD] [--feature <nom>]` |
| Attendre sans sonder | `nay wait <callId\|storyId>...` ou `nay wait --feature <nom> [--since 10m]` |
| Comprendre un échec | `nay diagnose <callId\|storyId> [--explain]` |
| État en cours | `nay status [--project <nom>] [--feature <nom>]` |
| Quotas, choix de modèle | `nay quota`, `nay choose <rôle> [--author <agent>]` |
| Interface | `nay ui` → http://127.0.0.1:4318 |

## Facultatif : enchaîner dev et relecture

Seulement si l'utilisateur demande une story ou un plan ; ne les lance pas de toi-même.

- `nay story <brief.md|-> --cwd <projet> --feature <nom>` : un dev, les contrôles du projet
  (`.nay/checks.json`), le commit, la conformité au brief, la relecture par un **autre modèle**,
  les corrections (2 tours par défaut, `--rounds <n>`), puis les rôles perso `toujours`.
  Options : `--dev <agent>`, `--id <storyId>`, `--skip-baseline`, `--no-roles`, `--no-conformity`.
  Codes de sortie : `0` OK, `1` bloqué ou défauts restants (constats affichés ; tranche ou demande
  à l'utilisateur), `2` aucun agent disponible.
- `nay plan <plan.md> --cwd <projet> [--parallel <n>]` : plusieurs stories liées. Un titre
  `## id : titre` par tâche, ligne `Après : a, b` pour les dépendances ; en parallèle, une branche
  et un worktree par tâche, fusion manuelle.

## Projets et branches

Nay déduit tout seul le **projet** (le dépôt Git du `--cwd`, même depuis un worktree) et la
**branche** de chaque appel : rien à déclarer. Passe quand même `--feature <nom>` : c'est ce qui
regroupe les appels d'une même fonctionnalité dans `nay wait`, `nay status` et l'interface. Pour
renommer un projet : `{"name": "…"}` dans `<dépôt>/.nay/project.json`.

## Règles

- **Brief autonome** : objectif, fichiers concernés, contraintes, critère de fin, message de
  commit attendu. L'agent ne voit pas ta conversation.
- **Briefs hors du dépôt** (dossier temporaire), jamais committés.
- **En arrière-plan** si ton harness le permet : un appel dure de quelques secondes à plus de dix
  minutes. Puis `nay wait <id>` plutôt que de relire le journal en boucle. Ne relance pas une
  commande qui tourne encore.
- **Vérifie selon l'enjeu** : `nay run` ne lance ni contrôles ni relecture. À toi de passer les tests,
  de lire le diff ou de demander un avis à un autre modèle (un modèle ne relit pas son propre code).
  Après une story, ses lignes `Contrôles :` et `Revue :` suffisent, sauf mention « non vérifiés ».
- Ne committe pas ce que Nay a déjà committé (ligne `Commit :`).
- **Un seul dev par lot de fichiers** ; en parallèle, seulement sur des fichiers disjoints
  (ou `nay plan --parallel`, qui isole chaque tâche dans un worktree).
- Push, PR et fusion seulement à la demande de l'utilisateur.

## Selon le harness

- **Codex** : Nay écrit son journal hors du dossier courant et lance d'autres CLI ; lance
  **chaque** commande `nay` hors sandbox (`sandbox_permissions: "require_escalated"`,
  justification « Délégation via Nay »). La règle `prefix_rule(pattern = ["nay"], decision = "allow")`
  dans `~/.codex/rules/nay.rules` l'approuve sans question.
- **Antigravity** : lance `nay` par `run_command` avec `WaitMsBeforeAsync: 10000`, laisse les
  appels longs continuer en arrière-plan et attends-les avec `nay wait`.
- **Claude Code** : `run_in_background` pour les appels longs, puis `nay wait`.
