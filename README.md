# NetCast — Panel IPTV

Version 3.14.5 — voir `CHANGELOG.md` pour l'historique détaillé.

Panel de gestion IPTV complet : streaming live (FFmpeg → HLS/MPEG-TS), VOD films & séries (TMDB), EPG XMLTV, bouquets, lines M3U / MAC (Stalker) / Enigma2, revendeurs avec crédits, architecture Main/Edge, **espace client** (suivi d'abonnement, demandes, lecteur web), domaines multiples avec SSL automatique, et **API 100 % compatible Xtream Codes** (`player_api.php`, `get.php`, `xmltv.php`, `/live`, `/movie`, `/series`) pour IPTV Smarters, TiviMate, XCIPTV, GSE, MAG…

## Installation (Ubuntu 22.04 / 24.04 / 26.04 LTS, Debian 12 / 13)

```bash
# 1. Copiez le dossier sur le serveur (scp, rsync, git…), par exemple dans /root/iptv-panel
# 2. Lancez l'installateur : il fait TOUT (paquets, BDD, secrets, build, Nginx, systemd, tuning)
sudo bash install.sh
```

L'installateur demande la **langue du panel** (fr, en, es, it, de, nl, ar — ou `--lang xx` / `PANEL_LANG=xx` pour une installation non interactive) et affiche à la fin l'URL du panel, le login `admin` et un **mot de passe temporaire**.

À la **première connexion**, l'assistant de mise en route s'ouvre : nouveau mot de passe, puis source des données (restauration d'une sauvegarde NetCast — avec test préalable —, import depuis XUI / XC_VM / Xtream par dump SQL ou connexion MySQL directe, ou base vide), paramètres principaux (nom du panel, fuseau horaire, clé TMDB, langue, thème), e-mail SMTP, et c'est parti.

| Commande | Effet |
|---|---|
| `sudo bash install.sh` | Installation / réinstallation du serveur **main** (idempotent) |
| `sudo bash install.sh --update` | Mise à jour du code (garde `.env`, relance migrations + build) |
| `sudo bash install.sh --reset-admin` | Réinitialise le mot de passe de `admin` |
| `sudo bash install.sh --edge` | Installe un serveur **edge** (lancé automatiquement par le panel via SSH) |
| `sudo bash install.sh --restore fichier.sql.gz` | Réimporte une sauvegarde en ligne de commande (la restauration se fait normalement depuis le panel) |
| `sudo bash install.sh --migrate-main <ip> [port]` | Fait de **cette** machine le nouveau main (voir « Changer de serveur main ») |
| `sudo bash install.sh --apply-domains` | Réécrit la configuration nginx des domaines et demande les certificats SSL manquants |
| `sudo bash install.sh --uninstall` | Désinstalle le panel (service, nginx, helper, code) en **conservant** les données et la base ; `--uninstall --purge` efface aussi `/var/lib/iptv-panel`, la base et l'utilisateur système (sauvegarde de la base déposée dans `/root` avant) |

Les **edges se mettent à jour tout seuls** : après `--update` sur le main, chaque edge reçoit l'ordre `self-update` (Redis), télécharge le paquet depuis le main (`/api/agent/package.tgz`) et redémarre. Une mise à jour prend 15 à 20 s sur le main (arrêt, migrations, redémarrage des workers et reprise des flux permanents).

Après installation :

```bash
systemctl status iptv-panel          # état du service
journalctl -u iptv-panel -f          # logs
nano /opt/iptv-panel/backend/.env    # PUBLIC_URL (domaine), ports…  puis systemctl restart iptv-panel
```

Le HTTPS se gère depuis le panel (page **Domaines**) : ajoutez le domaine, pointez son DNS vers le serveur choisi, cochez « Certificat SSL » et « Forcer HTTPS ». Le certificat Let's Encrypt est demandé automatiquement (défi HTTP-01 servi par nginx, ou DNS-01 Cloudflare si un jeton est fourni) et renouvelé avant expiration ; les échecs sont retentés toutes les 15 minutes.

## Stack

| Couche | Choix | Pourquoi |
|---|---|---|
| Backend | **Node.js 22 + Fastify 5** (ESM) | Très forte concurrence sur `player_api`, pilotage natif des processus FFmpeg |
| Base | **PostgreSQL 16** | JSONB (métadonnées TMDB), `pg_trgm` pour le mapping EPG, robustesse |
| Cache | **Redis 7** | Sessions JWT, connexions actives (TTL), catalogues, rate-limit, pub/sub inter-serveurs |
| Streaming | **FFmpeg 4.x → 8** + **Nginx** | HLS sur disque/tmpfs, segments servis par Nginx via `X-Accel-Redirect` (« XCaccel ») |
| Frontend | **React 18 + Vite + TailwindCSS** | Dark mode, responsive, compilé en statique et servi par le backend (un seul processus) |

## Arborescence

```
iptv-panel/
├── install.sh                  # installateur tout-en-un
├── deploy/nginx.conf           # reverse proxy + X-Accel HLS/VOD
├── deploy/iptv-panel.service   # unité systemd
├── backend/
│   ├── migrations/001_init.sql # schéma PostgreSQL complet
│   └── src/
│       ├── server.js           # point d'entrée (main ou edge)
│       ├── config.js           # variables d'environnement
│       ├── db/                 # pool pg, migrations, création admin
│       ├── lib/                # crypto (argon2id, AES-GCM), redis, settings, geoip, logger, crud
│       ├── plugins/            # auth JWT + rôles, sécurité (banlist, whitelist, brute-force)
│       ├── routes/             # API REST du panel (/api/…)
│       ├── services/
│       │   ├── streamManager.js   # ⭐ cœur FFmpeg : start/stop, failover, auto-restart, on-demand
│       │   ├── lineAuth.js        # auth lines, connexions simultanées, ISP/VPN/pays
│       │   ├── loadBalancer.js    # choix du serveur main/edge
│       │   ├── epgService.js      # parseur XMLTV streaming + auto-mapping
│       │   ├── tmdbService.js     # TMDB + nettoyage de titres, détection SxxEyy
│       │   ├── vodImport.js       # imports massifs M3U / CSV / dossier
│       │   ├── serverService.js   # stats CPU/RAM/réseau, SSH, installation / promotion d'un edge
│       │   ├── domainService.js   # nginx server_name, certificats SSL, HTTPS forcé (helper)
│       │   ├── edgeProxy.js       # relais HTTP entre serveurs selon Services
│       │   ├── domainRedirect.js  # redirections 301 par domaine, services autorisés par hôte
│       │   └── cron.js            # expirations, purges, rétentions
│       ├── lib/servicesConfig.js  # Services : qui héberge quoi, quels domaines desservent quoi
│       └── xtream/
│           ├── playerApi.js    # ⭐ player_api.php, get.php, xmltv.php
│           ├── playback.js     # ⭐ /live /hls /movie /series, relais TS, X-Accel
│           └── stalker.js      # portail MAG / Stalker minimal
├── deploy/iptv-panel-helper    # commandes système (sudo) : nginx, SSL, force-https, self-update…
└── frontend/
    ├── src/components/         # Layout, DataTable (tableau + vue cartes), UI (Modal, Toggle, MultiSelect…)
    ├── src/pages/              # Dashboard, Streams, Lines, Vod, Epg, Bouquets, Servers, Domains, Services, Requests, Users, System…
    └── src-client/             # espace client (SPA séparée, build dist-client)
```

## Architecture Main / Edge

```mermaid
flowchart TB
  ADM["Admins, revendeurs<br/>panel React"]
  CLI["Espace client<br/>portail + lecteur web"]
  APP["Applications IPTV, MAG, Enigma2, restreamers<br/>API Xtream Codes, portail Stalker, M3U"]

  subgraph MAIN["MAIN"]
    NG["nginx :80 / :443<br/>TLS, fichiers statiques, X-Accel (segments HLS, VOD)"]
    WK["Workers HTTP (Fastify 5)<br/>API, Xtream, lecture, WebSocket"]
    PR["Processus principal<br/>moteur FFmpeg, planificateurs, RPC"]
    PG[("PostgreSQL 16<br/>toutes les données durables")]
    RD[("Redis<br/>connexions, caches, messages")]
    NG --> WK
    WK --> PR
    WK --> PG
    WK --> RD
  end

  subgraph EDGE["EDGE (1 à n)"]
    ENG["nginx :80 / :443<br/>segments HLS servis du disque"]
    EWK["Workers + principal<br/>lecture, relais .ts, FFmpeg local"]
    DSK[("Disque<br/>HLS, archive catch-up, VOD")]
    ENG --> EWK
    EWK --> DSK
  end

  SRC["Sources des fournisseurs<br/>liste blanche IP : seuls le main et les edges peuvent les lire"]

  ADM --> NG
  CLI --> NG
  APP -- "API, playlist, redirection 302" --> NG
  APP -- "flux .ts / .m3u8" --> ENG
  EWK -- "PostgreSQL, Redis, routes /internal/ (jeton + IP de serveur)" --> WK
  SRC -- "FFmpeg" --> PR
  SRC -- "FFmpeg" --> EWK
```

Le main répond à l'API et redirige la lecture vers l'edge choisi par la répartition de charge. Chaque serveur tire lui-même la source des chaînes qu'il diffuse. Il n'existe qu'une base PostgreSQL et un Redis, sur le main.

Sur chaque serveur :

* **Service systemd** : `iptv-panel.service` lance `backend/src/server.js` en mode cluster Node 22. Un assistant root séparé, `iptv-panel-helper`, exécute les opérations système (certificats, nginx, réseau).
* **Processus principal** : applique les migrations au démarrage, puis lance les workers. Porte le moteur de flux (un FFmpeg par chaîne), les planificateurs et le RPC que les workers appellent.
* **Workers HTTP** : Fastify 5 sur le socket `/run/iptv-panel/api.sock`, derrière nginx. Servent l'API du panel, l'API Xtream, la lecture et le WebSocket du tableau de bord.
* **Réglages** : stockés en base, mis en cache dans chaque processus, rechargés par le message Redis `settings:changed`. Pas de redémarrage pour un changement de réglage.

Services externes appelés par le main : TMDB (fiches films et séries), DB-IP (géolocalisation), listes d'ASN X4BNet (datacenters, VPN), SMTP, Web Push, webhook Discord, Let's Encrypt.

Document complet (planificateurs, parcours d'un flux, suivi des connexions, données, modules, interfaces) : [`docs/architecture.html`](docs/architecture.html).

* Le **main** héberge le panel, PostgreSQL, Redis, et diffuse lui aussi.
* Un **edge** exécute le même binaire avec `EDGE_MODE=true` : il se connecte à la base et au Redis du main, diffuse les flux, sert les fichiers VOD, et peut **héberger l'espace client** (réglé dans Services). Le panel admin et l'API de l'espace client restent sur le main ; un edge relaie ce qu'il n'héberge pas.
* Le panel installe un edge **via SSH** (Serveurs → Installer) : téléchargement du paquet depuis le main, `install.sh --edge`, service systemd.
* **Load balancing** : à chaque demande de lecture, le serveur choisit celui qui fait déjà tourner le flux, sinon le moins chargé parmi ceux autorisés (`server_ids`, `weight`, `max_clients`) et redirige (302).
* Sur le main, PostgreSQL (5432) et Redis (6379) ne sont ouverts qu'aux IP des edges (fait automatiquement par le panel : `ufw`, `pg_hba.conf`, Redis) ; « Réparer l'accès » réaligne un edge dont l'IP ou les identifiants ont changé.

## Moteur de streaming

* Un processus FFmpeg par flux → HLS (`/var/lib/iptv-panel/hls/<id>/`, monté en **tmpfs** si ≥ 4 Go de RAM).
* **Failover** entre sources (liste ordonnée), **auto-restart** avec back-off, compteur et dernière erreur visibles dans le panel.
* **Sources plateformes** : un lien de page YouTube / Twitch / Dailymotion / Kick… collé tel quel est résolu en flux direct par `yt-dlp` à chaque démarrage (installé et mis à jour automatiquement).
* **On-demand** : démarré à la première requête, arrêté après `on_demand_idle_timeout` secondes sans client. **Permanent** : relancé au boot.
* **Profils de transcodage** (copy, 720p, 1080p, AAC…) modifiables ; arguments FFmpeg personnalisés par flux (NVENC/QSV/VAAPI possibles).
* Sorties : `.m3u8` (HLS, segments via Nginx X-Accel) et `.ts` (flux MPEG-TS continu relayé à partir des segments).
* `ffprobe` pour l'analyse des sources (codecs, résolution, FPS réels, débit **mesuré** sur 6 s quand la source ne le déclare pas) et des fichiers VOD ; sources éditables et réordonnables, scan avant enregistrement.
* **FPS forcé** (50 Hz annoncés correctement aux lecteurs), **mode faible latence** par line (préchargement réduit), modes par serveur (actif / on-demand / non diffusé), load balancing `clients` / `bandwidth` / `order` / `round_robin` avec priorité géographique.
* Vue **cartes** sur mobile pour Streams / Radios (sans défilement horizontal), basculable sur grand écran.

## Sécurité

* Argon2id pour les mots de passe, JWT access (15 min) + refresh rotatif (Redis), **2FA TOTP** pour tous les comptes du panel.
* Rôles SuperAdmin / Admin / Reseller / Sub-Reseller avec portée hiérarchique (un revendeur ne voit que sa descendance).
* Banlist IP (CIDR, permanente ou temporaire), **whitelist IP du panel**, blocage User-Agent, blocage ISP/ASN et datacenters/VPN (GeoLite2), pays forcé par line.
* Anti brute-force (panel + lines) avec ban automatique, rate-limit global (Redis), quota strict de **connexions simultanées** (heartbeat Redis 30 s, changement de chaîne sur le même appareil sans double comptage), kill des connexions depuis le panel, expiration automatique.
* Secrets SSH/TOTP chiffrés AES-256-GCM, journal d'audit de toutes les actions.
* **Permissions granulaires** par utilisateur du panel (démarrer/arrêter, redémarrer, modifier, supprimer, logs, VOD, lines…) en plus des rôles.

## API Xtream (clients)

```
URL      : http://<serveur>          Username / Password : ceux de la line
M3U      : /get.php?username=U&password=P&type=m3u_plus&output=ts
EPG      : /xmltv.php?username=U&password=P
Portail  : http://<serveur>/c/       (lines de type MAC)
```

Actions `player_api.php` supportées : `get_live_categories`, `get_vod_categories`, `get_series_categories`, `get_live_streams`, `get_vod_streams`, `get_series`, `get_series_info`, `get_vod_info`, `get_short_epg`, `get_simple_data_table`, plus `user_info`/`server_info` sans action.

## Services, domaines et hébergement

* **Services** (menu admin) : pour chaque service — *Espace client*, *API & flux Xtream*, *Panel admin* — vous choisissez **où il est hébergé** (un serveur pour l'espace client, un ou plusieurs pour l'API & flux, toujours le main pour le panel) et **quels domaines le desservent**. Un domaine non coché ne sert pas le service ; un serveur non coché ne le sert pas. Un domaine qui pointe vers un serveur qui n'héberge pas le service est relayé de façon transparente vers le bon serveur.
* **Domaines** : nom, serveur vers lequel pointe le DNS, certificat SSL, HTTPS forcé, redirection 301 vers un autre domaine, note. Les revendeurs peuvent demander leurs propres domaines (white-label), approuvés par un admin.
* Le panel reste toujours accessible par l'**IP du main** quels que soient les domaines configurés (porte de secours).

## Espace client

* **Espace client** (`/client/` ou son propre domaine, mise en page personnalisable par blocs) : connexion avec les identifiants de la line, suivi de l'abonnement, demandes de films / séries (TMDB) et signalements, préférences e-mail, **mode faible latence** (préchargement réduit, défini par l'admin), lecteur web par jeton.
* **Demandes** (panel) : regroupées par titre TMDB (×N), passage automatique en « ajouté » quand le film est ajouté, auto-clôture, quotas par line.

## Langues

L'interface est disponible en **français, anglais, espagnol, italien, allemand, néerlandais et arabe** (affichage droite-à-gauche). La langue par défaut du panel se choisit à l'installation puis dans Paramètres → Général ; chaque utilisateur peut choisir la sienne dans le menu (page de connexion et bas du menu latéral). Les dictionnaires sont dans `frontend/src/locales/<lang>.json` (clés = textes français) : ajouter une langue = ajouter un fichier et une entrée dans `frontend/src/lib/i18n.js`.

## Sauvegardes et restauration

* Sauvegardes automatiques (`pg_dump` compressé), rétention locale, envoi **SFTP** optionnel (Paramètres → Sauvegardes).
* **Restauration** depuis le panel : sauvegardes locales, sauvegardes distantes (SFTP : liste, rapatriement) ou fichier uploadé. Chaque sauvegarde peut être **testée** (restauration à blanc dans une base temporaire) avant la restauration réelle, qui remplace toutes les données puis rejoue les migrations et purge les caches. Un dump provenant d'un autre panel est reconnu et redirigé vers l'import.

## Serveurs (edges)

* **Ajout simplifié** : IP, port SSH, mot de passe root ou clé privée SSH → « Tester la connexion » → « Ajouter et installer ». Le panel installe l'edge via SSH et affiche le journal.
* À la fin de l'installation, un assistant propose le **domaine**, le certificat **SSL** (Let's Encrypt), le **nombre maximal de clients** et la **bande passante maximale** (Mbps) ; ces limites sont respectées par le répartiteur de charge (un serveur saturé n'est plus choisi tant qu'un autre est disponible).
* Le formulaire complet (ports, GeoIP, priorité, tmpfs HLS, SSH…) reste accessible en modification.

## Boîte VOD et dossiers sur les serveurs

* La **Boîte VOD** regroupe les films / épisodes découverts sur des **pages web surveillées** et sur des **dossiers surveillés** situés sur n'importe quel serveur du panel (main ou edge, via SSH). Chaque dossier a un type (films / séries / auto), une option **source directe**, un **ajout automatique** optionnel, des catégories ; sous-menus par page et par dossier avec compteurs à valider / validés / ignorés.
* Ajout manuel d'un film ou d'épisodes : bouton **Parcourir un serveur** (navigateur de fichiers : serveur, dossiers, sélection multiple, « tout sélectionner » pour une saison entière, saison / numéros détectés dans les noms de fichiers).
* Bouquets par défaut à l'ajout (bouquet principal + Movies Only / Séries Only), filtrage des entrées parasites, édition en masse des films.

## Compatibilité API

* **Xtream Codes** (lecteurs) : `player_api.php`, `get.php`, `xmltv.php`, `/live`, `/movie`, `/series`, `/timeshift`, mode jeton pour les restreamers.
* **API d'administration legacy** (`api.php?api_key=…&action=…`) au format des panels Xtream classiques, pour les outils tiers.
* Portail **MAG / Stalker** (`/c/`) et **Enigma2**.


## Changer de serveur main

Depuis le panel : Serveurs → carte de l'edge → icône couronne « Promouvoir en main » (tout se fait par SSH, journal en direct). En ligne de commande : le nouveau main peut être une machine neuve **ou un edge existant** (il est alors « promu » : PostgreSQL et Redis y sont installés, sa fiche serveur est fusionnée dans le main #1). Tout se fait depuis le **nouveau** serveur, l'ancien main n'est pas modifié.

```bash
# machine neuve seulement : installer d'abord le panel
sudo bash install.sh
# puis, dans les deux cas (IP de l'ancien main, port SSH facultatif) :
sudo bash install.sh --migrate-main 203.0.113.10 [22]
```

Ce que fait `--migrate-main` : sauvegarde de la base de l'ancien main (`pg_dump` par SSH), copie de `/var/lib/iptv-panel` (VOD, archives, logos ; `hls/` exclu) par rsync (reprise possible si interrompu), reprise des secrets (`ENCRYPTION_KEY`, `JWT_SECRET`, `PUBLIC_URL`), import de la base et migrations, réécriture des références serveur (main #1 = nouvelle IP ; si la machine était un edge, flux / VOD / lines forcées / domaines / relais réécrits vers 1), redémarrage, puis **réalignement automatique de chaque edge** par SSH (`DATABASE_URL`, `REDIS_URL`, `MAIN_URL`, ouverture PostgreSQL / Redis à son IP).

Ensuite : faire pointer les DNS des domaines vers la nouvelle IP, puis Domaines → « Appliquer » (ou `sudo bash install.sh --apply-domains`) pour obtenir les certificats SSL ici — sans action, le renouvellement quotidien les re-demande dès que les DNS répondent. Quand tout est vérifié, arrêter l'ancien main : `systemctl disable --now iptv-panel`.

## Catch-up (timeshift)

* **Enregistrement** : un archiveur FFmpeg par chaîne archivée écrit un fichier MPEG-TS par minute (`<epoch>.ts`) dans le dossier des archives ; copie de la source ou réencodage (Légère / Forte), charge CPU réglable (Normale / Réduite / Minimale), priorité basse.
* **Lecture** (`/timeshift/user/pass/durée/AAAA-MM-JJ:HH-MM/id.ts`, `/streaming/timeshift.php`) : enchaînement direct des fichiers minute, sans FFmpeg, avec `Content-Length` et `Range` ; horodatages recalés à la volée si nécessaire. Programme non terminé : lecture « en suivi » (les nouvelles minutes sont envoyées au fur et à mesure jusqu'à la fin du programme).
* **Stockage** (Paramètres → Replay) : réglé **par serveur** — dossier local (chemin libre) ou **SFTP distant** monté par sshfs (service `iptv-archive-sftp`, point de montage `/mnt/iptv-archive`). Connexion SFTP par clé SSH propre au serveur : le mot de passe ne sert qu'une fois à déposer la clé et n'est pas enregistré ; reconnexions espacées pour ne pas déclencher fail2ban. L'onglet liste aussi les chaînes en replay, leur durée de conservation et la place occupée. Commandes : `iptv-panel-helper archive-status | archive-umount | archive-dir <chemin>`.

## Import XUI / XC_VM en ligne de commande

```bash
cd /opt/iptv-panel/backend && node src/cli/xui-import.js /root/xui.sql.gz
```

Avancement affiché en direct ; arrêt à la première erreur (rapport dans `<dump>.import-erreur.txt`, code de sortie 1) ; relancer reprend sans doublons. `--help` liste les options (`--continue-on-error`, `--new-ids`, `--no-vod`…).
