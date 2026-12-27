# Fonctionnalité : avertir au lieu de refuser sous le seuil de quota

- **Branche :** feature/quota-avertir
- **Créé par :** orchestrateur
- **Tâche :** quand le modèle demandé est sous son seuil de quota, avertir l'orchestrateur et lui laisser le choix de continuer (`--force`).

## Explorateur

Avant : `nay story --dev` et `nay plan --dev` s'arrêtaient sur « est indisponible » sans raison ni moyen de continuer ; `nay quota` affichait « Agents indisponibles » ; `nay run` ne vérifiait rien ; un dev écarté par Nay pour son quota n'était pas signalé.

## Développeur

- `src/command.js` : `nay run` vérifie le quota du modèle demandé ; `--force` sur `run`, `story --dev` et `plan --dev` ; avertissement en code 2 ; libellé de `nay quota`.
- `src/roleCommands.js` : `nay role --force` quand tous les modèles du rôle sont sous leur seuil.
- `src/quota/index.js` : `readProviderQuota` (un seul fournisseur lu) ; le seuil figure dans la raison.
- `src/delegation.js`, `src/story.js` : raison du quota dans les agents écartés, y compris le dev d'une story.
- Skill, README et `nay guide` : la décision revient à l'orchestrateur.
- Coût : `nay run` sur un modèle agy lit d'abord son quota (environ 2 s) ; rien de notable pour Codex et Claude.

## Reviewer

- Pas encore relu.

## Tests

- `test/lowQuota.test.js` : avertissement sans lancement, `--force`, portée limitée au dev imposé, plan, rôle, story.
- Ma décision : en attente.

## Décision finale

- En attente.
