# Historique des versions — NetCast

## [3.25.0] — 2026-12-27 — Droits des revendeurs information par information

**Ordre de mise à jour : le main seul.** Rien à faire sur les edges. Aucune modification de la base de données : pas de migration, les nouveaux réglages s'ajoutent à ceux qui existent.

### ⚠ À lire avant de mettre à jour : ce qui devient masqué
Après la mise à jour, **les revendeurs et sous-revendeurs ne voient plus**, tant que vous ne l'avez pas recoché :
- les **liens sources** des flux, des films et des épisodes, les **chemins de fichiers**, les notes et les réglages FFmpeg d'un flux, le journal brut d'un flux ;
- les **serveurs** : serveurs qui diffusent un flux, serveur qui héberge un film, serveur qui sert une connexion ;
- les **adresses, ports, domaines et accès des serveurs** (même avec le droit « Gérer les serveurs ») ;
- le **texte complet des journaux** du panel (il peut contenir un lien source, un nom de serveur, une adresse IP) : seuls la date, le niveau et l'origine restent visibles ;
- l'**adresse des sources EPG** (elle contient souvent les identifiants du fournisseur) : réservée au droit « Gérer l'EPG » ;
- la **note admin d'une line** : elle n'est plus envoyée aux revendeurs, qui gardent leur propre note.

Tout le reste (spectateurs, durée de fonctionnement, qualité, replay, bouquets, connexions de leurs lines, statistiques) reste visible comme avant, et se règle maintenant case par case.

**Admins et superadmins : rien ne change.**

**Sous-revendeurs : nouvelle règle.** Un sous-revendeur n'a jamais un droit que son revendeur n'a pas. Si vous aviez donné à un sous-revendeur un droit que son revendeur n'a pas, il le perd : donnez-le aussi au revendeur.

### Des sous-droits sous chaque droit « Voir… »
Un droit « Voir… » décoché masque tout. Coché, chaque information se règle séparément. Liste complète (★ = masqué par défaut) :

**Streams → Voir les flux**
- Nombre de spectateurs
- Durée de fonctionnement et état détaillé (redémarrages, source en cours)
- ★ Liens sources, fournisseur et notes
- ★ Serveurs qui diffusent
- Informations techniques (codec, débit, résolution, images par seconde)
- Réglages de replay et taille d'archive
- Bouquets et catégories
- Le journal du flux reste le droit existant « Voir les logs et l'historique des redémarrages » ; le journal brut demande en plus « Liens sources ».

**VOD → Voir le catalogue VOD** (films, séries, épisodes)
- ★ Liens sources et chemins de fichiers
- ★ Serveur qui héberge
- Informations techniques (format, durée)
- Bouquets et catégories

**Serveurs → Gérer les serveurs**
- ★ Adresses, ports, domaines et accès des serveurs
- Charge des serveurs (processeur, mémoire, débit, spectateurs)

**Logs → Consulter les logs du panel**
- ★ Texte complet des journaux

**Lines et connexions** (pages ouvertes à tous les revendeurs)
- Connexions en cours de ses lines (tableau de bord, fiche d'une line)
- Pays, opérateur et appareil des connexions
- ★ Serveur qui sert chaque connexion
- Historique de lecture et statistiques d'une line

**Statistiques (Audience)**
- Audience des chaînes
- Statistiques de lecture des films et séries
- Classement et habitudes des lines
- En direct
- Chiffres de tout le panel (bilan global, taille du catalogue)

Le fournisseur n'est pas un champ à part dans le panel : il n'apparaît que dans les liens sources, l'adresse EPG, les messages d'erreur et les journaux. Ces quatre endroits sont couverts par les cases ★ ci-dessus.

### Le masquage se fait sur le serveur
Une information non autorisée n'est **jamais envoyée au navigateur** : elle est retirée de la réponse du serveur, en un seul endroit, pour toutes les pages à la fois (listes, fiches, recherche globale, tableau de bord, journaux, mises à jour en temps réel, API par clé). Elle ne peut servir ni au tri, ni au filtre, ni à la recherche. À l'écran, la colonne ou le bouton correspondant disparaît.

### Fuites corrigées au passage
Ces défauts existaient avant cette version :
- l'état de tous les flux (spectateurs, serveur, dernière erreur) était lisible par un revendeur sans le droit « Voir les flux » ;
- la liste des serveurs, avec adresse et nom d'utilisateur SSH, était lisible avec « Voir les flux » ou « Voir le catalogue VOD » ;
- les listes acceptaient un tri ou un filtre sur n'importe quelle colonne, ce qui permettait de deviner une valeur cachée ;
- le message temps réel envoyait le nom de chaque serveur à tous les comptes ;
- l'API par clé renvoyait l'adresse IP des clients aux revendeurs ;
- les statistiques pouvaient servir à un revendeur un résultat calculé pour un admin ;
- la liste des spectateurs d'un flux montrait les lines des autres revendeurs ;
- le tableau de bord d'un revendeur affichait le total des connexions de tout le panel.

### Comment régler
- **Gestion → Utilisateurs → modifier un compte**, ou **Sécurité & accès → Groups & Permissions → modifier un groupe**.
- Sous chaque droit « Voir… » : lien **« Informations affichées (5/7) »** pour déplier, cases à cocher, **Tout / Rien** par bloc. Les cases ★ portent la mention « sensible ».
- L'héritage ne change pas : droits du groupe, puis exceptions sur le compte ; le bouton pour revenir aux droits du groupe est conservé.

### Voir le panel comme un compte
Nouveau bouton **œil** dans Gestion → Utilisateurs, réservé au superadmin : il ouvre dans un nouvel onglet le panel tel que le compte le voit, sans son mot de passe. C'est une **lecture seule** : toute action est refusée par le serveur, un bandeau le rappelle, l'aperçu s'arrête au bout de 15 minutes ou avec « Quitter l'aperçu ». Chaque utilisation est écrite dans le journal d'audit (« user.view_as »).

### Limites connues
- Un revendeur qui a des domaines à lui voit toujours le nom et l'adresse des serveurs dans la page Domaines : il en a besoin pour régler son DNS.
- Un changement de droits s'applique en 30 secondes au plus ; les mises à jour en temps réel le prennent à la prochaine ouverture du panel.
- Les nouveaux libellés ne sont pas traduits : ils s'affichent en français dans toutes les langues.
## [3.24.0] — 2026-12-27 — Historique des connexions rapide, revendeurs visibles dans « Admins & Resellers »

**Ordre de mise à jour : le main seul.** Rien à faire sur les edges. Aucune modification de la base de données : ni migration, ni index à construire.

### Connexions → Historique : plus de recherche qui tourne dans le vide
**Cause.** L'historique compte plusieurs millions de lignes. Trois filtres obligeaient à relire toute la table à chaque recherche : l'adresse IP, le nom de la chaîne et la recherche par line partielle. Chaque page commençait en plus par un comptage des résultats. Et comme une recherche repart à chaque mot tapé, plusieurs lectures complètes tournaient en même temps : d'où les « Recherche trop longue (20 s) ».

**Ce qui change à l'écran :**
- **Les dernières 24 heures par défaut**, avec quatre raccourcis : **1 h, 24 h, 7 j, 30 j**. Les champs « Du » / « Au » restent disponibles pour une période précise ; ils prennent le pas sur les raccourcis.
- **« plus de 100 résultats »** au lieu d'un nombre exact : le panel ne compte plus, il lit la page demandée. Le nombre exact s'affiche quand tout tient sur les pages déjà ouvertes.
- **Pages suivante / précédente** : la page suivante reprend exactement où la précédente s'arrête, même si de nouvelles connexions arrivent entre-temps (aucune ligne en double, aucune ligne sautée). Il n'y a plus de « Page 3 / 87 ».
- Un message clair quand il n'y a rien sur la période, avec le conseil d'élargir.

**Les filtres donnent les mêmes résultats qu'avant** (line, chaîne ou film, IP entière ou début d'IP, opérateur, user-agent, type, dates) : vérifié ligne à ligne contre l'ancienne recherche. Seule nouveauté : sans période choisie, la recherche porte sur 24 h au lieu de tout l'historique — cliquez sur « 30 j » pour chercher plus loin.

**Mesures** sur une base d'essai de 10 millions de connexions sur 30 jours (serveur de test à 2 cœurs, réglages PostgreSQL du main) :

| Recherche | Avant | Après |
|---|---|---|
| Ouverture, sans filtre | 5 ms | 3 ms |
| Line (nom entier) | 16 ms | 4 ms |
| Line (début de nom, 100 lines) | 0,9 s | 5 ms |
| Adresse IP entière | 3,7 s | 3 ms |
| Début d'adresse IP | 1,9 s | 3 ms |
| Nom d'une chaîne | 6,3 s | 6 ms |
| Type (film, série) | 3 à 10 ms | 3 à 9 ms |
| User-agent ou opérateur, 30 jours | 2 à 577 ms | 1 à 263 ms |
| User-agent de 2 lettres qui n'existe pas, 30 jours | 8,7 s | 4,6 s |
| Page 50 | 15 ms | 3 ms |

Le seul cas encore lent est un user-agent ou un opérateur de **une ou deux lettres** qui n'existe nulle part : tapez au moins trois lettres, la recherche redevient immédiate.

**Ce qui ne change pas :** l'enregistrement des connexions (aucun index ajouté, donc aucun ralentissement à l'écriture), la durée de conservation de l'historique, la limite de 20 secondes par recherche, et la règle « jamais plus d'un cœur pour l'historique » (pas de calcul en parallèle : il n'apportait rien dans les mesures).

**Pour les intégrations (API) :** `GET /api/security/activity` accepte maintenant `range` (`1h`, `24h`, `7d`, `30d`, `all`) et `cursor` (la valeur `next` de la réponse précédente). Sans `from`, `to` ni `range`, la réponse couvre les dernières 24 h : ajoutez `range=all` pour retrouver l'ancien comportement. Le champ `total` n'est plus un comptage : c'est le nombre de lignes renvoyées ; `more` indique qu'il existe une suite. La recherche libre `q` reconnaît une adresse IP, sinon cherche un nom de line ou de chaîne.

### Sécurité & accès → Admins & Resellers : les revendeurs y sont
**Cause.** Cette page ne gardait que les comptes admin et superadmin. Un revendeur créé depuis cette page n'y apparaissait donc pas : il fallait aller dans « Utilisateurs » pour le voir.

- La page affiche maintenant **superadmins, admins, revendeurs et sous-revendeurs**.
- **Filtre par rôle** en tête de liste, avec le nombre de comptes de chaque rôle. Le même filtre est disponible dans « Utilisateurs ».
- **Un compte créé apparaît tout de suite en première ligne**, même si un filtre ou une recherche était en cours (ils sont remis à zéro à la création).
- Les droits ne changent pas : chacun ne voit que les comptes qu'il avait déjà le droit de voir (un revendeur : ses sous-revendeurs).

À savoir : pour un admin, « Admins & Resellers » et « Gestion → Utilisateurs » affichent désormais la même liste. Le menu n'a pas été modifié.

## [3.23.0] — 2026-12-27 — Sécurité : troisième base ASN (ip2asn), simulation avant activation, user-agents autorisés en deux modes

**Ordre de mise à jour : le main d'abord, puis chaque edge.** Le main prépare la base de données et distribue la nouvelle base aux edges ; un edge pas encore à jour continue avec les deux bases de la 3.22.0.

### Troisième source ASN : la base « ip2asn »
Les deux bases embarquées datent de juin 2026 et leur éditeur n'en publie plus de nouvelles. La base ip2asn est construite d'après les annonces réelles des opérateurs sur Internet et republiée en continu. Données : iptoasn.com, domaine public (licence PDDL v1.0).

**Rien à faire pour l'avoir** : environ 2 minutes après la mise à jour du main, il la télécharge, la contrôle et la met en service. Les edges reprennent ensuite exactement le même fichier (1 à 5 minutes après leur propre mise à jour). Puis une fois par semaine.

Tout se règle dans **Sécurité → Paramètres de sécurité → « Base ASN ip2asn »** :
- **Source : Automatique** (par défaut) ou **Fichier manuel**. En « Fichier manuel », le téléchargement hebdomadaire est arrêté : votre fichier n'est jamais écrasé.
- **Télécharger maintenant** : sans attendre la semaine suivante.
- **Envoyer un fichier** depuis votre ordinateur (`.tsv` ou `.tsv.gz`, 64 Mo maximum).
- **Choisir un fichier du serveur** : seuls les fichiers du dossier de dépôt sont proposés.
- **Dépôt par SFTP** : déposez le fichier **sur le main**, dans le dossier **`/var/lib/iptv-panel/geoip/`**, sous le nom **`ip2asn-v4.tsv.gz`** (IPv4), **`ip2asn-v6.tsv.gz`** (IPv6) ou **`ip2asn-combined.tsv.gz`** (les deux), ou les mêmes noms en `.tsv`. Il est pris en compte tout seul, une minute après la fin du dépôt. Le chemin exact de votre installation est affiché dans la page. Le fichier doit être lisible par l'utilisateur `iptv`.
- **Revenir à la version précédente** : un clic, sur tous les serveurs.

Le format attendu est celui d'iptoasn.com : une plage par ligne, séparée par des tabulations — IP de début, IP de fin, numéro d'AS, code pays, nom de l'opérateur. Les plages « AS 0 / Not routed » sont ignorées.

**Un fichier est toujours contrôlé en entier avant de remplacer l'ancien.** Fichier trop gros, tronqué, illisible, d'un autre format, ou deux fois plus petit que la base en service : il est refusé, **l'ancienne base reste en service** et la raison est affichée dans la page. Les lignes invalides isolées sont comptées et ignorées.

**Même base partout.** Le tableau « Bases par serveur » a une colonne ip2asn (date et empreinte). Un edge dont la base diffère de celle du main est signalé.

**Ordre des sources.** La première source qui connaît l'adresse répond ; « Tester une IP » indique laquelle. Par défaut : DB-IP, puis RouteViews, puis ip2asn — la nouvelle base ne répond donc que pour les adresses que les deux autres ignorent, et rien ne change pour les autres. L'ordre se modifie avec les flèches. Mettre ip2asn en premier donne des données plus fraîches mais change l'ASN d'environ 3 % des adresses : **lancez la simulation avant** (ci-dessous), surtout si vous utilisez le « verrou ISP ».

**Ce que la mesure montre.** Sur 200 000 adresses tirées au hasard dont le pays est connu : 15,4 % sans ASN avec la base d'origine, 10,2 % avec deux bases (3.22.0), **9,7 % avec les trois**. Ce reste n'est pas un trou : d'après la base ip2asn, ces adresses ne sont annoncées par aucun opérateur (« non routées »). Personne ne peut se connecter depuis elles ; elles restent marquées « ASN inconnu ». Le vrai gain de la troisième base est la fraîcheur : une plage attribuée ou reprise par un hébergeur depuis juin est maintenant reconnue.

**Charge sur les serveurs.** La base est gardée en mémoire : environ 60 Mo par processus du panel (un edge à 1 cœur n'a qu'un processus). Son chargement prend 5 à 10 secondes de calcul en arrière-plan au démarrage et à chaque nouvelle base, par petits morceaux : les lecteurs ne sont pas gênés. Aucune requête en base par connexion.

### Simuler sur l'historique — avant d'activer, pas après les tickets
**Sécurité → Paramètres de sécurité → « Simuler sur l'historique ».** L'outil reprend les connexions acceptées des 7 derniers jours et liste celles qui seraient refusées aujourd'hui, avec les bases et les règles actuelles : line, IP, AS, opérateur, motif, règle, nombre de connexions. Le total est en tête, la liste s'exporte en CSV. **Aucun lecteur n'est coupé, rien n'est modifié.**

À lancer après la mise à jour, puis après tout changement de base, d'ordre des sources ou de règle. Les lines listées à tort se règlent dans leur fiche (« autoriser hébergeur », « autoriser VPN ») ou par la liste d'autorisation.

### User-agents autorisés d'une line : deux modes
Dans la fiche d'une line, « User-Agents autorisés » :
- une ligne ordinaire = **contient**, comme avant. **Les lines existantes ne changent pas.**
- une ligne qui commence par **`=`** = **exactement**. Exemple : `=MonApp/2.1` n'accepte que ce user-agent, pas `MonApp/2.1 (copie)`.
Majuscules et minuscules ne comptent pas.

### Vérifications renforcées
Le contrôle d'accès est maintenant vérifié à chaque version par de vraies requêtes sur un vrai serveur : chaque chemin (lecture .ts, playlist et segment HLS, lien à jeton, replay, playlist M3U, EPG, ancienne API, API des applications, espace client) est essayé depuis une adresse bloquée puis depuis une adresse autorisée, et un lecteur .ts déjà connecté est coupé quand une règle qui le concerne est créée.

## [3.22.0] — 2026-12-27 — Sécurité : un ASN bloqué pouvait laisser passer une connexion ; user-agents bloqués en deux modes

**Ordre de mise à jour : le main d'abord, puis chaque edge.** Le contrôle se fait sur le serveur qui sert le flux : tant qu'un edge n'est pas à jour, il garde l'ancien comportement. Le main doit passer en premier (il prépare la base de données).

### Ce qui s'est passé
Une règle « ASN bloqué », portée « Toutes les lines », n'a pas empêché une lecture depuis une adresse de cet ASN.

**Cause trouvée.** Le panel reconnaît l'ASN d'une adresse IP grâce à une base embarquée (DB-IP Lite). Cette base ne connaît pas toutes les adresses : sur un tirage de 200 000 adresses dont elle connaît le pays, **15 % n'ont aucun ASN**, dont des plages entières d'hébergeurs. Pour ces adresses, le panel affichait bien le pays mais ne savait pas à quel opérateur elles appartenaient : aucune règle ASN / ISP, ni le blocage VPN et hébergeurs, ne pouvait s'appliquer. La règle était correcte ; c'est l'adresse qui n'était pas reconnue.

