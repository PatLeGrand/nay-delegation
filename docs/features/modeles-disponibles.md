# Fonctionnalité : modèles à disposition, sans parcours imposé

- **Branche :** feature/modeles-disponibles
- **Créé par :** orchestrateur
- **Tâche :** ne plus imposer `nay story` à l'orchestrateur ; Nay met les modèles à disposition et l'orchestrateur choisit.

## Développeur

- `src/roles.js`, `src/roleCommands.js` : `nay guide` liste les modèles configurés (modèle, effort, CLI ou fournisseur, rôles indicatifs tirés de la délégation) et présente `nay run` ; `nay story` et `nay plan` deviennent facultatifs, à la demande de l'utilisateur.
- `skills/nay/SKILL.md` : `nay run` en premier, story et plan dans une section facultative, vérification laissée à l'orchestrateur.
- `README.md`, `docs/installation.md` : même présentation.
- Inchangé : les commandes `nay story` et `nay plan`, et les règles des rôles perso et de projet.

## Reviewer

- Pas encore relu.

## Tests

- `test/roles.test.js` : absence de parcours imposé, liste des modèles et de leurs rôles.
- Ma décision : en attente.

## Décision finale

- En attente.
