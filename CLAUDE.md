# Règles permanentes

- Ce dépôt est une des deux éditions d'un même panel IPTV : NetCast (public) et l'autre édition du panel (privée). Toute modification faite dans l'autre édition du panel doit être reportée ici, sauf le site vitrine et l'intégration de son lecteur partenaire.
- Ce dépôt ne doit contenir aucune mention de l'autre édition du panel ni de son lecteur partenaire. La liste des mots interdits et la commande de contrôle sont dans le CLAUDE.md du dépôt privé ; lance ce contrôle sur ce dépôt avant chaque push. Jamais de fichier `HANDOVER.md` ici.
- Jamais de mot de passe, jeton, code d'accès, identifiant de line, domaine ou adresse IP réels dans le dépôt.
- Même numéro de version dans les deux éditions. À chaque version : `backend/package.json`, la ligne « Version x.y.z » du `README.md`, et une entrée en tête du `CHANGELOG.md`, en français, écrite pour un exploitant non développeur, avec l'ordre de mise à jour (main puis edges, ou main seul).
- Avant de pousser : lancer tous les tests (`cd backend && for t in test/*.test.mjs; do node --test $t; done`).
- Ne jamais versionner `node_modules`, `backend/.env`, `frontend/dist`, `frontend/dist-client`.
- Un commit « vX.Y.Z — titre », un tag `vX.Y.Z`, et une release GitHub avec l'archive installable complète (`node_modules` et les deux dossiers `dist` inclus). L'archive est fabriquée par `.github/workflows/release.yml` au push du tag : ne jamais la construire sous Windows (les `node_modules` doivent venir de Linux).
- Faire le plus petit changement qui règle le problème, et toujours dire ce qui n'a pas été vérifié.
- Répondre en français.
