// Un onglet caché ne demande rien au serveur : la relecture des quotas lance le CLI agy.
// La fonction renvoyée exécute la tâche si la page est visible ; sinon elle la saute, et
// `onReturn` remet tout à jour, une seule fois, quand la page redevient visible.
export function createVisibilityGate(page, onReturn) {
  let missed = false;
  page.addEventListener('visibilitychange', () => {
    if (page.hidden || !missed) return;
    missed = false;
    onReturn();
  });
  return (task) => {
    if (page.hidden) missed = true;
    else task();
  };
}
