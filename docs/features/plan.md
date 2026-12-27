# Fonctionnalité : enchaîner plusieurs stories

- **Branche** `feature/plan`
- **Créé par** Codex
- **Tâche** Exécuter un plan Markdown validé, avec dépendances et parallélisme borné.

## Explorateur

La commande `story` fournit le choix des agents selon les quotas et le journal utilisé par `nay wait`.

## Développeur

- `src/command.js` raccorde `nay plan` à la CLI et transmet à chaque story sa feature, son identifiant et le journal.
- `src/plan.js` lit les sections, valide le graphe avant exécution et planifie les tâches prêtes. Un échec se propage aux dépendants.
- `config/plan.json` fixe le parallélisme par défaut et le dossier des worktrees.

## Reviewer

Relecture externe en attente.

## Tests

`test/plan.test.js` exerce la CLI avec des stories simulées. Les cas couvrent le rejet avant tout appel,
les dépendances déclarées dans le désordre, le blocage transitif, le rapport et la limite de concurrence
dans des worktrees Git distincts.

## Décision finale

En mode série, les stories partagent le dossier du projet. En mode parallèle, l’orchestrateur reçoit
les noms des branches à fusionner et conserve les worktrees pour examiner les résultats.

## Fusion des dépendances

En mode parallèle, une tâche part de la branche de sa première dépendance ; les branches des
autres dépendances y sont fusionnées (`git merge --no-edit`) avant de lancer la story. Avant ce
correctif, une tâche à plusieurs dépendances partait de la base et ne voyait le code d'aucune.
Après la fusion, si le projet déclare des contrôles et que la base saine est active, un mélange
cassé s'arrête en `BASE ROUGE` avant tout appel du dev. Un conflit annule la fusion et met la tâche en `ÉCHEC`,
avec la branche « à examiner » ; ses descendants ne sont pas lancés.

La fusion passe outre `merge.ff = only`, qui refuserait toute vraie fusion. Une panne de git (signature,
identité) met aussi la tâche en `ÉCHEC`, avec le message d'erreur de git.

## Relecture

- `carbon` (via `nay run`, lecture seule) : CHANGES, 7 constats. Corrigés : `merge.ff = only`, cause de
  fusion masquée, modèles locaux affichés « retiré », fournisseur ignoré par la validation ou mal formé,
  affichage et quota des modèles locaux, tests manquants.
- Écartés par l'orchestrateur : désactiver la signature des commits et inventer une identité git (choix
  de l'utilisateur), journaliser les fusions échouées pour `nay diagnose` (le bilan donne la raison).