**Correction.** Une seconde base (RouteViews + DB-IP) est maintenant embarquée. Elle est interrogée seulement quand la première ne connaît pas l'adresse. Sur le même tirage, les adresses sans ASN passent de 15 % à 10 %. Il en reste donc : voir « ASN inconnu » plus bas.

À savoir : des adresses d'hébergeurs et de VPN jusqu'ici non reconnues le seront après la mise à jour. Les lines normales qui les utilisaient seront refusées, si le blocage VPN / hébergeurs est actif. C'est le comportement voulu, mais attendez-vous à quelques tickets.

### Autres failles corrigées en chemin
- **Chemins sans contrôle.** Une règle « Toutes les lines » est maintenant appliquée partout : lecture .ts et .m3u8, segments HLS, liens à jeton et leur création, replay et ses segments, films et séries, lecteur web, espace client, portail MAC, API des applications, playlist M3U, EPG. Avant, les segments, les playlists, l'EPG et l'API des applications répondaient encore depuis un ASN bloqué. Seule exception : la liste d'autorisation (Sécurité → Autorisés).
- **Lecteurs déjà connectés.** Un lecteur qui tombe sous une nouvelle règle est coupé : en .ts au contrôle suivant (10 secondes), en .m3u8 au segment ou à la playlist suivante (quelques secondes). Avant, il continuait jusqu'à ce qu'il se reconnecte.
- **Règles appliquées tout de suite.** Une règle ajoutée, modifiée ou supprimée est rechargée immédiatement sur tous les serveurs. Avant : jusqu'à 15 secondes.
- **Bases tenues à jour sur chaque serveur.** Avant, seul le main mettait ses bases à jour chaque mois ; un edge gardait celles de sa dernière mise à jour du panel. Maintenant chaque serveur met à jour les siennes. Le bouton « Mettre à jour les bases » agit sur tous les serveurs.
- **Motifs nettoyés.** `as14061`, `AS 14061` ou `14061` avec des espaces sont enregistrés `AS14061`. Les règles existantes sont nettoyées à la mise à jour. Avant, une règle mal saisie ne correspondait à rien, sans message.

### Nouveaux outils — Sécurité → Paramètres de sécurité
- **État des bases par serveur** : pour chaque serveur, la base ASN, la base de complément, la base pays, avec leur date. Une base absente ou de plus de 120 jours est signalée en clair, ici et dans le diagnostic du serveur (page Serveurs).
- **Tester une IP** : saisissez une adresse, une line si vous voulez, et le serveur sur lequel faire le test (main ou edge). Le panel affiche le pays, l'ASN, l'opérateur, la base utilisée et sa date, puis le verdict : bloqué par telle règle, autorisé par la liste d'autorisation, accepté, ou « ASN inconnu ». Faites le test sur l'edge qui sert vos clients : c'est sa base qui compte.

### « ASN inconnu »
Quand aucune base ne connaît l'ASN d'une adresse, la connexion est acceptée comme avant. Elle est maintenant marquée **« ASN inconnu »** dans **Connexions → Historique**, qui affiche aussi l'ASN et l'opérateur de chaque connexion. Si une adresse indésirable apparaît ainsi, bloquez-la par son IP ou sa plage (Sécurité → IPs bannies) : une règle ASN ne peut pas l'atteindre.

### User-agents bloqués : deux modes (Sécurité → User Agents bloqués)
- **Contient** : le user-agent du lecteur contient ce texte. `Lavf` bloque `Lavf/60.3.100`. C'est le comportement d'avant.
- **Exactement** : le user-agent est strictement égal à ce texte. `VLC` ne bloque pas `VLC/3.0.20`.
- Majuscules et minuscules ne comptent pas, les espaces au début et à la fin non plus.
- **Vos règles existantes restent en « Contient » : rien ne change à la mise à jour.**
- Le mode se change directement dans la liste, sans recréer la règle.
- Essai en direct au-dessus de la liste et dans la fenêtre d'ajout : tapez un user-agent, vous voyez quelles règles le bloqueraient.
- L'option « contournement du blocage user-agent » d'une line fonctionne comme avant. La liste des user-agents autorisés d'une line n'a pas été modifiée.

### Limites à connaître
- Les bases ASN sont publiées par un tiers. La dernière version publiée date de juin 2026 : « Mettre à jour les bases » n'apportera rien de plus récent tant qu'il n'en publie pas. Une plage d'adresses attribuée depuis peut donc rester inconnue.
- Un film ou un épisode en cours de téléchargement par le lecteur n'est pas interrompu au milieu ; la requête suivante est refusée.

## [3.21.0] — 2026-12-23 — Espace client : test de connexion, rappels d'expiration complétés, reprise de lecture

### Page « Tester ma connexion » (désactivée par défaut)
À activer dans **Système → Paramètres → Espace client → « Page Tester ma connexion »**. Un bouton apparaît alors en haut de l'espace client.

- Le client lance le test. La page mesure, serveur après serveur, le temps de réponse et le débit de téléchargement vers chaque serveur de diffusion qui peut le servir.
- Résultat en clair : « Votre connexion suffit pour la HD » (10 Mbit/s ou plus), « est limite » (5 à 10) ou « est insuffisante », avec un conseil court (Wi-Fi, 4G, VPN). Le verdict se fait sur le meilleur serveur.
- Le client ne voit ni nom ni adresse : « Serveur 1 », « Serveur 2 ». Les mesures passent par les adresses publiques déjà utilisées pour la lecture.
- Limites contre l'abus : 10 secondes et 25 Mo par mesure, 5 tests par heure et par compte, un seul test à la fois par compte, une seule mesure par serveur et par test. Un serveur proche de sa limite (même seuil que le tableau de capacité, 85 % par défaut) refuse la mesure : il est affiché « occupé, non mesuré ».
- **Pour le support** : les 20 derniers tests d'un client sont dans la fiche de sa line (bouton « Liens / sorties »), avec le vrai nom des serveurs, le débit et le temps de réponse.

