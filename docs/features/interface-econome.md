# Fonctionnalité : interface économe

- **Branche :** feature/interface-econome
- **Créé par :** orchestrateur
- **Tâche :** réduire ce que `nay ui` consomme sans que personne ne la regarde.

## Explorateur

Mesures de l'orchestrateur : au repos, le serveur occupe environ 32 Mo. Le pic d'environ 1,2 Go au démarrage vient de `agy models` (surtout du cache disque). Page ouverte, tout est relu toutes les 15 s, même onglet caché, et `agy -p /usage` est relancé environ toutes les 2 min (jusqu'à 280 Mo et 0,6 s de CPU). Lancé avec la session, le service interroge `agy` avant l'ouverture du trousseau : « Please sign in », catalogue agy figé depuis le 18/12.

## Développeur

- `ui/js/visibility.js`, `ui/app.js` : onglet caché, plus de rafraîchissement périodique, ni après un événement, ni de l'appel ouvert ; une mise à jour complète au retour si quelque chose a été sauté. Le flux SSE reste ouvert pour ne perdre aucun événement.
- `src/models/catalog.js`, `src/server/agents.js`, `src/server/app.js`, `config/models.json` : catalogue relu à l'ouverture de la page et non plus au démarrage, seulement s'il a plus de `maxAgeHours` (`retryAfterHours` après un échec) ou si la liste Claude a changé. L'actualisation manuelle est inchangée.

## Reviewer

- Pas encore relu.

## Tests

- `test/ui.test.js` : tâches sautées onglet caché, une seule mise à jour au retour.
- `test/models.test.js` : catalogue récent, ancien, en échec, liste Claude changée ; vérification déclenchée par `GET /api/models`.
- Ma décision : en attente.

## Décision finale

- En attente.