### Rappels d'expiration : complétés
Les rappels par e-mail existaient déjà (Système → Paramètres → E-mail → « Rappels d'expiration automatiques »). Ils ont été complétés, pas refaits. Ils restent désactivés tant que vous ne les activez pas.

- **Paliers par défaut : 7, 3 et 1 jours** (au lieu de 30 et 7). Vos paliers ne sont pas modifiés si vous aviez déjà activé les rappels ou changé la valeur.
- **Message le jour de l'expiration**, avec son propre gabarit (dans « Composer l'e-mail », choisir « Le jour de l'expiration »).
- **Notification sur l'appareil du client**, en plus de l'e-mail : le client l'active dans son espace (« Recevoir aussi le rappel en notification sur cet appareil »). Sur iPhone, il faut d'abord ajouter l'espace client à l'écran d'accueil.
- **Un seul envoi par palier et par abonnement.** Un renouvellement (nouvelle date de fin) remet les paliers à zéro. Avant, un palier déjà envoyé restait bloqué 60 jours même après renouvellement.
- **Les essais ne sont plus prévenus**, sauf si vous cochez « Prévenir aussi les essais ».
- **Désinscription** : lien en bas de chaque e-mail, et case « Rappel avant la fin de mon abonnement » dans l'espace client.
- Nouvelles variables du gabarit : `{name}` (nom du client), `{renew_url}` (lien de renouvellement réglé dans l'onglet Espace client, sinon l'adresse de l'espace client), `{days_text}` (« dans 3 jours », « demain », « aujourd'hui »).
- Envoi étalé (environ 3 messages par seconde). Un envoi échoué est retenté au passage suivant (toutes les 6 heures), sans doublon.
- **Journal des rappels** sous les réglages : date, line, palier, envoyé ou échec. Un revendeur n'y voit que ses lines.
- Comme avant : seules les lines avec une adresse e-mail reçoivent un rappel.

### Reprise de lecture et « Continuer à regarder » (désactivée par défaut)
À activer dans **Système → Paramètres → Espace client → « Reprise de lecture entre appareils »**.

- La position des films et des épisodes est gardée sur le serveur, par line. Le client commence sur son ordinateur et reprend sur son téléphone.
- Nouvelle rangée « Continuer à regarder » en haut des pages Films et Séries du lecteur web : affiche, barre d'avancement, reprise au clic, croix pour retirer un titre.
- Vu à plus de 90 % = terminé (avant : 95 %). Pour une série, la rangée propose alors l'épisode suivant.
- Le lecteur envoie la position toutes les 15 secondes au plus, à la pause et à la fermeture. Le serveur écrit toutes les positions en base en une seule fois, toutes les 30 secondes.
- Une line ne lit et n'écrit que ses propres positions. Les positions de plus de 6 mois sont effacées.
- Si le serveur ne répond pas, le navigateur garde sa propre position, comme avant.
- **Lecteur web seulement.** Les applications (IPTV Smarters, TiviMate…) gardent leur position elles-mêmes : l'API qu'elles utilisent n'a rien pour l'échanger avec le panel.

### Ordre de mise à jour
**Main puis edges.** Le test de connexion est servi par chaque serveur de diffusion : un edge pas encore à jour est affiché « mesure impossible ». Les rappels et la reprise de lecture ne dépendent que du main.

## [3.20.0] — 2026-12-22 — Mode événement et format de sortie imposé par serveur

### Mode événement (rien ne change tant qu'aucun événement n'est créé)
Nouvelle page **Infrastructure → Événements** : programmez un match à l'avance.

Un événement a un nom, un début, une fin, et jusqu'à trois actions :
- **Chaînes à démarrer** 10 minutes avant le début (délai réglable), sur les serveurs choisis ou sur leurs serveurs habituels. Elles restent allumées pendant tout l'événement, même si elles sont « à la demande ».
- **Lines à activer** pendant l'événement (line de délestage). Seules les lines désactivées sont proposées.
- **Serveurs à ajouter à la répartition de charge** pendant l'événement (serveurs désactivés en temps normal).

15 minutes après la fin (délai réglable, pour les prolongations), tout revient à l'état d'avant :
- Seul ce que l'événement a changé est remis. Une line ou un serveur déjà activé avant l'événement n'est pas touché.
- Une line, un serveur ou une chaîne modifié à la main pendant l'événement est laissé tel quel, et le journal le signale.
- **Les lecteurs en cours ne sont pas coupés.** Un serveur retiré ne reçoit plus de nouveaux lecteurs ; ceux qui y sont continuent. Une line n'accepte plus de nouvel appareil ; elle n'est désactivée que quand ses lecteurs sont partis, ou au bout de 2 heures. (Désactiver une line à la main coupe toujours ses lecteurs en 10 secondes, comme avant.)
- Les chaînes à la demande s'éteignent seules quand plus personne ne les regarde. Les chaînes permanentes restent allumées. Une chaîne qui était arrêtée par un administrateur est arrêtée de nouveau quand elle n'a plus de spectateur.

Boutons : **Démarrer maintenant**, **Terminer maintenant**, **Prolonger de 30 min**. Un événement se modifie tant qu'il n'a pas commencé.

Deux événements qui se chevauchent sur la même chaîne, line ou serveur : la ressource reste active jusqu'à la fin du dernier.
Un redémarrage ou une mise à jour du panel pendant un événement ne le perd pas et ne refait pas ce qui est déjà fait.
Chaque action est écrite dans le journal de l'événement et dans **Logs → Système**. Si les alertes Discord (3.19.0) sont activées, elle est aussi annoncée dans le salon d'alertes.

Limites à connaître :
- Si une chaîne impose une liste de serveurs, elle n'est démarrée que sur ceux de cette liste.
- Le maintien des chaînes à la demande suppose un délai d'arrêt à la demande d'au moins 30 secondes (60 par défaut).
- Un événement dure 48 heures au plus.

### Format de sortie imposé par serveur
Fiche d'un serveur → onglet **Avancé** → « Format de sortie imposé » : Automatique (par défaut), .ts ou .m3u8.
- Un lecteur envoyé sur ce serveur reçoit ce format pour les chaînes en direct, même s'il en a demandé un autre.
- Le .ts donne moins de retard, mais coûte plus de CPU sur le serveur et désactive la qualité adaptative.
- Une line limitée à un seul format garde le sien : la règle de la line passe avant celle du serveur. Les lines restreamers restent en .ts.
- Sans effet sur les films, les séries et le lecteur web.

### Mise à jour
**Main puis edges.** La mise à jour du main ajoute une table et une colonne à la base (quelques secondes). Tant qu'un edge n'est pas à jour, le format imposé ne s'applique pas aux lecteurs qui arrivent directement sur cet edge.

## [3.19.0] — 2026-12-22 — Alertes Discord et tableau de capacité

### Alertes Discord (désactivées par défaut)
Le panel peut prévenir dans un salon Discord quand quelque chose ne va pas. Réglage : **Système → Paramètres généraux → Intégrations → « Discord : alertes »**.

1. Dans Discord : Modifier le salon → Intégrations → Webhooks → Nouveau webhook → Copier l'URL. Utilisez un webhook différent de celui du status des services.
2. Collez le lien, cochez « Envoyer les alertes », puis « Enregistrer et envoyer une alerte de test ».

Chaque type d'alerte a sa case et son seuil :
- **Serveur proche de sa limite** : clients ou débit au-dessus de 85 % de la limite du serveur, ou CPU au-dessus de 90 % pendant 5 minutes.
- **Serveur hors ligne**, puis de retour (après 3 minutes sans nouvelles).
- **Flux tombé** : chaîne permanente en erreur, sans source, ou en redémarrages répétés depuis plus de 5 minutes. Les chaînes à la demande et celles arrêtées à la main ne sont pas concernées.
- **Disque système ou disque d'archive presque plein** : moins de 10 Go ou moins de 10 % libres.
- **Certificat SSL** qui expire dans moins de 14 jours, ou demande échouée.
- **Sauvegarde** échouée, ou aucune sauvegarde réussie depuis 2 jours.
- **Mise à jour du panel** échouée.

Comment elles se comportent :
- **Une alerte par problème**, pas une par minute. Un message « Résolu » quand le problème disparaît. Un rappel toutes les 6 heures tant qu'il dure (réglable, 0 = jamais).
- Un problème doit durer un minimum avant d'alerter : les à-coups sont ignorés.
- **Plus de 5 flux qui tombent en même temps** (panne d'un fournisseur) : un seul message qui les liste.
- Si Discord est en panne ou limite les envois, le panel attend et renvoie ensuite : aucune alerte n'est perdue (jusqu'à 6 heures), et rien d'autre n'est ralenti.
- Les contrôles tournent une fois par minute sur le serveur main et ne pèsent presque rien.

### Tableau de capacité
Nouvelle page **Infrastructure → Capacité**. Une ligne par serveur :
- maintenant : clients, débit sortant, CPU, flux en cours ;
- ses limites (celles de la fiche du serveur) et la **marge restante** en clients et en Mbps ;
- les **pics sur 24 heures, 7 jours et 30 jours** (clients, débit, CPU), avec la date de chaque pic ;
- un état : à l'aise, proche de la limite, saturé.

En bas : le total du parc et la marge totale. Un clic sur un serveur ouvre ses graphiques.
Un serveur sans limite affiche « pas de limite » : aucune marge n'est inventée, et il n'entre pas dans la marge totale.

### À savoir
- Les pics viennent des statistiques déjà enregistrées chaque minute et gardées 30 jours (Paramètres → Logs → « Statistiques serveurs »). Si vous avez réduit cette durée, le pic 30 jours est partiel et la page le signale.
- Le seuil « proche de la limite » de la page Capacité est celui des alertes (85 % par défaut).
- L'ancienne alerte par e-mail « edge injoignable » (onglet E-mail) continue de fonctionner. Si vous activez la nouvelle alerte « serveur hors ligne », décochez « Envoyer aussi sur Discord » dans l'ancienne pour ne pas recevoir deux messages.
- Une sauvegarde automatique activée mais qui n'a encore jamais réussi ne déclenche pas l'alerte « aucune sauvegarde depuis N jours ».

### Mise à jour
Main seul. Une migration de base ajoute les réglages des alertes (rapide). Les lecteurs en cours ne sont pas coupés.

## [3.18.0] — 2026-12-22 — Sauvegarde avant mise à jour : plus de blocage, mot de passe protégé

### Le problème
Une mise à jour lancée depuis la page Versions pouvait rester plusieurs minutes à l'étape « Sauvegarde de la base », sans rien afficher. Deux sauvegardes tournaient en même temps, et le mot de passe de la base était lisible dans la liste des processus du serveur.

### La cause
La sauvegarde faite avant une mise à jour ne savait pas qu'une autre sauvegarde était déjà en cours (sauvegarde automatique, sauvegarde manuelle ou téléchargement depuis la page Sauvegardes). Les deux se partageaient le serveur et se ralentissaient l'une l'autre. De plus, la sauvegarde est volontairement lente pour ne pas gêner les flux (réglage « CPU de la sauvegarde ») : sur une grosse base, elle dure plusieurs minutes même seule.

### Ce qui change
- **Une seule sauvegarde à la fois**, quelle que soit son origine. Si une sauvegarde est déjà en cours, la seconde est refusée avec le message « Une sauvegarde de la base est déjà en cours ».
- **Le mot de passe de la base n'apparaît plus dans la liste des processus**, ni pour les sauvegardes et restaurations du panel, ni dans l'installeur (installation, restauration, migration du main, désinstallation).
- **Page Versions : case « Sauvegarder la base avant la mise à jour »**, cochée par défaut. Le panel retient votre choix.
- **Avancement visible** pendant la sauvegarde : taille écrite et durée écoulée.
- **Bouton « Passer la sauvegarde »** : la mise à jour continue sans copie de la base.
- **Bouton « Annuler la mise à jour »** : la sauvegarde est arrêtée, le fichier incomplet est supprimé, le panel reste dans la version actuelle. Possible seulement pendant la sauvegarde, avant toute installation.
- **Si la sauvegarde échoue**, la mise à jour s'arrête avec un message clair et rien n'est installé. Pour mettre à jour quand même, décochez la case.
- Une sauvegarde automatique qui tombe pendant une autre est simplement reportée : elle n'apparaît plus comme une erreur dans l'historique.

### À savoir
- Sans sauvegarde, un retour en arrière après une mise à jour ratée n'est possible qu'avec une sauvegarde plus ancienne. Vérifiez la date de la dernière dans Système → Sauvegardes avant de décocher.
- Si une sauvegarde automatique est en cours au moment où vous lancez la mise à jour, celle-ci s'arrête avec le message « déjà en cours » : attendez la fin de la sauvegarde, puis relancez.
- Si le panel redémarre pendant la sauvegarde, la page indique que la mise à jour a été interrompue ; relancez-la.
- Les boutons de cette version apparaissent à partir de la mise à jour suivante : la mise à jour qui installe la 3.18.0 se déroule encore avec l'ancienne page.

### Mise à jour
Main seul. Aucune migration de base. Les lecteurs en cours ne sont pas coupés.

## [3.17.0] — 2026-12-13 — Mise à jour et redémarrage d'un serveur sans couper les lecteurs

### Le problème
Mettre à jour ou redémarrer un serveur coupait tous les lecteurs en cours sur ce serveur : en .ts, le flux s'arrêtait et le lecteur devait se reconnecter ; en .m3u8, il recevait des erreurs pendant quelques secondes. Les flux FFmpeg, eux, n'étaient pas coupés. Ce défaut existait déjà dans les versions précédentes ; il se voyait surtout sur les edges, qui portent les lecteurs.

### Ce qui change
- **Les lecteurs en cours ne sont plus coupés.** Au redémarrage, l'ancienne version finit de servir les lecteurs déjà connectés (direct .ts, replay, films) pendant que la nouvelle prend les nouvelles connexions et pilote les flux. L'ancienne s'arrête seule quand son dernier lecteur est parti.
- **Les nouvelles demandes attendent au lieu d'échouer.** Pendant les quelques secondes de bascule, les requêtes (playlists .m3u8, segments, nouvelles lectures) patientent puis sont servies par la nouvelle version.
- **Durée maximale : 2 heures.** Passé ce délai, l'ancienne version coupe les lecteurs qui lui restent. Réglable dans Système → Streaming, « Redémarrage : durée maximale de fin de service de l'ancienne version ».
- **Le comptage reste juste** pendant la cohabitation : pas de connexion en double, la limite par line est respectée, et « Couper connexions » atteint aussi les lecteurs tenus par l'ancienne version (sous 10 secondes).
- **Un seul FFmpeg par chaîne**, comme avant : seule la nouvelle version pilote les flux, elle reprend ceux qui tournent sans les relancer.
- **Serveurs à 1 cœur** : le panel tourne maintenant en deux processus (moteur + service des lecteurs), comme sur les serveurs plus gros. Il utilise un peu plus de mémoire.
- **Edges : retour automatique.** Si la nouvelle version ne démarre pas sur un edge, les lecteurs en cours restent servis, la version précédente est remise en place et le main l'indique dans Logs (« en ligne mais toujours en v… »). Sur le main, pas de retour automatique : la base a pu être modifiée.
- Vaut pour une mise à jour depuis le panel, par la ligne de commande, et pour « Redémarrer le service ».

### À savoir
- **Cette mise à jour-ci coupe encore les lecteurs une dernière fois** : la version en place ne sait pas passer le relais. Faites-la en heure creuse.
- **Edges : protection complète après deux redémarrages.** À la mise à jour suivante, les lecteurs .ts ne sont plus coupés, mais les nouvelles demandes peuvent encore échouer pendant 2 à 3 secondes. Ensuite, plus rien.
- **Arrêter vraiment le panel** demande maintenant deux noms : `systemctl stop iptv-panel.socket iptv-panel`. Avec `systemctl stop iptv-panel` seul, la première requête le relance.
- Pendant la cohabitation, le serveur fait tourner deux versions à la fois : la mémoire utilisée par le panel peut doubler pendant 2 heures au plus.
- Les fenêtres du panel ouvertes se reconnectent seules après un redémarrage (le canal temps réel est coupé, pas les lecteurs).
- Non couvert : les films et séries lus dans le lecteur web de l'espace client quand ils passent par une conversion à la volée ; ils sont encore interrompus par un redémarrage.
- Sur le main, quand la mise à jour contient une migration de base, le panel est arrêté pendant la migration : les nouvelles demandes échouent pendant ce temps, les lecteurs en cours restent servis.

### Mise à jour
Main, puis edges, **en heure creuse** (dernière coupure des lecteurs). Aucune migration de base.

## [3.16.0] — 2026-12-13 — Replay sur toute la durée du catch-up, rubrique Replay et sous-titres du lecteur web

### Replay limité à 2 jours alors que la chaîne garde 5 jours
L'enregistrement était bien là, mais le guide des programmes ne gardait que 2 jours de passé : les applications ne pouvaient donc proposer que 3 jours (aujourd'hui, hier, avant-hier). De plus, chaque import d'une source EPG effaçait tous ses programmes, y compris ceux déjà diffusés.
- Les programmes passés sont maintenant gardés aussi longtemps que le catch-up le plus long réglé sur vos chaînes, plus 1 jour de marge (2 jours au minimum, comme avant, si aucune chaîne n'a de catch-up).
- L'import d'une source EPG ne supprime plus les programmes déjà diffusés. Il remplace seulement ce que la source fournit, sans doublon.
- Le guide complet envoyé aux applications (fichier XMLTV) contient les programmes passés sur la durée de catch-up de chaque chaîne, au lieu de 12 heures pour toutes. Ce fichier est donc plus gros pour les chaînes en catch-up.

À savoir :
- **Les programmes déjà effacés ne reviennent pas.** L'historique se reconstitue jour après jour après la mise à jour : avec un catch-up de 5 jours, comptez 5 jours pour retrouver toute la profondeur.
- **La table des programmes grossit en proportion.** Exemple avec un catch-up de 5 jours et une source qui annonce 7 jours à venir : 13 jours gardés au lieu de 9, soit environ une fois et demie la taille actuelle.
- La purge de l'enregistrement lui-même n'a pas changé : elle supprime selon la durée réglée sur la chaîne, et plus tôt seulement quand l'espace disque passe sous le seuil.

### « nullTéléfilm », « nullMagazine »
La catégorie d'un programme était enregistrée précédée du mot « null » à l'import de l'EPG. Elle s'affichait ainsi dans la fenêtre « Enregistrements », dans le guide du panel et dans le guide envoyé aux applications. L'import est corrigé et les programmes déjà en base sont réparés à la mise à jour.

### Lecteur web : nouvelle rubrique « Replay »
À côté de TV, Films et Séries. Elle n'apparaît que si l'abonnement contient au moins une chaîne avec catch-up.
- Accueil : les chaînes en replay de l'abonnement, avec recherche et filtre par catégorie.
- Page d'une chaîne : un onglet par jour (Aujourd'hui, Hier, puis les jours précédents, jusqu'à la durée de catch-up de la chaîne) et la liste des programmes : heure, titre, durée, description.
- Un clic lance le programme. Les programmes que l'enregistrement ne couvre pas sont grisés avec la mention « non disponible ».
- Mêmes règles que le direct : un abonné ne voit et ne lance que les chaînes de ses bouquets ; un abonnement expiré ou désactivé est refusé ; le replay compte comme une connexion.

Limites :
- Le replay du lecteur web lit l'enregistrement tel quel, comme les applications. Si le son ou l'image de la chaîne n'est pas lisible par un navigateur (son AC3 par exemple), le programme est refusé avec le message « Replay de cette chaîne disponible uniquement depuis l'application ». Régler une qualité d'enregistrement sur la chaîne (Légère ou Forte) le rend lisible.
- Une chaîne réglée sur « incompatible avec le lecteur web » n'est pas lisible en replay non plus.

### Lecteur web : sous-titres qui chargent sans jamais s'afficher
Trois défauts sont corrigés, pour les films et les séries :
- Quand le film est servi par un edge, le navigateur refusait le fichier de sous-titres parce qu'il venait d'une autre adresse que la page. Rien ne s'affichait, sans message.
- Quand la préparation des sous-titres échouait, le lecteur restait sur « préparation… » sans fin. Il affiche maintenant « Sous-titres indisponibles » et revient à « Aucun ».
- Après une reprise de lecture ou un changement de piste audio, les sous-titres étaient décalés de la durée déjà passée.

« Aucun » retire bien les sous-titres affichés. Les sous-titres image (DVD, Blu-ray, TNT) ne sont pas proposés : un navigateur ne peut pas les afficher sans réencoder la vidéo.

Non fait dans cette version : les sous-titres sur le direct et sur le replay. Les chaînes diffusent des sous-titres image ou télétexte, qui demandent une modification du moteur de diffusion.

### Mise à jour
Main, puis edges (le replay et les sous-titres sont servis par les serveurs qui diffusent). Une migration, appliquée sur le main : elle répare les catégories et peut durer quelques secondes sur une grosse table de programmes.

## [3.15.0] — 2026-12-12 — Page « Versions » : mise à jour du panel depuis le panel

### Nouvelle page Système → Versions
Réservée au superadmin. Elle affiche la version installée, la dernière version publiée avec sa date et son texte, et la date de la dernière vérification (avec l'erreur s'il y en a eu une). Le bouton « Vérifier maintenant » interroge GitHub tout de suite ; sinon la vérification se fait seule toutes les 24 heures.

Quand une version plus récente existe, un bandeau « La version X.Y.Z est disponible » s'affiche à l'ouverture du panel pour les superadmins et les admins. Une fois fermé, il ne revient pas pour cette version, seulement pour la suivante.

### Bouton « Mettre à jour »
Il apparaît quand une version plus récente est publiée. Après confirmation, le panel :
1. fait une sauvegarde de la base (visible dans la page Sauvegardes) ; si elle échoue, rien d'autre n'est fait ;
2. télécharge l'archive de la version sur GitHub ;
3. vérifie l'archive : somme de contrôle publiée avec la version, contenu attendu, numéro de version demandé et plus récent que celui installé ;
4. lance la même installation que la mise à jour manuelle.

Le service redémarre quelques secondes pendant l'installation ; les flux en cours continuent. La page reste ouverte, affiche l'étape en cours et le journal, puis le résultat. Si un contrôle échoue avant l'installation, rien n'est installé et l'ancienne version reste en place. En cas d'échec, la page affiche l'erreur, les dernières lignes du journal et le nom de la sauvegarde faite à l'étape 1.

À savoir :
- une seule mise à jour à la fois ; ce bouton ne permet pas de revenir à une version plus ancienne ;
- le bouton installe toujours la dernière version publiée ;
- les edges se mettent ensuite à jour depuis la page Serveurs, comme avant ;
- chaque lancement est noté dans le journal d'audit.

### Mise à jour
Main seul. Cette version s'installe encore avec la commande habituelle ; le bouton « Mettre à jour » servira à partir de la version suivante. Aucune migration.

## [3.14.5] — 2026-12-12 — Page Streams : les serveurs supprimés n'apparaissent plus

### Seuls les serveurs réellement concernés sont affichés
Sous le nom d'une chaîne et dans la fenêtre « Serveurs », la liste pouvait montrer des serveurs supprimés, affichés par leur numéro faute de nom (« #3 », « #10 »), ainsi que des relais vers ces serveurs disparus. Le numéro d'un serveur supprimé restait enregistré dans les réglages des streams.

La page n'affiche plus que les serveurs qui existent encore et qui sont soit sélectionnés pour la chaîne, soit en train de la diffuser. Le compteur de la fenêtre et la pastille « +N » suivent la même règle.

### La suppression d'un serveur nettoie tout ce qui le désignait
En supprimant un serveur, son numéro est retiré au même moment :
- des serveurs sélectionnés et des relais de chaque stream ;
- des serveurs des films et des épisodes ;
- du serveur forcé des lines et des revendeurs ;
- du serveur d'enregistrement du replay des streams.

### Rattrapage des réglages existants
À la mise à jour, les numéros de serveurs déjà supprimés sont retirés de tous ces réglages. Rien d'autre n'est modifié.

À savoir : un stream dont tous les serveurs sélectionnés avaient été supprimés se retrouve sans serveur imposé. Il peut alors être diffusé par n'importe quel serveur, alors qu'il n'était plus diffusable. Pour repérer ces streams : page Streams, filtre des serveurs, choix « Sans serveur imposé ». Ce filtre montre aussi les streams qui étaient déjà dans ce cas avant la mise à jour.

### Mise à jour
Main seul. Une migration s'applique automatiquement sur le main ; les edges n'ont pas besoin d'être mis à jour.

## [3.14.4] — 2026-12-11 — Page Streams : nombre de clients exact, colonne des serveurs compacte

### Le nombre de clients de la liste correspond à la fenêtre de détail
La liste des streams pouvait afficher plus de clients que la fenêtre qui s'ouvre en cliquant sur le chiffre (par exemple 3 dans la liste, 1 ou 2 dans la fenêtre). La liste reprenait un chiffre enregistré toutes les 10 secondes par le moteur de flux, alors que la fenêtre compte les connexions réellement ouvertes à l'instant. La liste compte maintenant de la même façon que la fenêtre, au moment où elle s'affiche.

À savoir : le tri par nombre de clients s'appuie toujours sur le chiffre enregistré par le moteur. L'ordre peut donc avoir quelques secondes de retard sur les chiffres affichés.

### La liste ne s'élargit plus quand un stream tourne sur beaucoup de serveurs
Sous le nom de la chaîne, deux serveurs au plus sont affichés, suivis d'une pastille « +N ». Un clic sur la pastille ouvre la liste complète : nom du serveur, origine du flux (source directe ou relais), état (en cours ou arrêté) et nombre de spectateurs. Les étiquettes passent à la ligne au lieu d'élargir le tableau.

### Mise à jour
Main puis edges. La colonne des serveurs ne concerne que le main. Aucune migration.

## [3.14.3] — 2026-12-11 — Nettoyage avant publication du code

### Identifiants internes rendus neutres
Sans effet visible. Ces noms internes ne portent plus de marque :
- le type « sauvegarde du panel » reconnu à la restauration, et le nom de la base temporaire du test de restauration ;
- le repère de chronologie du lecteur web dans les playlists de replay ;
- l'étiquette des notifications push ;
- le marqueur posé dans `/etc/fstab` pour la taille du dossier HLS (l'ancien marqueur reste reconnu, rien à refaire sur les serveurs installés).

### Migrations de la base reconnues par leur numéro
Une migration déjà appliquée est reconnue par son numéro, plus par le nom exact de son fichier : un fichier renommé n'est jamais rejoué.

### Propre à cette édition
- Le thème « Sombre indigo » change d'identifiant interne. Un panel qui l'utilisait repasse une fois sur le thème par défaut : le resélectionner dans Paramètres.
- Les textes, traductions et réglages d'une intégration absente de cette édition sont retirés. Une installation neuve ne crée plus les colonnes et réglages correspondants ; une installation existante n'est pas modifiée.

### Mise à jour
Main puis edges. Aucune migration.

## [3.14.2] — 2026-12-11 — Corrections de l'audit : sécurité, données, crédits, charge

Quatorze points relevés par un audit complet du code. Rien à régler après la mise à jour.

### Sécurité
- **Fiches film et série de l'API des applications.** La fiche gardée en mémoire était servie à toutes les lines : une line hors bouquet pouvait la lire (avec le lien de la source si « compter les lancements » est désactivé), et sa propre réponse vide était servie à tous les abonnés pendant 5 minutes (film ou série impossible à ouvrir). Le droit de la line est maintenant vérifié avant toute réponse, et une réponse vide n'est plus gardée.
- **Limite de connexions.** Plusieurs lectures ouvertes au même instant passaient toutes le contrôle. Après chaque ouverture le panel recompte : les connexions en trop (les plus récentes) sont refermées.
- **EPG (`xmltv.php`).** Refusé aux lines expirées, désactivées ou bannies.
- **Canal temps réel du panel.** Le compte est vérifié à l'ouverture et le canal se ferme à l'expiration de la session. Un compte désactivé ou rétrogradé ne reçoit plus les journaux en direct.
- **Démarrage refusé avec les secrets d'exemple.** Si `JWT_SECRET` ou `ENCRYPTION_KEY` manque dans `backend/.env`, le service ne démarre plus et l'écrit dans son journal. Une installation faite par `install.sh` n'est pas concernée.

### Données
- **Restauration d'une sauvegarde.** Le fichier est vérifié avant de toucher à la base (envoi coupé = refus, base intacte), et une copie de sécurité de la base actuelle est prise automatiquement avant le remplacement (visible dans Système → Sauvegardes). Une restauration de plus d'une heure reste protégée contre un second lancement.
- **Ordre des chaînes du panel.** Enregistré en une seule opération : plus d'ordre à moitié appliqué en cas d'erreur.

### Crédits des revendeurs
- **Packages d'essai.** Un package marqué « essai » passe par les mêmes contrôles que l'essai simple : droit « essais autorisés » du revendeur et quota par jour. Il ne peut plus servir à prolonger une line. Avant, il était gratuit et sans limite.
- **À vérifier chez vous** : un revendeur qui utilisait un package d'essai sans avoir le droit « essais autorisés » sera refusé. Cochez ce droit sur son compte si c'était voulu.

### Charge
- **Modification d'une line.** Elle ne vide plus les listes de toutes les applications et ne parcourt plus Redis. Une action de masse sur des centaines de lines devient rapide.
- **Playlist `get.php`.** Gardée 60 secondes par contenu de line au lieu d'être reconstruite à chaque appel.

### Divers
- « Couper connexions » : l'ordre de coupure dure 15 secondes au lieu de 60 (un lecteur qui se reconnectait était recoupé pendant une minute).
- Listes du panel : un numéro de page ou une limite invalide ne provoque plus d'erreur.
- Tests automatiques ajoutés sur le comptage des connexions, le serveur forcé et la vérification des sauvegardes.

### Mise à jour
Main puis edges. Aucune migration.

## [3.14.1] — 2026-12-11 — CORRECTIF : restauration d'une sauvegarde, la progression restait invisible

### Le problème
Une restauration remplace la table des comptes. Dès qu'elle commençait, la session de celui qui l'avait lancée n'était plus valable : la page repartait sur la connexion sans rien afficher. En revenant sur l'assistant d'installation, il reproposait d'envoyer un fichier, et le second essai répondait seulement « Une restauration est déjà en cours ».

### Ce qui change
- **La progression reste affichée jusqu'au bout** (étape et journal), même quand la session tombe. Le suivi se fait par un ticket remis au lancement, plus par la session.
- **Page rechargée ou assistant rouvert pendant une restauration** : il s'y raccroche et affiche la progression, au lieu de reproposer l'envoi d'un fichier. Un second lancement se raccroche aussi à la restauration en cours.
- **À la fin** : message clair « Les comptes sont maintenant ceux de la sauvegarde : connectez-vous avec vos identifiants de l'ancien panel » et bouton « Ouvrir le panel ».
- **Page de connexion** : un bandeau indique qu'une restauration est en cours (la connexion échoue tant qu'elle n'est pas finie), puis qu'elle est terminée.
- Même correction pour la restauration lancée depuis Système → Sauvegardes.

### Mise à jour
Main seul suffit. Aucune migration. Pour une installation neuve, utiliser cette archive.

## [3.14.0] — 2026-12-11 — Ordre des chaînes en deux listes

### Nouvelle vue « Deux listes »
Disponible dans Catalogue → Bouquets → modifier un bouquet (ordre vu par les applications) et dans Catalogue → Ordre des chaînes (ordre du panel). Elle est affichée par défaut ; le bouton « Deux listes » revient à l'ancienne vue, et le choix est retenu.

- **Liste de gauche** : on sélectionne les chaînes à déplacer. Clic = une chaîne, Ctrl+clic = en ajouter, Maj+clic = toute une plage.
- **Liste de droite** : on clique la chaîne qui sert de repère.
- **« ‹ »** place la sélection juste avant le repère, **« › »** juste après. Plusieurs chaînes sélectionnées restent dans leur ordre.
- Sous les listes : monter, descendre, tout en haut, tout en bas, A à Z.
- Un filtre par liste pour retrouver une chaîne dans un gros bouquet ; chaque ligne affiche sa position.
- Dans un bouquet, la vue prend toute la largeur de la fenêtre. Films et séries en profitent aussi.

Rien n'est enregistré avant le bouton « Enregistrer » de la fenêtre, comme avant.

### Mise à jour
Main seul suffit. Aucune migration.

## [3.13.7] — 2026-12-10 — CORRECTIF : serveur forcé plein, la line n'était pas envoyée ailleurs

### Le problème
Une line avec un « serveur de connexion forcé » y était envoyée même quand ce serveur avait atteint sa limite de clients ou de bande passante. Les limites du serveur étaient ignorées pour ces lines, qui n'étaient jamais redirigées vers le serveur suivant.

### Ce qui change
- **Serveur forcé arrivé à sa limite : la line repasse en répartition normale** (serveur suivant selon le mode de répartition et les poids). Dès qu'une place se libère, elle retourne sur son serveur forcé. Valable pour les chaînes et pour la VOD.
- Un lecteur déjà connecté sur le serveur forcé y reste.
- La liste des serveurs gardée en mémoire (3.13.2) n'est plus servie au-delà de 15 secondes d'ancienneté : les limites sont appliquées sur des chiffres récents.

### À savoir
Le nombre de clients d'un serveur est mis à jour toutes les 10 secondes environ. Lors d'une arrivée massive, la limite peut être dépassée de quelques clients avant que la bascule se fasse. Pour une limite stricte, régler la limite un peu en dessous de la capacité réelle.

### Mise à jour
Main puis edges. Aucune migration.

## [3.13.6] — 2026-12-09 — Nginx : relais des flux .ts par morceaux de 64 Ko

- **Avant.** Nginx lisait chaque flux .ts envoyé par le panel par morceaux de 4 à 8 Ko, avec une lecture et une écriture par morceau et par spectateur.
- **Maintenant.** Morceaux de 64 Ko (fichier `/etc/nginx/conf.d/iptv-proxy-buffers.conf`, posé par l'installation et par la mise à jour). Mesuré sur le banc à 80 lecteurs et 320 Mbps : 13 fois moins d'appels système côté Nginx, CPU de Nginx divisé par deux.
- Si Nginx refuse la configuration, le fichier est retiré et rien ne change (message affiché pendant la mise à jour).
- Mémoire : 64 Ko par lecteur .ts connecté (64 Mo pour 1 000 lecteurs).

### Mise à jour
Main puis edges. Aucune migration. La mise à jour recharge Nginx sans couper les flux.

## [3.13.5] — 2026-12-09 — Archive catch-up sur SFTP : les edges ne parcourent plus toute l'archive

### Le problème
Sur un stockage d'archive partagé en SFTP, chaque serveur faisait deux travaux sur **toute** l'archive, à travers le réseau :
- toutes les 10 minutes, la purge lisait le dossier de chaque chaîne de façon bloquante : pendant ce temps le serveur ne répondait plus (blocages de plusieurs secondes relevés sur un edge éloigné) ;
- toutes les 5 minutes, la mesure de l'espace utilisé interrogeait chaque fichier minute de chaque chaîne (des centaines de milliers de fichiers), ce qui occupait en continu le processus sshfs et le panel.

### Ce qui change
- La purge ne bloque plus le serveur (lectures et suppressions non bloquantes), sur tous les serveurs et tous les types de stockage.
- Sur un stockage SFTP, un edge ne purge et ne mesure plus que les chaînes qu'il archive lui-même. Il refait une passe complète une fois par jour. Le main continue de tout traiter.
- L'espace utilisé par chaîne est estimé sur 24 fichiers répartis au lieu d'interroger chaque fichier. Le chiffre affiché devient une estimation (écart de quelques pour cent).

### Mise à jour
Main puis edges. Aucune migration.

## [3.13.4] — 2026-12-09 — Modification de masse : toutes les lines, sans les restreamers

Lines → sélectionner au moins une line → « Modifier… ». Deux nouvelles options en bas de la fenêtre :
- **Appliquer à toutes les lines (pas seulement la sélection)** : l'action vise toutes les lines du panel, quels que soient la page et les filtres affichés. Une confirmation est demandée.
- **Exclure les lines restreamers** : les lines marquées restreamer ne sont pas modifiées. Fonctionne aussi sur une simple sélection.

Exemple : action « Serveur de connexion forcé », serveur choisi, les deux options cochées = tous les abonnés envoyés sur ce serveur, restreamers inchangés. Choisir « Automatique » de la même façon retire le serveur forcé.

- Rappel affiché dans la fenêtre : le serveur forcé est une priorité. S'il est hors ligne ou ne diffuse pas la chaîne, la line repasse en répartition automatique.
- « Toutes les lines » est réservé aux admins et aux actions de modification (bouquets, propriétaire, connexions max, expiration, serveur forcé). Supprimer, bannir, désactiver et couper restent limités à la sélection.

### Mise à jour
Main seul suffit. Aucune migration.

## [3.13.3] — 2026-12-09 — Format imposé sur une line : la chaîne se lance quand même

- **Avant.** Une line limitée à un seul format (case .ts ou .m3u8 décochée dans sa fiche) recevait un refus « Output not allowed » dès qu'un lien de l'autre format était ouvert.
- **Maintenant.** La chaîne part dans le format autorisé :
  - line en .ts seul, lien .m3u8 ouvert : le flux .ts est servi à la même adresse ;
  - line en .m3u8 seul, lien .ts ouvert : le lecteur est redirigé vers la playlist .m3u8.
- La playlist `get.php` et les liens à jeton donnent directement les liens du format autorisé, même si l'autre est demandé.
- Aucun changement pour les lines qui autorisent les deux formats, ni pour les restreamers (toujours en .ts).

### Mise à jour
Main puis edges. Aucune migration.

## [3.13.2] — 2026-12-09 — Edges éloignés du main : beaucoup moins d'allers-retours

### Le problème
Un edge lit ses données dans le PostgreSQL et le Redis du main. Quand il est dans un autre pays, chaque lecture coûte 40 à 60 ms. Or l'ouverture d'une chaîne en faisait environ 18 l'une après l'autre (près d'une seconde avant la première image), et chaque segment HLS 4 à 5.

### Ce qui change
- **Ouverture d'une chaîne en .ts : environ 6 allers-retours au lieu de 18.** La fiche de connexion part en un seul envoi, l'historique s'écrit sans faire attendre le lecteur, et les contrôles déjà faits ne sont plus refaits.
- **Segments HLS : le plus souvent aucun aller-retour**, un seul toutes les 10 secondes par lecteur (avant : 4 à 5 par segment).
- **Gardé en mémoire du serveur** : la line et son contenu (30 s au lieu de 5), la fiche de la chaîne (5 s), le résultat « IP bannie ou non » (5 s), « line pleine ou non » (2 s).
- **Liste des serveurs** : état de tous les serveurs lu en une fois (avant : deux lectures par serveur, soit 24 pour 12 serveurs, à chaque rechargement). Elle est ensuite servie depuis la mémoire pendant sa relecture : plus aucune ouverture de chaîne ne l'attend.
- **Une modification de line reste immédiate** : elle vide la mémoire de tous les serveurs par un message, au lieu d'attendre l'expiration.

### Suivi des connexions .ts (suite de la 3.12.2)
- Un lecteur qui se reconnecte sur la même chaîne ne voit plus sa connexion effacée par la fermeture de l'ancienne (dans la plupart des cas ; sinon elle revient en 10 secondes au plus).
- Un flux resté ouvert sans fiche ne peut plus prendre la place d'une autre chaîne sur une line à sa limite : c'est lui qui est coupé.

### Mise à jour
Main puis edges (les messages d'invalidation sont émis par le main et lus par tous). Aucune migration.

## [3.13.1] — 2026-12-09 — Guide TV accessible depuis l'accueil de l'espace client

- Le guide des programmes n'est plus un onglet du lecteur web : c'est une page de l'espace client (`/client/guide`), ouverte par le bouton **Guide TV** en haut de l'accueil, à côté du status des services.
- Il suit le thème clair ou sombre de l'espace client et ne dépend plus de la compatibilité du navigateur avec le lecteur.
- L'ancienne adresse `/client/watch/guide` renvoie vers la nouvelle.

### Mise à jour
Main seul suffit. Aucune migration.

## [3.13.0] — 2026-12-09 — Guide des programmes dans l'espace client

### Nouveau : page « Guide TV » de l'espace client
- Nouveau bouton **Guide TV** en haut de l'accueil de l'espace client (adresse `/client/guide`), sur ordinateur et sur téléphone. Le guide ne dépend pas du lecteur web.
- Grille : une ligne par chaîne, les heures en colonnes, le programme en cours surligné et un trait à l'heure actuelle.
- Navigation : « Plus tôt », « Maintenant », « Plus tard » (par tranches de 6 heures), choix du jour (hier à 7 jours après), filtre par catégorie, favoris, recherche d'une chaîne.
- Un clic sur un programme affiche son horaire et son résumé, avec un bouton « Regarder » qui ouvre la chaîne dans le lecteur. Un clic sur le nom d'une chaîne fait la même chose.
- Seules les chaînes de l'abonnement qui ont un EPG sont listées. Les programmes sont chargés par groupes de 40 chaînes au fil du défilement.

### Mise à jour
Main seul suffit (l'espace client est servi par le main). Aucune migration.

## [3.12.4] — 2026-12-08 — Blocages du main : EPG des applications et paquet des edges

### Ce que montrait le diagnostic
Le worker était au repos 84 % du temps mais se figeait par à-coups (jusqu'à 1,6 s). Pendant un blocage, tout attend : panel, API des applications, démarrage des chaînes. Trois causes trouvées dans le code.

### EPG des applications (`/xmltv.php`)
- **Avant.** L'EPG complet d'une line (plusieurs dizaines de Mo) était gardé en texte dans Redis. À chaque appel d'une application, le worker le relisait et le décodait en entier, puis le recompressait. À l'expiration du cache (10 min), il était reconstruit d'un seul bloc, et autant de fois qu'il y avait d'applications à le demander au même moment.
- **Maintenant.** Il est gardé compressé et envoyé tel quel. La construction rend la main aux autres requêtes toutes les 5 000 émissions, la compression se fait hors de la boucle Node, et une seule construction a lieu par worker pour un même EPG.
- Mesuré sur le banc (400 chaînes, 68 400 émissions, 30 Mo) : réponse depuis le cache en 48 ms, 690 Ko transférés ; pendant la construction, les autres requêtes attendent 0,3 s au plus.
- **Erreur corrigée au passage.** La clé du cache ne dépendait que du nombre de chaînes : deux lines avec des bouquets différents mais de même taille pouvaient recevoir le même EPG. Elle dépend maintenant de la liste exacte des chaînes.

### Listes des applications (`player_api.php`)
La compression des grosses listes (chaînes, films, séries) se faisait dans la boucle Node à chaque expiration du cache. Elle se fait maintenant en dehors.

### Paquet de mise à jour des edges
Le main recompressait tout le panel à chaque demande d'un edge (6 s d'un cœur sur une machine à 2 cœurs). Le paquet est maintenant gardé tant que la version installée ne change pas, et construit en priorité basse.

### Mise à jour
Main seul suffit pour ces corrections ; mettre aussi les edges à jour pour garder la même version partout. Aucune migration.

## [3.12.3] — 2026-12-08 — Line pleine : les refus ne saturent plus le serveur

### Le problème
Quand une line atteignait sa limite (par exemple 500 connexions), chaque lecteur refusé réessayait en boucle, et chaque tentative coûtait cher :
- le serveur relisait toutes les connexions de la line (500 fiches) pour constater qu'elle était pleine ;
- une ligne était écrite dans le journal système à chaque refus ;
- le main faisait tout le contrôle (base de données, choix du serveur) puis redirigeait vers l'edge, qui refusait à son tour ;
- le lecteur refusé recevait la vidéo « limite de connexions » : un flux vidéo de plus par refus, non compté dans les connexions.
Avec des centaines de lecteurs en trop, le main et les edges saturaient : panel lent, chaînes longues à démarrer, coupures.

### Ce qui change
- **Refus immédiat.** La liste des connexions d'une line pleine est gardée 2 secondes : un nouvel appareil est refusé sans rien relire. Mesuré sur le banc avec une line à 20 connexions : 400 tentatives refusées en 1,4 s, 40 lectures de fiches au lieu de 8 000, 1 ligne de journal au lieu de 400.
- **Refus dès le main**, avant les requêtes en base et la redirection vers l'edge.
- **Journal : une ligne par minute et par line** pour « limite de connexions atteinte ».
- **Vidéo « limite de connexions » réservée aux petites lines** (5 connexions au plus, hors restreamer). Au-delà, réponse courte « 429 Max connections reached ».
- Un appareil déjà connecté n'est pas concerné : zapping et reprise de lecture fonctionnent comme avant sur une line pleine.
- Après la libération d'une place, un nouvel appareil peut attendre jusqu'à 2 secondes avant d'être accepté.

### Mise à jour
Main puis edges. Aucune migration.

## [3.12.2] — 2026-12-06 — Connexions invisibles (correctif important) + status des services dans Discord

### Des flux .ts pouvaient couler sans apparaître dans les connexions
Deux défauts du suivi des connexions, tous deux corrigés. Ils touchaient surtout les restreamers (un seul serveur, un seul user-agent, beaucoup de chaînes).
- **Sonde puis lecture.** Un logiciel de restream ouvre la chaîne une première fois pour l'analyser, puis une seconde fois pour la diffuser, avec la même IP et le même user-agent. Les deux ouvertures partageaient une seule fiche de connexion ; quand la première se fermait, la fiche était supprimée alors que la seconde continuait de recevoir le flux. Résultat : une connexion visible quelques secondes, puis plus rien, alors que la chaîne tournait toujours chez lui.
- **Plusieurs chaînes depuis le même appareil.** Chaque nouvelle chaîne ouverte depuis la même IP et le même user-agent effaçait de la liste les précédentes, sans couper leur flux. Un restreamer qui tirait 30 chaînes n'en montrait qu'une ; une line à 1 connexion pouvait lire plusieurs chaînes en .ts en même temps.

### Ce qui change
- **Un flux .ts qui coule a toujours sa connexion dans le panel.** Toutes les 10 secondes, chaque flux vérifie que sa fiche existe ; si elle a disparu, elle est recréée avec les mêmes contrôles (limite de connexions, règles IP). Si le contrôle refuse, le flux est coupé.
- La fiche partagée par plusieurs ouvertures identiques n'est fermée qu'à la fermeture de la dernière.
- Toutes les chaînes .ts ouvertes par un même appareil sont listées et comptées. Line restreamer : chaque chaîne tirée apparaît.
- Zapping sur une line à la limite : l'ancienne chaîne du même appareil est remplacée comme avant, mais son flux est maintenant **réellement coupé** (10 secondes au plus). Une line à 1 connexion ne peut plus lire deux chaînes .ts à la fois.
- HLS (.m3u8), films, séries et replay : comportement inchangé.
- Pour retrouver qui a tiré une chaîne ces derniers jours : Connexions → Historique, filtre sur la chaîne. Chaque ouverture y est enregistrée, même quand elle n'apparaissait plus dans les connexions actives.

### Status des services dans un salon Discord
- Paramètres → Intégrations → « Discord : status des services » : lien du webhook, intervalle (10 secondes au minimum), services publics seulement ou tous.
- Le panel publie **un seul message** puis le modifie à chaque passage : état de chaque service, temps de réponse, disponibilité sur 24 h, nombre de pannes. Message supprimé dans Discord : il est recréé. Limite de Discord atteinte : le panel attend puis reprend seul.
- Bouton « Enregistrer et tester l'envoi Discord ». Seuls les liens de webhook Discord sont acceptés.

### Mise à jour
Main puis edges (le correctif des connexions agit sur le serveur qui sert le flux, donc sur les edges). Aucune migration.

## [3.12.1] — 2026-12-06 — CORRECTIF DE SÉCURITÉ, à installer sans attendre

### Faille : un abonné pouvait obtenir un lien interne donnant un flux sans line
- **Cause.** Quand une chaîne diffusée par un edge est lue dans le lecteur web de l'espace client, le main la récupère par un lien interne (`/internal/relay/…?token=…`). Si ce relais échouait, FFmpeg écrivait ce lien dans son journal, et le bouton « Diagnostic » du lecteur web renvoyait ces lignes à l'abonné. Le jeton de ce lien était fixe, sans date de fin, accepté depuis n'importe quelle adresse, et sa lecture ne créait aucune connexion visible.
- **Conséquence.** Avec ce lien, la chaîne se lisait directement sur le serveur, sans line, sans apparaître dans les connexions, même après l'expiration de l'abonnement.

### Corrections
- Le diagnostic du lecteur web ne renvoie plus aucun lien : tous les liens (et leurs jetons) sont masqués. Le lien de la source d'un film et les arguments FFmpeg ne sont plus renvoyés non plus.
- **Tous les anciens jetons internes sont invalidés** à l'installation de cette version (nouveau secret tiré au hasard, stocké en base).
- **Les liens internes ne répondent plus qu'aux serveurs du panel** (adresses du main et des edges). Réglages dans Règles de sécurité : « Accès internes réservés aux serveurs du panel » (activé) et « Adresses autorisées pour les accès internes ».
- Chaque accès interne est écrit dans Logs → System Logs ; chaque refus y apparaît en erreur, avec l'adresse IP.
- Bouton **« Régénérer les jetons internes »** (Règles de sécurité) : invalide tous les liens internes d'un coup, les relais en cours sont coupés en quelques secondes puis repartent.
- Les jetons et mots de passe de liens sont masqués dans tous les journaux et dans le message d'erreur des flux.

### Deuxième faille corrigée : adresse IP falsifiable
- Un client pouvait annoncer l'adresse IP de son choix (en-tête `X-Forwarded-For`) : le panel la croyait. Cela permettait de contourner les bannissements, le blocage datacenter / VPN, le pays imposé, les IP autorisées d'une line et la limite de tentatives de connexion.
- Désormais seule l'adresse vue par le Nginx du serveur est retenue ; seul un serveur du panel peut relayer l'adresse d'un client. Avec Cloudflare activé, l'en-tête Cloudflare n'est cru que si la requête vient réellement de Cloudflare.
- Si le panel est derrière un autre proxy que Nginx ou Cloudflare, indiquer le nombre de proxys dans `backend/.env` : `TRUST_PROXY=2`.

### Mise à jour
- **Principal, puis les edges immédiatement après.** Entre les deux, les relais entre le main et un edge resté en ancienne version sont refusés (les chaînes qu'un edge lit directement à la source ne sont pas touchées).
- Après la mise à jour, regarder Logs → System Logs : une ligne « Accès interne REFUSÉ … depuis <adresse> » désigne soit un pirate, soit un de vos serveurs qui sort avec une autre adresse que celle de sa fiche (à ajouter alors dans « Adresses autorisées pour les accès internes »).

## [3.12.0] — 2026-12-05

### Sécurité : listes de datacenters et de VPN téléchargées
- Les réseaux (ASN) de **datacenters** et de **VPN** viennent maintenant des listes X4BNet/lists_vpn (environ 940 datacenters et 27 VPN), à la place de la petite liste intégrée de 28 réseaux. L'ASN de chaque adresse IP vient toujours de la base GeoIP du panel (DB-IP).
- **Mise à jour automatique toutes les 2 semaines** par le serveur principal ; les edges reçoivent la liste par la base. Premier téléchargement dans la minute qui suit la mise à jour du panel. Bouton « Mettre à jour maintenant » dans Sécurité → VPN / Datacenters.
- Si le téléchargement échoue, l'ancienne liste est gardée (et, avant tout téléchargement, la liste intégrée) ; nouvelle tentative 12 heures plus tard. Une liste vide ou tronquée n'écrase jamais la précédente.
- L'onglet **VPN / Datacenters** affiche les deux listes, leur date, une recherche par numéro ou par nom, et le bouton « Autoriser » par réseau.

### Deux règles distinctes : datacenter et VPN
- Une IP d'un réseau **datacenter** est refusée (« Datacenter blocked ») si la line n'est pas restreamer. Réglage global inchangé : « Bloquer les serveurs d'hébergement ».
- Une IP d'un réseau **VPN** est refusée (« VPN blocked »). Nouveau réglage global : « Bloquer les VPN connus » (activé).
- **Par line** (fiche de la line, administrateur) : « Autoriser les datacenters (les VPN restent bloqués) » et « Autoriser les VPN ». On peut donc ouvrir les datacenters à une line tout en lui bloquant les VPN.
- Un réseau présent dans les deux listes compte comme VPN.
- Inchangé : les lines restreamer, les lines avec « Bypass ISP bloqués » et les réseaux de l'onglet « Autorisés » passent toujours.
- Un changement sur une line s'applique en 5 secondes au plus.

### Mise à jour
- Principal d'abord, puis les edges.

## [3.11.2] — 2026-12-05

### Boîte VOD : série déjà présente reconnue
- **Ajout de plusieurs éléments** (« Ajouter avec titre deviné + TMDB ») : la fenêtre indique pour chaque série déjà dans le panel « Série : X déjà dans Netflix » avec le nombre d'épisodes à ajouter. Ces épisodes rejoignent leur série, sans rien demander.
- La catégorie n'est demandée que s'il y a de **nouvelles** séries dans la sélection ; elle est alors pré-cochée avec la catégorie des séries déjà présentes du même lot, et les nouvelles séries sont listées.
- **Ajout d'un épisode seul** : même message sous la série choisie.
- Une série est reconnue même sans ses accents dans le nom du fichier (« Serie X » = « Série X »). Avant, cela créait une deuxième série. Vaut aussi pour l'import massif et les dossiers surveillés.

### Boîte VOD : fiche TMDB automatique pour un film
- À l'ouverture de « Ajouter », la fiche TMDB est cherchée toute seule, puis à chaque modification du titre ou de l'année. Le bouton devient « Revérifier sur TMDB ».

### Mise à jour
- Principal seulement.

## [3.11.1] — 2026-12-05

### Séries : fusion de plusieurs séries en une
- Séries → cochez les séries à réunir → **« ⇄ Fusionner en une série… »**. Chaque série devient une saison : le numéro est lu dans le nom (« …-Vol 3 » → saison 3) et reste modifiable ; le nom de la série fusionnée est proposé sans le « Vol N ».
- La série de la plus petite saison est conservée (fiche, affiche, catégories) et renommée ; les épisodes des autres y sont déplacés, puis ces séries sont supprimées. Les bouquets et les statistiques de visionnage suivent.
- Refus, sans rien modifier, si deux séries iraient dans la même saison avec les mêmes numéros d'épisode.
- Opération non réversible. Cliquez ensuite sur TMDB pour compléter la fiche et les titres d'épisodes.

### Import : une série découpée en volumes n'est plus créée en plusieurs séries
- Cause : un nom comme « Les Contes de la Crypte-Vol 1 », « …-Vol 2 » était pris tel quel comme nom de série, donc une série par volume.
- Désormais un numéro de volume en fin de nom (**Vol N, Volume N, Saison N, Tome N**) est retiré du nom et devient le numéro de saison, à l'import massif, dans les dossiers surveillés et à l'ajout de fichiers. Si le fichier porte déjà une vraie saison (S02, S03…), elle est gardée.
- Les séries déjà créées ne sont pas corrigées toutes seules : utilisez la fusion ci-dessus.

### Mise à jour
- Principal d'abord, puis les edges.

## [3.11.0] — 2026-12-02

### Qualité adaptative (HLS multi-débits)
- Pour les chaînes dont la **source propose déjà plusieurs qualités** (lien .m3u8 « maître » : 360p, 540p, 720p, 1080p…). Le panel recopie chaque qualité **sans réencodage** et donne aux lecteurs HLS une playlist qui les liste : le lecteur (TiviMate, VLC…) choisit la qualité selon la connexion et en change tout seul, à la hausse comme à la baisse.
- **Activation** : fiche du stream → onglet Sources → « Qualité adaptative ». Le bouton **Vérifier la source** affiche les qualités que la source propose. **Redémarrez le flux** après avoir changé le réglage.
- Les lines doivent lire en **m3u8** : l'adaptatif n'existe pas en sortie .ts.
- Ce qui ne change pas : la sortie .ts, le catch-up, les enregistrements, le lecteur web de l'espace client et le relais entre serveurs gardent **la qualité la plus haute**.
- Les qualités sont découpées par le même FFmpeg, avec les mêmes numéros de segments : le changement de qualité se fait sans trou ni répétition.
- Coût : pas de processeur en plus (copie), mais le débit entrant et l'espace disque du flux deviennent la somme des qualités (ex. 8 + 5 + 3 + 1,2 + 0,7 = 18 Mbit/s entrants au lieu de 8). Six qualités au plus.
- Sans effet, avec une ligne dans les journaux : source à une seule qualité, flux réencodé (profil de transcodage, désentrelacement), pistes choisies à la main, ou serveur qui reçoit le flux en relais d'un autre serveur.
- Le journal du flux indique au démarrage les qualités trouvées.
- Pendant une publicité insérée, seule la qualité la plus haute porte la publicité.

### Mise à jour
- Principal d'abord, puis **tous les edges** : c'est le serveur qui diffuse la chaîne qui produit et sert les qualités.

## [3.10.1] — 2026-12-02

### Recherche globale : insensible aux accents
- « serie » trouve « Série », « odyssee » trouve « L'Odyssée », « tele » trouve « Télé », et inversement. Majuscules et minuscules indifférentes, comme avant.
- Vaut pour tous les types : lines, chaînes, films, séries, utilisateurs, bouquets, serveurs, et les pages du menu.

### Mise à jour
- Principal seulement.

## [3.10.0] — 2026-12-02

### Recherche globale
- Nouvelle barre de recherche en haut du panel (raccourci **Ctrl+K**) : pages du menu, lines (identifiant, e-mail, MAC, notes, numéro), chaînes et radios, films, séries, utilisateurs, bouquets, serveurs.
- Un résultat ouvre la page concernée avec la recherche déjà remplie. Flèches haut / bas et Entrée au clavier.
- Sur téléphone : icône loupe en haut, fenêtre de recherche en pleine largeur.
- Chacun ne voit que ce à quoi il a droit : un revendeur ne trouve que ses lines (et celles de ses sous-revendeurs) et les pages de son menu.

### Bilan annuel
- **Le nombre d'abonnés n'est plus affiché nulle part** : « n°10 sur 150 abonnés » devient « n°10 du classement », dans l'e-mail et sur la page du Bilan. Le total n'est même plus transmis à la page.
- **E-mail en mode sombre sur téléphone** : l'e-mail se déclare en couleurs sombres fixes, chaque fond a une couleur de repli, et le bouton blanc (qui virait au noir) devient un bouton coloré. Même aspect en mode clair et en mode sombre.
- **Composer l'e-mail du Bilan** : Paramètres généraux → E-mail → « E-mail du Bilan annuel » → Composer l'e-mail. Sujet, message d'introduction (variables {username}, {year}, {panel}, {hours}), aperçu en direct, envoi d'un test. Les chiffres et le bouton sont ajoutés automatiquement.
- Le sujet du Bilan se règle maintenant dans ce composeur (l'ancien champ a été retiré ; sa valeur est gardée).

### Mise à jour
- Principal seulement.

## [3.9.5] — 2026-12-02

### Audience : lancements de films et d'épisodes surestimés
- Cause : un même film était recompté toutes les 10 minutes de lecture. Un film de 2 heures comptait jusqu'à 12 lancements, et chaque reprise ou avance rapide pouvait en ajouter.
- Désormais **un seul lancement par line et par film (ou épisode) tant que la lecture continue** : reprises, avances rapides et reconnexions ne comptent plus. Un nouveau lancement n'est compté qu'après 4 heures sans aucune lecture de ce contenu.
- Les simples vérifications de lien par les applications (requêtes HEAD) ne comptent plus.
- Les chiffres déjà enregistrés ne sont pas recalculés : les lancements d'avant la mise à jour restent trop élevés. Les nouvelles périodes sont justes. Le temps regardé et les chaînes TV ne sont pas concernés.

### Mise à jour
- Principal d'abord, puis les edges (les edges qui servent de la VOD comptent aussi les lancements).

## [3.9.4] — 2026-12-02

### Audience : pages qui chargeaient sans fin
- Cause : chaque ouverture relisait tout l'historique des connexions de la période (plusieurs millions de lignes) pour compter sessions, IP, appareils et pays. Sur une grosse base, la réponse n'arrivait jamais et chargeait le serveur.
- Les pages Vue d'ensemble, Chaînes et Lines lisent maintenant des résumés journaliers, tenus à jour en tâche de fond. Banc à 6 millions de connexions sur 30 jours : 0,3 s au lieu de plusieurs dizaines de secondes, chiffres identiques.
- **Après la mise à jour** : les résumés de l'historique se calculent tout seuls, un jour à la fois, du plus récent au plus ancien, sur un seul cœur. Compter une à quelques minutes. Pendant ce temps un bandeau indique le nombre de jours restants ; les chiffres de sessions se complètent d'eux-mêmes.
- Aujourd'hui et hier sont recalculés toutes les 5 minutes : les chiffres de sessions du jour ont donc jusqu'à 5 minutes de retard. Le temps regardé, les lancements et l'onglet Temps réel ne changent pas.
- Les résumés sont gardés 400 jours, même quand la rétention de l'historique des connexions est plus courte : les sessions des périodes passées restent consultables.

### Mise à jour
- Principal seulement.

## [3.9.3] — 2026-11-28

### Lines : e-mail facultatif pour une line restreamer
- À la création d'une line avec la case **Restreamer** cochée, le bouton « Enregistrer » restait grisé tant que l'e-mail était vide. Corrigé : l'e-mail est facultatif pour un restreamer (création par un administrateur), obligatoire pour les autres lines.

### Mise à jour
- Principal seulement.

## [3.9.2] — 2026-11-27

### Sécurité : bans automatiques visibles dans Bloqué → IP
- Une IP bannie automatiquement (trop d'identifiants faux, flood) n'apparaissait que dans l'onglet « Bans automatiques », absent du menu. Elle s'affiche maintenant en haut de **Sécurité & accès → Bloqué → IP**, avec le motif, le temps restant et un bouton pour débannir.
- **Ban automatique de 5 minutes** au lieu de 60. La mise à jour passe le réglage à 5 s'il était resté à 60 ; une autre valeur choisie par vous est gardée. Réglage : Règles de sécurité → « Durée du bannissement automatique ».
- Les bans déjà en cours gardent leur durée d'origine : débannissez-les à la main si besoin.

### Mise à jour
- Principal seulement.

## [3.9.1] — 2026-11-27

### Espace client : connexion avec l'e-mail
- Le client peut se connecter avec son pseudo **ou l'adresse e-mail de son compte**, avec le même mot de passe. Le champ s'appelle maintenant « Pseudo ou e-mail ».
- Si plusieurs lines ont le même e-mail et le même mot de passe, c'est la line active qui expire le plus tard qui s'ouvre.
- Les applications IPTV (lien M3U, Xtream) continuent d'utiliser le pseudo uniquement.

### E-mails de création et d'expiration : destinataire au choix
- Fiche d'une line : à côté de « Envoyer l'e-mail de création » et « Envoyer le rappel d'expiration », un champ **Autre destinataire**. Vide = e-mail du compte.
- Fenêtre affichée après la création d'une line : même champ sous « Envoyer l'e-mail de création ».
- L'e-mail du compte n'est pas modifié. L'adresse utilisée est écrite dans le journal d'activité.
- Les rappels d'expiration automatiques partent toujours vers l'e-mail du compte.

### Mise à jour
- Principal seulement.

## [3.9.0] — 2026-11-27

### IPTV Checker (menu Contenu)
- **IPTV status checker** : collez un ou plusieurs liens de line (lien M3U `get.php`, `player_api.php` ou lien de lecture), 50 maximum. Pour chaque line : `server_host`, `streaming_port`, `username`, `status`, `line_type`, `start_date`, `expiry_date`, `allow_connection`, `active_connection`, `last_connection`, `server_time`, `powered_by`. Fonctionne avec tout serveur compatible Xtream. Le mot de passe est masqué à l'affichage.
- `last_connection` n'existe pas dans l'API Xtream : il n'est rempli que pour les lines de ce panel.
- **M3U playlist checker** : collez un ou plusieurs liens de playlist (10 maximum). La playlist est préchargée et ses catégories s'affichent avec leur nombre de chaînes. Ouvrez une catégorie, puis « Scanner la catégorie » ou cochez quelques chaînes et « Scanner la sélection ».
- Pour chaque chaîne : en ligne / hors ligne, qualité (ex. 1080p 50), résolution, codecs vidéo et audio, temps de réponse. Barre d'avancement et bouton Arrêter.
- « Tests simultanés » (1 par défaut) : chaque test occupe une connexion de la line. Ne dépassez pas le nombre de connexions autorisées de la line, sinon des chaînes en ligne apparaissent hors ligne.
- Réservé aux administrateurs. Aucun lien ni mot de passe n'est écrit dans les journaux.

### Mise à jour
- Principal seulement.

## [3.8.1] — 2026-11-26

### Recordings : plantage corrigé
- La page plantait (« can't access property stream_id ») à la fermeture du formulaire d'enregistrement, y compris après un enregistrement réussi. Corrigé.

### Historique des connexions : recherche rapide, sans charger le serveur
- Sur une table de plusieurs millions de lignes, chaque recherche relisait tout et comptait tout, et une requête partait à chaque lettre tapée : les requêtes s'empilaient et prenaient le processeur.
- Le compte s'arrête à 10 000 (« plus de 10000 résultat(s) ») ; la liste suit l'ordre des dates et s'arrête dès que la page est remplie.
- Deux index de recherche texte (user-agent, ISP) sont créés en tâche de fond, une minute après le démarrage du principal, sans bloquer les connexions. Durée : quelques minutes sur une très grosse table ; la recherche devient instantanée ensuite.
- Une recherche est coupée au bout de 20 secondes avec un message, et n'utilise plus qu'un cœur.
- La recherche part 0,7 s après la dernière touche, et seulement quand l'onglet Historique est ouvert.

### Profils de transcodage
- Pré-configurateur : nouveau choix **HEVC — Intel Quick Sync** (H.265 encodé par la puce graphique Intel, presque sans processeur).

### Mise à jour
- Principal seulement.

## [3.8.0] — 2026-11-26

### Recordings : un programme devient un film
- Nouvelle page **Contenu → Recordings** : tous les enregistrements, avec date, durée, titre et chaîne, serveur, statut (**En attente**, **Enregistrement**, **Terminé**, **Échec**), lecteur et actions. Un enregistrement terminé se lit depuis sa ligne.
- Trois façons d'enregistrer : **Guide TV** → clic sur un programme → « Enregistrer » ; **archive catch-up d'une chaîne** (icône horloge de la chaîne) → icône film sur un programme déjà diffusé → « Enregistrer en VOD » ; **« Créer un enregistrement »** → chaîne, début, fin.
- Dans les trois cas : titre, catégories et bouquets du film créé. À la fin, le film apparaît dans **Films**, lisible par les lines.
- Programme à venir ou en cours : la chaîne démarre toute seule à l'heure de début (y compris en « à la demande ») et reste allumée jusqu'à la fin. Une coupure du flux ne casse pas l'enregistrement : la suite est ajoutée au même fichier.
- Programme déjà diffusé : repris dans l'archive catch-up de la chaîne, à la minute près. Le catch-up doit être activé et couvrir encore l'horaire.
- Fichier final en MP4, sans réencodage (aucune charge CPU notable). Stocké sur le serveur principal ; dossier réglable dans Paramètres généraux → Replay (« Dossier des enregistrements »). Durée maximale : 12 heures.
- Suppression : la corbeille enlève l'enregistrement, le fichier et le film ; la croix retire seulement la ligne et garde le film.
- Une chaîne arrêtée à la main par un administrateur n'est pas relancée : l'enregistrement passe en Échec avec le motif.

### Films et séries
- **Recherche TMDB au fil de la frappe** : dans « Nouveau film » / « Nouvelle série », les résultats s'affichent dès 3 lettres tapées, sans cliquer sur TMDB.
- **Fiche complète dès le choix d'un résultat** : genre, réalisateur, casting, fond, affiche, note, année et synopsis sont remplis tout de suite dans le formulaire.
- **Séries triables** : clic sur **Saisons** (nouvelle colonne), **Épisodes** ou **Note** pour trier ; second clic pour inverser. Une flèche haut / bas indique le sens (sur tous les tableaux triables du panel).
- **Épisodes d'une série** : rangés par saison, avec un titre par saison et des boutons S01, S02… pour n'afficher qu'une saison.
- **Modifier un épisode** (depuis la série ou l'onglet Épisodes) et **ajouter un épisode** : bouton « Parcourir un serveur » à côté de la source, pour choisir un fichier dans un répertoire au lieu de coller un lien.

### Paramètres généraux : fréquence d'actualisation
- Nouveau réglage « Fréquence d'actualisation des données en direct » (2 à 60 secondes, 5 par défaut) : connexions actives, flux allumés, débits, état des serveurs. Pris en compte en quelques secondes, sans redémarrage.

### Mise à jour
- Principal d'abord, puis les edges. Un edge resté en version antérieure ne peut pas fournir ses archives pour « Enregistrer en VOD » (message explicite) ; le reste fonctionne.

## [3.7.0] — 2026-11-26

### Streams : catch-up dans la modification de masse
- Sélectionnez plusieurs streams → « Modifier » : trois nouveaux champs. **Catch-up / replay** (inchangé, activer, désactiver), **durée conservée** en jours ou en heures, et **serveur d'enregistrement** (inchangé, tous les serveurs diffuseurs, ou un serveur précis). Plus besoin d'ouvrir chaque stream.
- L'enregistrement démarre ou s'arrête tout seul dans les secondes qui suivent, sans redémarrer les flux.

### Mobile : chiffres en direct dans la barre du haut
- Sur téléphone, à côté du menu : **connexions actives**, **streams allumés** et **débit entrant / sortant** de tous les serveurs, mis à jour toutes les 5 secondes.

### Profils de transcodage : pré-configurateur
- Le profil se construit avec des listes : vidéo (copie, H.264 ou HEVC sur processeur, carte NVIDIA ou Intel Quick Sync), résolution, débit, images par seconde, vitesse d'encodage, désentrelacement, audio (copie ou AAC, débit, stéréo). **La commande FFmpeg s'écrit toute seule** et reste modifiable à la main.

### Menu : trois pages sorties des Paramètres généraux
- **Infrastructure → Transcode Profiles**, **Système → Sauvegardes** et **Logs → Logs & rétention** sont maintenant des pages à part. Leurs onglets ont disparu de Paramètres généraux.

## [3.6.1] — 2026-11-26

### Historique des connexions : filtre par user-agent
- **Live Connections → Historique** : nouveau champ « User-agent (contient) ». Il cherche un morceau de texte dans le user-agent complet, sans tenir compte des majuscules (ex. `vlc`, `smarters`, `lavf`, `okhttp`), et se combine avec les autres filtres (line, chaîne, IP, ISP, type, dates).
- Le user-agent complet s'affiche au survol de la colonne « Appareil ».

## [3.6.0] — 2026-11-26

### Export de la base au format XUI ONE / Xtream UI
- **Paramètres → Sauvegardes → « Exporter au format XUI ONE / Xtream UI »** : génère et télécharge un fichier `.sql.gz` MySQL au choix au format **XUI ONE / XC_VM** ou **Xtream UI / Xtream Codes v2**.
- **Contenu** : chaînes et radios (sources, logo, EPG, catch-up, serveurs), films et épisodes (fiche, affiche, serveur de stockage sous la forme `s:<serveur>:/chemin`), séries, catégories, bouquets, lines avec identifiant et mot de passe, notes, appareils MAG et Enigma2 avec leur numéro, packages, revendeurs, serveurs edge, sources EPG.
- **Utilisation** : le fichier contient des données seules, à charger dans la base d'un panel déjà installé : `gunzip -c fichier.sql.gz | mysql -u root -p xui`. Ce qui existe déjà là-bas (compte admin, serveur principal) n'est pas écrasé.
- **À savoir** :
  - Les mots de passe des revendeurs ne peuvent pas être repris (chiffrement différent) : ils sont à redéfinir dans le panel cible. Les super-administrateurs ne sont pas exportés.
  - Dans ces panels, chaînes, films et épisodes partagent une même numérotation. Si vos identifiants se chevauchent, ceux des films et des épisodes sont décalés (le fichier et l'écran l'indiquent). Une base elle-même importée de XUI garde ses identifiants.
  - Ne sont pas exportés : journaux, activité, statistiques, replays, réglages du panel, groupes de droits.
  - Ce n'est pas une sauvegarde de ce panel : les sauvegardes habituelles restent le moyen de le restaurer.
- **Import** : le panel accepte maintenant aussi les dumps Xtream UI utilisant les tables `series`, `series_episodes`, `packages`, `streaming_servers`, `streams_sys`, et les dumps écrits en `INSERT IGNORE` / `REPLACE`.

## [3.5.0] — 2026-11-26

### Load Balancing (menu Infrastructure)
- **Nouvelle page** qui regroupe tout ce qui décide vers quel serveur un lecteur est envoyé : le mode de répartition, et un tableau de tous les serveurs avec leur **poids**, leur **limite de bande passante** et leur **limite de lecteurs**, modifiables directement et enregistrés en une fois. Recherche et pagination : prévu pour des centaines de serveurs. Le tableau montre aussi l'état, les lecteurs et le débit sortant de chaque serveur, avec son pourcentage de la limite.
- **Mode « bande passante » refait.** Avant : le serveur qui envoyait le moins de débit. Maintenant : le serveur qui a **la plus grande limite de bande passante est prioritaire**, et il reçoit les lecteurs **jusqu'à 90 % de sa limite** ; ensuite c'est le suivant par limite décroissante. Exemple : Edge 01 et Edge 02 à 3 Gbps chacun — Edge 01 se remplit jusqu'à 2,7 Gbps, puis Edge 02 prend la suite ; un serveur à 10 Gbps passe avant eux.
  - À limite égale : le poids le plus fort, puis le plus petit ID.
  - Un serveur sans limite (0) n'a pas de capacité connue : il passe après les serveurs limités. **Renseignez la limite de bande passante de chaque serveur** pour que ce mode fonctionne comme prévu.
  - Tous les serveurs au-dessus de 90 % : le moins rempli est choisi (personne n'est refusé).
  - Comme dans les autres modes, un serveur qui diffuse déjà la chaîne passe avant un serveur qui devrait la démarrer.
- Le mode reste aussi visible dans Paramètres → Streaming & lecture.

## [3.4.2] — 2026-11-26

### Sauvegarde : budget CPU garanti
- La sauvegarde mesure maintenant, toutes les 2 secondes, le CPU réellement consommé par ses trois processus — `pg_dump`, `gzip` et le processus PostgreSQL « COPY » — et ajuste son rythme pour que **leur somme reste autour de 20 % d'un cœur**, quelle que soit la machine et le contenu de la base. Le débit fixe de la 3.4.1 ne protégeait pas un serveur plus lent ou une base aux lignes coûteuses, où PostgreSQL pouvait encore prendre un demi-cœur.
- Mesuré sur une base de test de 670 Mo : total moyen 15 %, 24 % au 95e centile, 28 % en pointe brève.
- La sauvegarde est plus lente quand le serveur est chargé, c'est voulu. Le budget se change avec le réglage `backup_cpu_percent` (5 à 100, défaut 20).
- Pour vérifier qu'un serveur est bien à jour : dans `htop`, la ligne `pg_dump` contient `--exclude-table-data=epg_programmes`.

## [3.4.1] — 2026-11-25

### Sauvegarde : gzip ne prend plus un cœur entier
- La priorité basse posée en 2.9.56 ne suffisait pas : sur un serveur au repos, gzip utilisait quand même un cœur à 100 % pendant toute la sauvegarde. Deux corrections :
  - **Débit plafonné** : la sauvegarde avance à un rythme fixe (6 Mo de base par seconde). Mesuré sur une base de test de 500 Mo : gzip passe de 92 % à 12 % d'un cœur au maximum, PostgreSQL de 46 % à 34 % en pointe (6 % en moyenne).
  - **Sauvegarde allégée** : les programmes du guide TV (EPG) et l'historique des courbes des serveurs ne sont plus copiés. Ils se régénèrent seuls et représentaient l'essentiel du volume. Fichier trois fois plus petit sur la base de test.
- En contrepartie, la sauvegarde dure plus longtemps (environ 3 minutes par Go de base, hors EPG).
- **Après une restauration** : le guide TV est vide jusqu'au prochain import EPG (automatique, ou bouton d'import dans Sources EPG), et les courbes d'historique des serveurs repartent de zéro. Lines, flux, VOD, bouquets, revendeurs, paramètres, activité et journaux sont restaurés comme avant.

## [3.4.0] — 2026-11-25

### Lecteur web : lien dédié pour les chaînes entrelacées
- Dans la liste « Lecteur web — chaînes compatibles / incompatibles », chaque chaîne a un bouton **« Ajouter un lien pour lecteur web »**. Vous y collez un lien non entrelacé de la chaîne (http(s), rtmp, rtsp, srt ou udp).
- Ce lien est utilisé **uniquement par le lecteur web** de l'espace client. Les applications (M3U, Xtream, MAG) gardent le flux principal de la chaîne, qui n'est ni modifié ni démarré par le lecteur web.
- Il est **lancé à la demande** quand un client ouvre la chaîne dans le lecteur web, et arrêté environ une minute après le dernier spectateur : aucun processus ne tourne en permanence.
- La chaîne n'est plus marquée « Appli uniquement » : elle apparaît « Compatible (lien lecteur web) ». Le réglage « Incompatible » reste prioritaire si vous l'avez choisi.
- Si le lien fourni est lui aussi entrelacé, ou dans un format qu'un navigateur ne lit pas, le panel le réencode (charge CPU) au lieu de refuser la lecture.

### Paramètres de l'espace client déplacés
- L'onglet « Espace client » des Paramètres devient une page à part : **Espace client → Paramètres** (portail client, lecteur web, compatibilité des chaînes). Il n'est plus dans Système → Paramètres généraux.

## [3.3.0] — 2026-11-25

### VOD Theft (menu Anti-abus)
- Nouvelle page, sur le modèle de Restream Detection : elle classe les lines qui ouvrent un nombre anormal de films et d'épisodes, avec une **note sur 100** et les raisons : 20 titres différents ou plus par 24 h (+50), 10 ou plus (+30), outil de téléchargement détecté comme curl, wget ou ffmpeg (+25), IP d'hébergeur / VPN (+25), une majorité de lectures de moins de 3 minutes (+15).
- Mêmes actions en un clic : couper les connexions, bannir les IP d'hébergeur, désactiver la line. Rien n'est bloqué automatiquement.

### Access Codes (menu Sécurité & accès)
- En plus du code d'accès principal (Paramètres → Général & accès), vous pouvez créer des **codes supplémentaires** : chacun donne une adresse d'entrée du panel (`https://panel/<code>/`) et précise qui peut s'y connecter — tous les comptes, les admins seulement, ou les revendeurs seulement.
- Usage typique : un code « Revendeurs seulement » à communiquer aux revendeurs, et le code principal gardé pour vous. Si un code fuit, on le désactive sans toucher aux autres.
- Un compte qui n'a pas le droit d'utiliser un code est refusé comme avec un mauvais mot de passe. Les codes supplémentaires ne fonctionnent que si le code principal est défini : un administrateur garde ainsi toujours une entrée.

### Transcode Profiles (menu Infrastructure)
- Entrée directe vers les profils de transcodage FFmpeg (ils étaient dans un onglet des Paramètres).

## [3.2.0] — 2026-11-25

### Groups & Permissions (menu Sécurité & accès)
- **Groupes d'utilisateurs** : un groupe porte un nom et une liste de droits (les mêmes que dans la fiche d'un utilisateur). Tous ses membres ont ces droits. Créer et modifier un groupe est réservé au super-administrateur.
- Le groupe se choisit dans la fiche de l'utilisateur. **Ordre de priorité** : une exception réglée sur le compte > les droits du groupe > les droits par défaut du rôle. Dans un groupe, ce qui n'est pas coché est refusé, même à un admin : c'est le moyen de créer un compte « support » ou « gestion VOD » limité.
- Modifier ou supprimer un groupe s'applique tout de suite à ses membres (supprimé : ils reviennent aux droits de leur rôle). Un super-administrateur n'est jamais restreint.
- Nouvelle entrée **Admins & Resellers** : la liste des comptes administrateurs seulement (la page Utilisateurs du menu Gestion garde tous les comptes).

### Événements MAG
- Depuis **MAG Devices**, bouton « Envoyer un événement au boîtier » : afficher un message à l'écran, redémarrer le boîtier, recharger le portail, mettre à jour la liste des chaînes. Le boîtier le reçoit à son prochain passage (environ toutes les 2 minutes, s'il est allumé).
- Suivi dans **Logs → MAG Events** : en attente, remis au boîtier, lu sur le boîtier (pour les messages).

### Logs : cinq nouveaux journaux
- **Credit Logs** : tous les mouvements de crédits (qui, combien, solde après, motif, par qui).
- **Reseller Logs** : les actions des revendeurs et sous-revendeurs.
- **Stream Rank** : classement des chaînes sur 24 h, 7 jours ou 30 jours (lines différentes, sessions, temps regardé, spectateurs en ce moment).
- **Engine Errors** : les erreurs du panel lui-même (serveurs, base, sauvegardes, e-mails, sécurité). « Stream Errors » ne garde plus que les erreurs liées aux flux et à la lecture.

## [3.1.0] — 2026-11-25

### Restream Detection (menu Anti-abus)
- Nouvelle page qui classe les lines dont l'activité récente ressemble à de la redistribution, avec une **note sur 100** et les raisons en clair : IP d'hébergeur / VPN (+40), beaucoup d'IP différentes pour le nombre de connexions autorisées (+25), plusieurs pays (+20), lecture quasi continue (+20), plus de 30 chaînes (+10), 4 lecteurs différents ou plus (+10).
- Période au choix (6 h, 24 h, 3 jours, 7 jours), seuil de note, détail des IP d'une line en cliquant sur leur nombre (les IP d'hébergeur en rouge).
- **Actions en un clic** : couper les connexions, bannir les IP d'hébergeur / VPN de la line, la déclarer restreamer autorisé, la désactiver.
- La page ne bloque rien toute seule : les blocages automatiques restent dans Sécurité & accès → Règles de sécurité. Les lines déjà déclarées « restreamer » sont masquées par défaut.

### Process Monitor (menu Infrastructure)
- Nouvelle page qui liste, pour le serveur choisi (main ou edge), les processus du panel : **FFmpeg de chaque flux** (live, replay, variante web) avec le nom de la chaîne, processus du panel, nginx, PostgreSQL, Redis, montage SFTP, sauvegarde en cours. Pour chacun : CPU (en % d'un cœur), mémoire, durée, commande. Actualisation toutes les 5 s.
- **Relancer un flux** depuis sa ligne ; **arrêter un processus FFmpeg** (super-administrateur, noté dans l'audit). Aucun autre type de processus ne peut être arrêté depuis cette page.
- Les mots de passe présents dans les adresses des sources sont masqués dans la colonne Commande.
- Pour voir les processus d'un edge, l'edge doit être en 3.1.0 lui aussi.

## [3.0.1] — 2026-11-25

### Erreur « n is not a function » en quittant le Profil
- En sortant de la page **Profil** (par exemple après avoir changé de thème) pour aller sur une autre page, celle-ci affichait « Cette page a rencontré une erreur — n is not a function ». Le défaut venait de la carte « Clé API » du Profil et datait d'avant la 3.0. Corrigé.

### Menu horizontal avec tous les thèmes
- **Profil → Position du menu** : Latéral (à gauche) ou Horizontal (en haut), indépendamment du thème. Le menu horizontal fonctionne donc avec les thèmes sombres et de couleur (Néon, Sombre indigo, Océan, Émeraude, Violet, Sunset, Crimson, Graphite) : la barre prend la couleur du thème choisi.
- Le thème « Horizon » reste disponible (clair, accent bleu) et garde le menu horizontal par défaut.

## [3.0.0] — 2026-11-24

Première étape de la version 3 : nouveau menu, nouveau thème, mise à jour plus rapide. Les fonctions nouvelles (profils de transcodage, anti-abus, HMAC…) arriveront dans les versions 3.x, chacune avec son entrée de menu. NetCast passe directement de 1.1.15 à 3.0.0 pour suivre la même numérotation.

### Menu réorganisé
- Les pages sont rangées dans **neuf groupes repliables** : Dashboard, Gestion, Contenu, Catalogue, Espace client, Infrastructure, Sécurité & accès, Logs, Système. Un seul groupe est ouvert à la fois (celui de la page affichée) ; les pastilles de notification remontent sur le groupe replié.
- **Sous-menus** : Catalogue → Import (Boîte VOD, Import massif) ; Sécurité & accès → Bloqué (IP, ASN / ISP, User Agents).
- **Nouvelles entrées directes** vers des écrans qui existaient déjà dans des onglets : MAG Devices et Enigma2 Devices (séparés des Lines, avec leur numéro d'appareil), Ordre des chaînes, Sources EPG, Guide TV, Recordings (réglages et occupation des replays), et les journaux par type (Activity, Client, Login, Stream Errors, Watch Folder, System).
- Aucune adresse de page n'a changé : les favoris continuent de fonctionner.

### Thème « Horizon »
- Nouveau thème (Profil → Thème) : **menu horizontal en haut** avec listes déroulantes, barre bleu nuit, contenu clair. Sur téléphone et petit écran, le menu latéral repliable reste utilisé.
- Les thèmes existants ne changent pas.

### Mise à jour plus rapide
- **Les dépendances n'étaient pas réellement « inchangées »** : le fichier qui mémorise leur état était effacé à chaque copie du code, donc `npm install` tournait à chaque mise à jour (5 à 6 s). Corrigé : l'étape est sautée tant que les dépendances ne changent pas.
- **Retour en ligne plus court** : les processus qui servent le panel démarrent en parallèle de la reprise des flux au lieu d'attendre après (temps de démarrage mesuré : 3,6 s → 1,9 s sur le banc de test). Leurs commandes sur les flux attendent la fin de l'adoption des FFmpeg : aucun flux n'est lancé en double.

## [1.1.15] — 2026-11-23

### E-mails : copie et copie cachée
- **Paramètres → E-mail** : deux nouveaux champs, **Copie (Cc)** et **Copie cachée (Cci)**, avec une ou plusieurs adresses séparées par des virgules. Elles reçoivent une copie de **tous** les e-mails envoyés par le panel (bienvenue, rappel d'expiration, réinitialisation, alertes, test SMTP, y compris ceux envoyés par le SMTP d'un revendeur). La copie cachée est invisible pour le destinataire : elle sert à vérifier qu'un e-mail est bien parti.

## [1.1.14] — 2026-11-23

### Import XUI : appareils MAC
- **Le numéro affiché dans « Appareils MAC » est celui de l'appareil dans XUI** (colonne ID de « MAG Devices »), plus celui de la line. Il est repris à l'import (ainsi que celui des appareils Enigma2) ; un appareil créé dans le panel reçoit le numéro suivant. La recherche par numéro trouve les deux. Relancer l'import sur un panel déjà importé complète les numéros sans rien dupliquer.
- **La liste « Appareils MAC » affiche l'adresse MAC comme identifiant**, plus le nom d'utilisateur généré automatiquement (il reste visible dans la fiche).
- **Les lines MAG / Enigma2 dont l'appareil a été supprimé dans XUI ne sont plus importées.** Elles restaient dans la base XUI sans apparaître dans son panel (ex. un vieil abonnement expiré en 2020, type MAC, sans adresse MAC). Un nouvel import retire celles qu'un import précédent avait créées ; leur nombre figure dans le compte rendu (`lines_orphan_skipped`).

### Identifiants et serveurs visibles
- **Serveurs** : l'identifiant de chaque serveur est affiché à côté de son nom (`#61`).
- **Films, Séries, Épisodes** : colonne **ID** (celui d'origine après un import).
- **Films et épisodes** : colonne **Serveur** avec le nom du serveur qui stocke le fichier ; dans XUI le chemin s'écrit `s:61:/home/vod/film.mkv`, ici le serveur (61) et le chemin (`/home/vod/film.mkv`) sont deux champs séparés. La fiche du film rappelle le serveur sous le chemin.
- Les fichiers VOD locaux sont **lus sur place, sans copie** (équivalent de l'option « Create Symlink » de XUI) : rien à activer.

### Divers
- La traduction automatique du navigateur est désactivée sur le panel et l'espace client : elle modifiait la page en cours d'affichage et pouvait la faire planter. Tableau de bord plus tolérant aux données incomplètes.


## [1.1.13] — 2026-11-20

### Sauvegarde restaurée sur un autre serveur : les edges se reconnectent
- **Adresse du main réalignée automatiquement.** Une sauvegarde restaurée sur une autre machine contenait encore l'ancienne IP du main (réglage « IP directe du main vue par les edges » et hôte du main dans Serveurs) : l'installation et la réparation d'un edge le pointaient vers l'ancien serveur. Au démarrage du main et à la fin d'une restauration, une IP de main qui n'appartient pas à cette machine est remplacée par son IP publique (noté dans Journaux → serveur).
- **« Réparer l'accès » réécrit tous les accès de l'edge**, plus seulement l'adresse : identifiants PostgreSQL, mot de passe Redis, `JWT_SECRET` et `ENCRYPTION_KEY` du main. Après une réinstallation du main, ces valeurs changent et l'edge ne pouvait plus se connecter même avec la bonne adresse.

## [1.1.12] — 2026-11-20

### Assistant d'installation : restaurer ou importer sans test préalable
- Le bouton **Restaurer** n'exige plus d'avoir d'abord testé la sauvegarde : dès que le fichier est envoyé et reconnu, la restauration peut être lancée. Le test (qui rejoue toute la sauvegarde dans une base temporaire, donc aussi long qu'une restauration) reste proposé, en option.
- Même chose pour **Importer** (dump XUI / XC_VM ou connexion MySQL) : le test n'est plus obligatoire.

## [1.1.11] — 2026-11-16

### Sauvegardes : plus de pic de CPU sur le main
- La sauvegarde automatique de la base (`pg_dump` + `gzip -6`) occupait tous les cœurs du main pendant son exécution. Elle tourne maintenant en **priorité minimale** (nice 19) : elle n'utilise que le CPU laissé libre par les flux et le panel. La compression passe à `gzip -1` : environ 3 fois moins de CPU, pour un fichier environ 15 % plus gros.
- Les sauvegardes restent restaurables comme avant.

## [1.1.10] — 2026-11-16

### Replay : démarrage immédiat, quelle que soit la durée du programme
- Avant d'envoyer le premier octet, le serveur lisait le début de **chaque** fichier minute du programme, l'un après l'autre, par blocs de 256 Ko : 120 lectures pour un programme de 2 h. Sur un stockage distant (SFTP), cela prenait des minutes — et figeait pendant ce temps les autres spectateurs servis par le même processus.
- Ces lectures se font maintenant **en parallèle**, sur 16 Ko par fichier, sans bloquer le processus, et leur résultat est mémorisé (les requêtes suivantes du lecteur — saut, reprise — ne relisent rien). Le contenu envoyé est strictement identique.
- La liste des fichiers d'archive est lue sans bloquer le processus (lecture normale et mode suivi).
- Le journal (source « timeshift ») indique le temps de préparation : `… préparé en 36 ms`.

## [1.1.9] — 2026-11-16

### Correctif — import XUI / XC_VM : « JavaScript heap out of memory »
- L'import d'un gros panel s'arrêtait sur `FATAL ERROR: Reached heap limit … JavaScript heap out of memory` : toute la table des contenus (chaînes, films, épisodes) et la table de liaison contenus ↔ serveurs étaient chargées en mémoire avant l'import. Les contenus sont maintenant **lus et importés par lots**, sans jamais être tous en mémoire ; la table de liaison est réduite à ses trois colonnes utiles ; la lecture du fichier attend le traitement au lieu d'accumuler des lignes en attente.
- Mesuré sur 142 000 contenus : l'import complet passe avec 120 Mo de mémoire, là où la version précédente échouait avec 200 Mo.
- L'import en ligne de commande se relance aussi de lui-même avec une limite de mémoire adaptée à la machine (60 % de la RAM, entre 1 et 8 Go).

## [1.1.8] — 2026-11-16

### Lines et appareils MAC séparés
- Nouveau menu **Appareils MAC** : les abonnements par adresse MAC (MAG / Stalker) ont leur propre page, avec le bouton « Nouvel appareil MAC ». La page **Lines** ne liste plus que les abonnements M3U / Xtream et Enigma2. Mêmes recherche, filtres et actions sur les deux pages.

### Recherche et filtres
- **Recherche par mots** partout (lines, streams, films, séries, épisodes) : chaque mot doit se trouver dans au moins un champ, dans n'importe quel ordre (« sport hd » trouve « HD Sport 1 »). Un nombre trouve aussi l'élément par son identifiant.
- **Lines** : la recherche porte sur l'identifiant, le mot de passe, l'adresse MAC, les notes admin et revendeur, l'e-mail, le contact, la dernière IP, le propriétaire et le package. Nouveaux filtres **Package** et **Bouquet**, et colonne **Notes** dans la liste.
- **Streams** : recherche aussi dans les URL des sources et les notes ; filtre **Bouquet** (dont « dans aucun bouquet »).
- **Films et séries** : recherche aussi dans la source et l'identifiant TMDB ; filtre **Bouquet**. Le filtre par catégorie des **séries** renvoyait une erreur : corrigé.

### Streams
- **Scan des sources enregistré avec le flux** : après avoir modifié les sources, scanné, choisi un mappage de pistes et enregistré avec « Redémarrer après modification », le résultat du scan était perdu ; il fallait enregistrer, rouvrir, rescanner puis redémarrer. Le scan fait dans le formulaire est maintenant enregistré en même temps que le flux, avant le redémarrage.
- **Mobile** : la carte d'un stream affiche la source en cours (« Source 2/3 », en orange quand ce n'est pas la principale) ; le formulaire rappelle la source en cours au-dessus de la liste.

### Import XUI / XC_VM
- **Serveurs (load balancers) importés avec leurs identifiants d'origine.** Le main d'origine est rattaché au main du panel ; les autres sont créés comme edges non installés et désactivés (page Serveurs : renseigner l'accès SSH, installer, activer). Option `--no-servers` pour ne pas les importer.
- **Les contenus gardent leur serveur** : une VOD stockée sur un LB (source `s:<id>:/chemin`) est importée avec son chemin et rattachée à ce serveur ; les chaînes gardent les serveurs qui les diffusent et leur mode (permanent / on-demand) ; le serveur forcé d'une line est repris. Les identifiants des films et épisodes restent ceux d'origine.
- **Notes des lines et des appareils MAC** : une réimportation complète désormais les notes admin et revendeur, le type et l'adresse MAC des lines déjà présentes (avant, seuls mot de passe, bouquets, connexions et dates étaient mis à jour). Relancer l'import sur une base déjà importée corrige aussi les sources `s:<id>:…` restées telles quelles.

## [1.1.7] — 2026-11-15

### Import XUI / XC_VM : beaucoup plus rapide, et possible en ligne de commande
- **Import en ligne de commande avec avancement en direct** : `cd /opt/iptv-panel/backend && node src/cli/xui-import.js /chemin/xui.sql.gz`. Affiche l'analyse du dump, puis l'avancement (nombre traité, pourcentage, vitesse, temps restant). **À la première erreur l'import s'arrête**, affiche l'erreur (ligne concernée, message PostgreSQL) et l'écrit dans `<dump>.import-erreur.txt` ; code de sortie 1. Relancer la commande reprend sans créer de doublons. Options : `--continue-on-error`, `--new-ids`, `--catchup`, `--direct-source-vod`, `--no-streams|vod|lines|users|bouquets|packages|epg`, `--force` (si un import lancé depuis le panel est resté marqué « en cours » : `systemctl restart iptv-panel` d'abord).
- **Import beaucoup plus rapide** (panel et ligne de commande) : la recherche de doublons se faisait par une requête sur une table sans index pour chaque film, épisode et chaîne — le temps explosait avec la taille du catalogue. Elle se fait maintenant en mémoire. Mesuré sur 2 000 chaînes, 60 000 films, 80 000 épisodes et 5 000 lines : import complet en 1 min 11 s.
- Fiches dont la durée ou l'identifiant TMDB n'est pas un entier (texte, décimal) : la valeur est ignorée au lieu de faire échouer la ligne.

## [1.1.6] — 2026-11-15

### Correctif — import d'un dump XUI / XC_VM volumineux (erreur 502 au test)
- Tester ou importer un `mysqldump` complet d'un panel (`mysqldump -u root -p xui | gzip > xui.sql.gz`) faisait tomber le panel (502) ou échouait : le fichier était décompressé et chargé **en entier** en mémoire, tables de journaux et d'activité comprises (plusieurs Go). Le dump est maintenant lu **en flux**, instruction par instruction ; les tables inutiles sont sautées sans être analysées. Mesuré sur un dump de 1,6 Go décompressé : analyse en 11 s avec 150 Mo de mémoire, panel réactif pendant la lecture.
- Concerne le test et l'import d'un dump (assistant d'installation, Import XUI), l'import des e-mails des lines et l'import des demandes. Les dumps où chaque `INSERT` s'étale sur plusieurs lignes (export phpMyAdmin) restent pris en charge.
- Textes d'aide : deux exemples (Domaines, Boîte VOD) utilisent désormais un domaine d'exemple neutre.

## [1.1.5] — 2026-11-12

### Correctif — Replay sur SFTP : le service de montage ne démarrait pas
- La connexion à un SFTP échouait avec « Failed to start iptv-archive-sftp.service … control process exited with error code » : l'étape de temporisation exécutée avant le montage (`archive-backoff`) sortait en erreur quand son fichier compteur n'existait pas encore, c'est-à-dire à chaque première connexion. Corrigé ; cette étape ne peut plus bloquer le démarrage du montage. Même protection sur la création d'un dossier local (`archive-dir`).
- Après la mise à jour, cliquer de nouveau sur « Connecter » (avec le mot de passe si la clé n'avait pas encore été déposée).

## [1.1.4] — 2026-11-11

### Nouvel onglet Paramètres → Replay
- **Stockage réglé serveur par serveur** : une carte par serveur (main et edges) avec, au choix, **Dossier local** (chemin libre, créé s'il n'existe pas) ou **SFTP distant** (hôte, port, utilisateur, dossier distant, créé s'il n'existe pas). État en direct : dossier prêt / SFTP connecté, espace libre, place prise par les replays, dernière erreur.
- **Chaînes dont le replay est actif** : durée conservée, compression, serveur(s) qui enregistrent (local ou SFTP), date du plus ancien enregistrement disponible et **taille sur disque** par chaîne ; **taille totale** des replays, local et distant confondus (mesurée par chaque serveur toutes les 5 minutes).
- Les réglages d'enregistrement (taille des segments, compression par défaut, charge CPU, espace libre minimal) sont regroupés dans cet onglet ; l'onglet « VOD, TMDB & catch-up » devient « VOD & TMDB ».

### SFTP distant : connexion par clé SSH, sans risque de bannissement
- À la connexion, le serveur **génère sa propre clé SSH** (ed25519). Le mot de passe saisi ne sert **qu'une seule fois**, à déposer la clé publique sur le SFTP (`.ssh/authorized_keys`, par SFTP : fonctionne aussi avec les comptes sans shell) ; **il n'est jamais enregistré**. La clé publique est affichée dans la carte pour l'ajouter à la main si le dépôt automatique est impossible.
- L'**empreinte du serveur distant est épinglée** à la connexion (vérification stricte ensuite).
- Montage par sshfs dans un service système : **une seule connexion permanente, par clé uniquement**. Après un échec d'authentification, **aucune nouvelle tentative automatique** (bouton « Reconnecter »). Si la liaison tombe, les reconnexions sont espacées (immédiate, 30 s, 2 min, 5 min, 10 min, puis 15 min), soit au plus 4 essais par tranche de 10 minutes — sous les seuils habituels de fail2ban.
- Tant que le SFTP n'est pas monté sur un serveur, l'enregistrement y est suspendu (rien n'est écrit sur le disque local à la place).

### Reprise des réglages précédents
- Les réglages de stockage de la version précédente (stockage global, dossier, dossier par serveur, SFTP par mot de passe) restent appliqués tant qu'un serveur n'a pas été réglé dans le nouvel onglet ; un SFTP déjà configuré par mot de passe bascule sur la clé SSH à la mise à jour (le mot de passe sert une dernière fois à déposer la clé).

## [1.1.3] — 2026-11-10

### Catch-up : lecture « en suivi » d'un programme en cours
- Quand le programme demandé **n'est pas terminé** (sa fin est dans le futur), le replay envoie ce qui est déjà enregistré puis **continue avec chaque nouvelle minute enregistrée**, jusqu'à l'heure de fin du programme — plus d'arrêt au bout des minutes disponibles au lancement. Le lecteur le lit comme un direct décalé (pas de durée totale ni de déplacement pendant cette lecture) ; un programme terminé garde le mode fichier avec durée et déplacement. La lecture s'arrête d'elle-même à la fin du programme, ou si l'enregistrement s'interrompt.

### Catch-up : archives sur un SFTP distant
- **Paramètres → VOD → Stockage des archives catch-up** : « Local » ou « **SFTP distant** » (hôte, port, utilisateur, mot de passe, **dossier distant**). Chaque serveur (main et edges) monte de lui-même le dossier distant (sshfs, service `iptv-archive-sftp` : reconnexion automatique, remontage au démarrage) et y enregistre / relit les archives ; le dossier étant partagé, n'importe quel serveur peut servir un replay.
- **État du stockage** par serveur sous les paramètres : mode, montage actif, espace libre, dernière erreur. Sécurité : tant que le montage n'est pas actif sur un serveur, l'enregistrement y est **suspendu** (rien n'est écrit sur le disque local à la place) et la purge ne touche à rien.
- Les archives déjà enregistrées en local ne sont pas copiées vers le SFTP (et inversement).

### Catch-up : dossier des archives
- **Dossier local par serveur** (optionnel) : `ID=chemin` séparés par des virgules (ex. `3=/data/archive, 5=/mnt/disque2/archive`), en plus du dossier local commun à tous les serveurs.

### Catch-up : compression moins gourmande en CPU
- Nouveau réglage **Charge CPU de la compression** : Normale / Réduite (25 images/s max, ≈ −33 % de CPU sur une source 50 i/s, même taille) / Minimale (25 i/s max + x264 ultrafast, ≈ −57 % de CPU, fichiers ≈ +50 %). Appliqué à chaud.
- Le réencodage des archives tourne désormais en **priorité basse** (nice 10) : il ne prend plus le CPU des flux en direct.

### Corrections
- Arrêt d'un archiveur « suspendu » (disque plein) : le signal d'arrêt pouvait viser tout le groupe de processus du panel (pid 0). Corrigé.
- Espace libre inconnu (certains SFTP) : n'est plus pris pour « 0 octet libre » (qui aurait déclenché la purge des archives).

## [1.1.2] — 2026-11-10

### Timeshift / catch-up : système de lecture refait, deux causes réelles corrigées
- **Cause n° 1 — redirection vers une adresse injoignable.** Quand l'archive est sur un autre serveur, le timeshift redirigeait (302) vers l'URL « par défaut » de ce serveur (`https://domaine`) même lorsque le main l'avait constatée injoignable et envoyait le direct sur l'adresse vérifiée (`http://IP`). VLC / libVLC (IPTV Smarters Windows…) échouait sur la redirection puis retentait en MMSH (agent « NSPlayer » dans les journaux), qui ne peut pas lire du MPEG-TS : le replay ne démarrait jamais. Le timeshift utilise maintenant **la même adresse vérifiée que le direct**.
- **Cause n° 2 — la purge des archives supprimait les fichiers de service.** Toutes les 10 minutes, elle effaçait tout ce qui n'était pas un fichier minute : le marqueur de format (la lecture directe ne s'activait donc jamais, tout repassait par un remux FFmpeg), `archiver.pid` (archiveurs orphelins jamais retrouvés au redémarrage) et le cache de remux en cours d'écriture. La purge ne touche plus que les fichiers `<epoch>.ts`.
- **Un seul mode de lecture, celui de XC_VM / XUI One** : enchaînement direct des fichiers minute, **sans FFmpeg, sans fichier de cache, sans marqueur**. Réponse immédiate avec `Content-Length` et `Range` (saut dans le programme, durée connue du lecteur). Fonctionne sur **toutes** les archives existantes, anciennes comprises : quand les horodatages ne s'enchaînent pas d'un fichier au suivant (anciens segments repartant de 0, archiveur relancé), PTS/DTS/PCR sont recalés à la volée, sans changer la taille des données.
- Le remux FFmpeg, le dossier `.timeshift-cache` (supprimé automatiquement) et `format.json` disparaissent.
- Au démarrage, les archiveurs orphelins sont aussi retrouvés par leur ligne de commande (plus seulement par fichier pid).

## [1.1.1] — 2026-11-10

### Timeshift / catch-up : diagnostic complet et transition vers la lecture directe
- **Toute requête est journalisée dès son arrivée** (Journaux → source « timeshift ») : méthode, en-tête `Range`, protocole et hôte, puis chaque étape ; une erreur interne est tracée avec sa pile ; le main journalise ses redirections 302 vers le serveur d'archive. Plus aucune tentative d'un lecteur ne reste invisible.
- **Fenêtre à cheval sur l'ancien format d'archive** (segments antérieurs à la mise à jour 2.9.43/1.0.x, repartant de 0) **et le nouveau** : seuls les fichiers du nouveau format sont servis, en lecture directe (enchaînement d'octets, comme XC_VM / XUI One), au lieu de remuxer l'ensemble par FFmpeg. Les anciens segments disparaissent avec la rétention.
- **`Range: bytes=0-` pendant la préparation d'un replay de l'ancien format** (VLC / libVLC, ExoPlayer) : diffusion progressive immédiate (200) au lieu d'attendre le fichier complet — le lecteur abandonnait au bout de ~10 s sans réponse, puis retentait en boucle. Un lecteur qui coupe pendant l'attente est maintenant journalisé.

## [1.1.0] — 2026-11-10

### Tableau de bord redessiné
- **Tuiles** avec icône dans un carré coloré (dégradé par thème de donnée), **tendance** (+/- % sur les 4 dernières heures vs les 4 précédentes) et **mini-courbe** 24 h pour les connexions et la bande passante.
- Nouvelles tuiles **trafic** : sortant aujourd'hui, sortant sur 30 jours (+ entrant), total envoyé depuis le début de l'historique, nombre de pays représentés.
- **Activité 24 h** : courbes en dégradé (clients, débit sortant, débit entrant, tous serveurs, pas de 5 min) à la place du graphe 6 h.
- **Carte du monde des spectateurs** : continents + bulles par pays proportionnelles aux connexions actives (GeoIP), survol = pays, nombre, part ; répartition par continent et top pays avec barres.
- **Trafic sortant par jour** sur 7 jours (barres en dégradé, calculé à partir des débits minute de tous les serveurs ; l'historique est conservé 30 jours, réglage `server_stats_retention_days`).
- API `/dashboard` : `history24`, `countries`, `traffic` (days, today_out, month_out, month_in, all_out, since).


## [1.0.9] — 2026-11-10

- Nouveau thème **« Néon (bleu nuit) »** (menu Profil → Thème, ou thème par défaut du panel dans Paramètres) : fond bleu nuit profond avec halos bleu / violet, cartes à bordure lumineuse, boutons en dégradé bleu → violet, entrée de menu active en surbrillance dégradée, champs avec halo au focus — dans l'esprit des dashboards XC_VM.


## [1.0.8] — 2026-11-10

### Timeshift : même fonctionnement que XC_VM / XUI One
- **Enregistrement** : les fichiers minute de l'archive gardent désormais des timestamps continus d'un fichier à l'autre (plus de remise à zéro par segment), exactement comme XC_VM / XUI.
- **Lecture** : le replay est un simple enchaînement d'octets des fichiers minute, **sans FFmpeg**, servi avec `Content-Length` et `Range` projeté sur les fichiers (on saute les fichiers avant le début, on commence à l'offset dans le premier utile). Démarrage instantané, avance / retour rapide, reconnexions ; `HEAD` répond avec les en-têtes exacts.
- Validé en test automatisé : sortie identique octet pour octet à la concaténation des fichiers, timestamps continus, décodage FFmpeg sans erreur, Range (début, milieu, fin) et HEAD corrects.
- Les programmes enregistrés **avant** cette mise à jour (fichiers à timestamps remis à zéro) sont encore lus par l'ancien remux ; ceux enregistrés après passent par le nouveau chemin. Les archiveurs redémarrent automatiquement à la mise à jour (`format.json` marque la bascule dans chaque dossier d'archive).


## [1.0.7] — 2026-11-10

### Timeshift : démarrage immédiat, préparation en arrière-plan
- La préparation du fichier (20–30 s pour 50 min) dépassait le délai d'attente des lecteurs, qui abandonnaient puis réessayaient en boucle. Le replay est maintenant **diffusé progressivement pendant sa préparation** (premiers octets en ~1 s, comme le fait XC_VM qui enchaîne ses fichiers minute à la volée) ; une fois le fichier complet, les reprises, sauts (`Range`) et autres spectateurs sont servis avec une longueur exacte.
- Préparation coordonnée entre les processus du panel (verrou) : un seul FFmpeg par programme, les autres requêtes suivent le fichier en cours d'écriture.
- Rappel : une line à 1 connexion ne peut pas lire un replay depuis un second appareil pendant qu'un premier lit (refus 429 visible dans Journaux → timeshift).


## [1.0.6] — 2026-11-10

- Timeshift : les requêtes `HEAD` renvoient maintenant les vrais en-têtes du fichier (`Content-Length`, `Accept-Ranges`) au lieu d'une réponse vide — certains lecteurs (Windows / NSPlayer) sondent l'URL ainsi avant de lire et abandonnaient. Fermeture de connexion détectée aussi en keep-alive.
- Timeshift : diagnostic complet dans Journaux → « timeshift » : analyse ffprobe du fichier préparé (pistes, premier paquet vidéo, durée) et, pour chaque requête du lecteur, la méthode, la plage `Range` demandée, la durée et le volume réellement envoyé avant que le lecteur ne raccroche.


## [1.0.5] — 2026-11-10

### Edges : plus d'exclusion du load balancing au moindre redémarrage
- Un edge joignable jusque-là n'est plus déclaré « INJOIGNABLE » dès la première sonde ratée : le main réessaie 3 fois sur ~45 s (le temps d'une mise à jour ou d'un « Réparer »), et chaque serveur annonce au main quand son API écoute à nouveau (Redis `servers:booted`) pour être revérifié dans les 5 s au lieu d'attendre le tour suivant.
- « Réparer l'accès » attendait 6 s puis déclarait un échec alors que l'edge démarrait encore (jusqu'à 30–40 s avec les workers) : il attend maintenant jusqu'à 90 s que `/health` réponde et, en cas de vrai échec, affiche les **lignes d'erreur** du journal au lieu des dernières lignes d'information.
- Au démarrage, les dossiers HLS des flux qui ne tournent plus sont supprimés (sur un edge, 8 Go de segments morts occupaient le tmpfs ; les flux on-demand recréent leur dossier au premier spectateur).


## [1.0.4] — 2026-11-10

### Timeshift : lecture fiable dans IPTV Smarters et consorts
- Le replay `.ts` est maintenant **préparé dans un fichier** (remux FFmpeg des segments d'archive, quelques secondes) puis servi comme une VOD avec `Content-Length` et **Range** (reprise, avance / retour rapide), comme le fait Xtream Codes. Le flux poussé à pleine vitesse sans longueur faisait décrocher le lecteur au bout d'une seconde (« Buffering 0 % », reconnexions en boucle — visible dans Journaux → timeshift : « fin (1 s, 1 Mo) »).
- Le fichier préparé est réutilisé par les reconnexions et les autres spectateurs du même programme, puis supprimé après 2 h. Si deux lecteurs demandent le même programme en même temps, le second attend la préparation au lieu de la relancer.
- En cas d'échec de la préparation, l'erreur FFmpeg exacte est journalisée (source « timeshift »).


## [1.0.3] — 2026-11-10

- **Correctif urgent** : la 1.0.2 ne démarrait pas (`FST_ERR_DUPLICATED_ROUTE` : Fastify crée déjà la route HEAD de chaque GET, la déclaration explicite ajoutée pour le timeshift faisait doublon). Ligne retirée ; l'enregistrement de toutes les routes est désormais vérifié avant livraison.


## [1.0.2] — 2026-11-10

### Timeshift / replay : contrôle complet
- **Variante HLS** : les applications qui demandent le replay en `.m3u8` (ou `output=m3u8`) recevaient un flux TS brut et n'affichaient rien. Elles reçoivent maintenant une playlist VOD pointant sur les segments d'archive (route `/timeshift/…/seg/<id>_<epoch>.ts`, Range supporté), avec discontinuités entre segments et saut précis au début du programme.
- Requêtes `HEAD` acceptées (certains lecteurs testent l'URL avant de lire) ; `/timeshift/…/<id>.m3u8` et `.ts` traités, `/streaming/timeshift.php` inchangé.
- EPG (`get_simple_data_table`) : la liste couvre toute la durée d'archive (et plus seulement 24 h) et `has_archive` n'est renvoyé que pour les programmes réellement encore disponibles (dans la fenêtre d'enregistrement), ce qui évite les lancements sur une période déjà purgée.
- Rappel diagnostic : chaque demande de replay est tracée dans Journaux → source « timeshift » (refus et cause, segments choisis, fin de lecture FFmpeg).


## [1.0.1] — 2026-11-10

- `install.sh --uninstall` : désinstallation propre du panel (service systemd, site nginx + HTTPS forcé + ACME, helper et sudoers, crons, tuning sysctl/limits, tmpfs HLS, code) en conservant les données, la base et les certificats ; `--uninstall --purge` supprime aussi `/var/lib/iptv-panel`, la base `iptv`, le rôle PostgreSQL, vide Redis et retire l'utilisateur `iptv`, après une sauvegarde de la base dans `/root` et une confirmation explicite. Les paquets système restent installés.


## [1.0.0] — 2026-11-10

Première version publique de NetCast, panel IPTV complet.

### Diffusion
- Streaming live FFmpeg → HLS / MPEG-TS, un processus par flux et par serveur, démarrage à la demande ou permanent, failover entre sources, redémarrage automatique, profils de transcodage, FPS forcé, mode faible latence par line.
- Sources : URL de flux (m3u8, ts, rtmp, rtsp, udp, fichier) ou **lien de page YouTube / Twitch / Dailymotion / Kick…** résolu automatiquement en direct (yt-dlp, installé et mis à jour par l'installateur).
- Scan des sources : codecs, résolution, FPS réels, débit **mesuré** quand la source ne le déclare pas.
- Architecture main / edge : base PostgreSQL et Redis partagés, installation et mise à jour des edges depuis le panel (SSH, puis automatique), load balancing (clients, bande passante, ordre, round-robin, géographique), modes par serveur (actif / on-demand / non diffusé), relais entre serveurs, promotion d'un edge en main depuis le panel.
- VOD films & séries (TMDB), boîte VOD (pages web et dossiers surveillés), EPG XMLTV avec mapping automatique, bouquets, radios, pubs insérées côté serveur.

### API et lecteurs
- API 100 % compatible Xtream Codes : `player_api.php`, `get.php`, `xmltv.php`, `/live`, `/movie`, `/series`, timeshift, lecture par jeton ; portail MAG / Stalker, Enigma2, API d'administration legacy.
- Lines M3U / MAC avec connexions simultanées, IP / User-Agent / pays / ISP autorisés, blocage VPN et datacenters, restreamers.

### Espace client
- Espace web pour les abonnés (sur `/client/` ou ses propres domaines) : suivi de l'abonnement, demandes de films / séries et signalements (regroupés par titre TMDB côté panel, clôture automatique), préférences e-mail, mode faible latence, lecteur web, mot de passe oublié. Mise en page personnalisable par blocs, thème, logo.

### Services, domaines et SSL
- Page **Services** : pour chaque service (espace client, API & flux, panel admin), où il est hébergé et quels domaines le desservent ; un serveur qui n'héberge pas le service relaie vers le bon.
- Page **Domaines** : DNS, certificat Let's Encrypt automatique (HTTP-01 ou DNS-01 Cloudflare), HTTPS forcé, redirection 301, domaines white-label des revendeurs avec approbation. Le panel reste toujours accessible par l'IP du main.

### Administration
- Revendeurs et sous-revendeurs avec crédits, permissions granulaires par utilisateur, 2FA, journal d'audit, banlist et anti brute-force, whitelist admin, code d'accès du panel.
- E-mails (SMTP par panel ou par revendeur) : bienvenue, expiration, demandes, réinitialisation, Bilan annuel ; notifications push.
- Sauvegardes automatiques (locales + SFTP) avec test de restauration, import depuis XUI / XC_VM / Xtream, assistant de mise en route, 7 langues (fr, en, es, it, de, nl, ar).
