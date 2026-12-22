#!/usr/bin/env bash
# ============================================================================
#  NetCast — installateur tout-en-un pour Ubuntu 22.04 / 24.04 / 26.04 et Debian 12 / 13 (idempotent)
#
#  Usage :
#     sudo bash install.sh                 # serveur MAIN (panel + API + streaming)
#     sudo bash install.sh --edge          # serveur EDGE (streaming seul, lit .env.edge)
#     sudo bash install.sh --update        # met à jour le code sans toucher à la config
#     sudo bash install.sh --reset-admin   # réinitialise le mot de passe superadmin
#     sudo bash install.sh --add-superadmin <utilisateur>   # crée un second compte Super Admin
#     sudo bash install.sh --restore sauvegarde.sql.gz [ancien.env]   # réimporte une sauvegarde (après réinstallation)
#     sudo bash install.sh --uninstall [--purge]   # désinstalle le panel (code, service, nginx, helper) ; --purge efface aussi données + base
#     sudo bash install.sh --migrate-main <ip-ancien-main> [port-ssh]   # CE serveur (neuf ou edge existant) devient le main :
#                                                                     # base + données copiées par SSH, edges et domaines réalignés
#     Langue du panel à l'installation : sudo bash install.sh --lang fr   (ou PANEL_LANG=fr ; fr en es it de ar nl ; défaut en)
#
#  Ce que fait le script (main) :
#     1. apt : Node.js 22, PostgreSQL 16, Redis, Nginx, FFmpeg, outils
#     2. utilisateur système "iptv", dossiers /opt/iptv-panel et /var/lib/iptv-panel
#     3. base de données + rôle PostgreSQL, secrets aléatoires -> backend/.env
#     4. npm install backend, build du frontend (Vite), migrations SQL, compte admin
#     5. Nginx (reverse proxy + X-Accel HLS/VOD), systemd, pare-feu (ufw si présent)
#     6. tuning sysctl / limites de fichiers pour le streaming
# ============================================================================
set -euo pipefail

MODE="main"
case "${1:-}" in
  --edge) MODE="edge" ;;
  --update) MODE="update" ;;
  --reset-admin) MODE="reset-admin" ;;
  --add-superadmin) MODE="add-superadmin"; NEW_SA="${2:-}" ;;
  --restore) MODE="restore"; RESTORE_FILE="${2:-}"; RESTORE_ENV="${3:-}" ;;
  --migrate-main) MODE="migrate-main"; OLD_MAIN="${2:-}"; OLD_SSH_PORT="${3:-22}" ;;
  --apply-domains) MODE="apply-domains" ;;
  --uninstall) MODE="uninstall"; [[ "${2:-}" == "--purge" ]] && PURGE=1 ;;
  -h|--help) sed -n '2,23p' "$0"; exit 0 ;;
esac
# --lang xx (n'importe où dans les arguments) ou PANEL_LANG=xx : langue du panel choisie sans question (installation neuve)
PANEL_LANG="${PANEL_LANG:-}"
_prev=""
for _a in "$@"; do
  case "$_a" in --lang=*) PANEL_LANG="${_a#--lang=}" ;; esac
  [[ "$_prev" == "--lang" ]] && PANEL_LANG="$_a"
  _prev="$_a"
done

APP_DIR="/opt/iptv-panel"
DATA_DIR="/var/lib/iptv-panel"
APP_USER="iptv"
NODE_MAJOR="22"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

T_START=$SECONDS
_t() { printf '\e[2m[%3ds]\e[0m' $(( SECONDS - T_START )); }
c_info()  { echo -e "$(_t) \e[1;34m[*]\e[0m $*"; }
c_ok()    { echo -e "$(_t) \e[1;32m[✓]\e[0m $*"; }
c_warn()  { echo -e "$(_t) \e[1;33m[!]\e[0m $*"; }
c_err()   { echo -e "$(_t) \e[1;31m[✗]\e[0m $*" >&2; }

[[ $EUID -eq 0 ]] || { c_err "Lancez ce script en root : sudo bash install.sh"; exit 1; }
# Distribution : Ubuntu 22.04 / 24.04 / 26.04 (LTS) et Debian 12 / 13 sont supportés ; les autres versions apt fonctionnent en général
OS_ID=$(. /etc/os-release; echo "${ID:-?}"); OS_VER=$(. /etc/os-release; echo "${VERSION_ID:-?}"); OS_NAME=$(. /etc/os-release; echo "${PRETTY_NAME:-?}")
case "$OS_ID" in
  ubuntu) case "$OS_VER" in 22.04|24.04|26.04) ;; *) c_warn "$OS_NAME : version non-LTS (support 9 mois) — préférez Ubuntu 24.04 / 26.04 LTS ou Debian 12 / 13" ;; esac ;;
  debian) case "$OS_VER" in 12|13) ;; *) c_warn "$OS_NAME : version non testée (Debian 12 / 13 recommandés)" ;; esac ;;
  *) if grep -qiE 'ID_LIKE=.*(debian|ubuntu)' /etc/os-release; then c_warn "$OS_NAME : dérivé Debian, poursuite"; else c_err "Système non supporté ($OS_NAME) : Ubuntu 22.04/24.04/26.04 ou Debian 12/13 requis"; exit 1; fi ;;
esac
c_info "Système : $OS_NAME"
[[ $(uname -m) =~ ^(x86_64|aarch64)$ ]] || c_warn "Architecture $(uname -m) : Node.js/FFmpeg peuvent manquer"


export DEBIAN_FRONTEND=noninteractive

# ---------------------------------------------------------------------------
# 1. Dépendances système
# ---------------------------------------------------------------------------
# Version en fin de vie (ex. Ubuntu 24.10 « oracular », Debian 11) : les dépôts sont déplacés (old-releases / archive.debian.org) -> apt échoue.
fix_apt_sources() {
  if ! apt-get update -qq >/dev/null 2>&1 && apt-get update 2>&1 | grep -qE "no longer has a Release file|404  Not Found"; then
    c_info "Dépôts de cette version plus disponibles (fin de vie) : bascule sur les archives"
    for f in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list.d/*.list; do
      [[ -f "$f" ]] || continue
      sed -i -E 's#https?://(archive|security)\.ubuntu\.com/ubuntu#http://old-releases.ubuntu.com/ubuntu#g; s#https?://[a-z]{2}\.archive\.ubuntu\.com/ubuntu#http://old-releases.ubuntu.com/ubuntu#g' "$f"
      sed -i -E 's#https?://(deb|ftp\.[a-z]{2}|security)\.debian\.org/debian(-security)?#http://archive.debian.org/debian\2#g' "$f"
    done
    apt-get update -qq || c_err "apt-get update échoue toujours — vérifiez /etc/apt/sources.list*"
  fi
}

# yt-dlp (sources YouTube / Twitch / Dailymotion… : lien de page → flux direct). Binaire officiel, mis à jour chaque semaine par cron
install_ytdlp() {
  local bin=/usr/local/bin/yt-dlp
  if curl -fsSL --max-time 60 https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o "$bin.new" 2>/dev/null && [[ -s "$bin.new" ]]; then
    chmod 755 "$bin.new" && mv -f "$bin.new" "$bin" && c_ok "yt-dlp $("$bin" --version 2>/dev/null || echo installé)"
  else
    rm -f "$bin.new"
    if [[ -x "$bin" ]]; then c_warn "yt-dlp : téléchargement impossible, version existante conservée ($("$bin" --version 2>/dev/null))"
    else apt-get install -y -qq yt-dlp >/dev/null 2>&1 && c_ok "yt-dlp (paquet système)" || c_warn "yt-dlp indisponible : les sources YouTube / Twitch / Dailymotion ne fonctionneront pas (réessayez : iptv-panel-helper ytdlp-update)"; fi
  fi
  printf '#!/bin/sh\n/usr/local/sbin/iptv-panel-helper ytdlp-update >/dev/null 2>&1 || /usr/local/bin/iptv-panel-helper ytdlp-update >/dev/null 2>&1 || true\n' >/etc/cron.weekly/iptv-panel-ytdlp; chmod +x /etc/cron.weekly/iptv-panel-ytdlp
}

install_packages() {
  c_info "Installation des paquets système…"
  fix_apt_sources
  apt-get update -qq || true
  apt-get install -y -qq curl ca-certificates gnupg lsb-release sudo build-essential python3 git unzip zip dnsutils \
    ffmpeg nginx redis-server jq tar rsync iputils-ping >/dev/null
  # ufw : présent par défaut sur Ubuntu, optionnel sur Debian (on ne l'impose pas si un autre pare-feu est en place)
  if ! command -v ufw >/dev/null 2>&1 && ! command -v nft >/dev/null 2>&1 && ! command -v firewall-cmd >/dev/null 2>&1; then apt-get install -y -qq ufw >/dev/null || true; fi
  if [[ "$MODE" == "main" ]]; then
    apt-get install -y -qq postgresql postgresql-contrib postgresql-client >/dev/null
  fi
  install_ytdlp
  # Node.js (NodeSource) si absent ou trop ancien
  if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]]; then
    c_info "Installation de Node.js ${NODE_MAJOR}…"
    if curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - >/dev/null 2>&1 && apt-get install -y -qq nodejs >/dev/null; then :
    else
      # NodeSource indisponible pour cette distribution : binaires officiels nodejs.org dans /usr/local
      c_warn "NodeSource indisponible — installation de Node.js ${NODE_MAJOR} depuis nodejs.org"
      arch=$( [[ $(uname -m) == aarch64 ]] && echo arm64 || echo x64 )
      ver=$(curl -fsSL https://nodejs.org/dist/index.json | jq -r "[.[] | select(.version | startswith(\"v${NODE_MAJOR}.\"))][0].version")
      curl -fsSL "https://nodejs.org/dist/${ver}/node-${ver}-linux-${arch}.tar.xz" | tar -xJ -C /usr/local --strip-components=1
      hash -r
    fi
  fi
  command -v node >/dev/null 2>&1 || { c_err "Node.js introuvable après installation"; exit 1; }
  c_ok "Paquets : node $(node -v), npm $(npm -v), $(ffmpeg -version | head -1 | cut -d' ' -f1-3), nginx, redis$( [[ $MODE == main ]] && echo ', postgresql' )"
}

# ---------------------------------------------------------------------------
# 2. Utilisateur, dossiers, copie du code
# ---------------------------------------------------------------------------
setup_dirs() {
  id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
  mkdir -p "$APP_DIR" "$DATA_DIR/hls" "$DATA_DIR/geoip" "$DATA_DIR/uploads"
  if [[ "$SRC_DIR" != "$APP_DIR" ]]; then
    c_info "Copie du code vers $APP_DIR…"
    local t0=$SECONDS
    # jamais le dossier data (VOD, archives, HLS) : ni synchronisé, ni supprimé par --delete
    rsync -a --delete --exclude node_modules --exclude .deps_sig --exclude .env --exclude .env.edge --exclude frontend/node_modules --exclude frontend/dist --exclude data --exclude .pg_tuned "$SRC_DIR/" "$APP_DIR/" 2>/dev/null \
      || { cp -r "$SRC_DIR"/. "$APP_DIR"/; }
    c_ok "Code copié ($(( SECONDS - t0 )) s)"
  fi
  # Nginx doit lire les segments HLS
  usermod -aG "$APP_USER" www-data 2>/dev/null || true
  # chown récursif du CODE seulement : parcourir tout le dossier data (téraoctets de VOD / archives) prenait des minutes à chaque mise à jour
  for d in backend frontend deploy install.sh README.md; do [[ -e "$APP_DIR/$d" ]] && chown -R "$APP_USER:$APP_USER" "$APP_DIR/$d"; done
  chown "$APP_USER:$APP_USER" "$APP_DIR" "$DATA_DIR" "$DATA_DIR"/* 2>/dev/null || true
  [[ "${MODE:-}" == "main" || "${MODE:-}" == "edge" ]] && [[ ! -f "$APP_DIR/.owned" ]] && { chown -R "$APP_USER:$APP_USER" "$DATA_DIR"; touch "$APP_DIR/.owned"; }
  chmod 750 "$DATA_DIR" "$DATA_DIR/hls"
}

# ---------------------------------------------------------------------------
# 3. PostgreSQL + Redis + .env
# ---------------------------------------------------------------------------
rand() { head -c 4096 /dev/urandom | tr -dc 'A-Za-z0-9' | head -c "${1:-32}"; }

setup_database() {
  systemctl enable --now postgresql >/dev/null
  local pw
  if [[ -f "$APP_DIR/backend/.env" ]]; then
    pw=$(grep -E '^DATABASE_URL=' "$APP_DIR/backend/.env" | sed -E 's#.*://iptv:([^@]+)@.*#\1#')
  fi
  pw="${pw:-$(rand 24)}"
  su - postgres -c "psql -tAc \"SELECT 1 FROM pg_roles WHERE rolname='iptv'\"" | grep -q 1 \
    || su - postgres -c "psql -c \"CREATE USER iptv;\"" >/dev/null
  # mot de passe envoyé par l'entrée standard : il n'apparaît pas dans la liste des processus
  printf '%s\n' "ALTER USER iptv WITH PASSWORD '$pw';" | su - postgres -c "psql -q" >/dev/null
  su - postgres -c "psql -tAc \"SELECT 1 FROM pg_database WHERE datname='iptv'\"" | grep -q 1 \
    || su - postgres -c "psql -c \"CREATE DATABASE iptv OWNER iptv;\"" >/dev/null
  grant_createdb
  DB_PASSWORD="$pw"
  tune_postgres
  c_ok "PostgreSQL : base 'iptv' prête"
}

# CREATEDB : le test de restauration (Paramètres → Sauvegardes / assistant) rejoue la sauvegarde dans une base temporaire (idempotent)
grant_createdb() {
  su - postgres -c "psql -qc \"ALTER ROLE iptv CREATEDB;\"" >/dev/null 2>&1 && touch "$APP_DIR/.pg_createdb" 2>/dev/null || c_warn "ALTER ROLE iptv CREATEDB impossible (test de restauration en mode dégradé)"
}

# Langue du panel (installation neuve) : question interactive, sauf --lang / PANEL_LANG ou stdin non interactif (→ en)
ask_language() {
  local langs="fr en es it de ar nl"
  if [[ -n "$PANEL_LANG" ]]; then :
  elif [[ -t 0 ]]; then
    echo
    echo "  Langue du panel / Panel language :"
    echo "     fr  Français      en  English       es  Español      it  Italiano"
    echo "     de  Deutsch       ar  العربية       nl  Nederlands"
    read -rp "  Choix [en] : " PANEL_LANG
    PANEL_LANG="${PANEL_LANG:-en}"
  else
    PANEL_LANG="en"
  fi
  PANEL_LANG=$(echo "$PANEL_LANG" | tr 'A-Z' 'a-z' | cut -c1-2)
  case " $langs " in *" $PANEL_LANG "*) ;; *) c_warn "langue '$PANEL_LANG' inconnue → en"; PANEL_LANG="en" ;; esac
  c_ok "Langue du panel : $PANEL_LANG"
}

# Réglages PostgreSQL adaptés à la RAM (plusieurs centaines de milliers de lines : index + cache + connexions du pool)
tune_postgres() {
  local mem_mb; mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
  # 15 % de la RAM (max 2 Go) : la base du panel est petite, la RAM sert surtout aux flux ; effective_cache 50 %
  local shared=$(( mem_mb * 15 / 100 )); [[ $shared -gt 2048 ]] && shared=2048; [[ $shared -lt 128 ]] && shared=128
  local cache=$(( mem_mb / 2 )); [[ $cache -lt 256 ]] && cache=256
  su - postgres -c "psql -qc \"ALTER SYSTEM SET shared_buffers = '${shared}MB';\"" >/dev/null 2>&1 || true
  su - postgres -c "psql -qc \"ALTER SYSTEM SET effective_cache_size = '${cache}MB';\"" >/dev/null 2>&1 || true
  su - postgres -c "psql -qc \"ALTER SYSTEM SET max_connections = 300;\"" >/dev/null 2>&1 || true
  su - postgres -c "psql -qc \"ALTER SYSTEM SET work_mem = '16MB';\"" >/dev/null 2>&1 || true
  su - postgres -c "psql -qc \"ALTER SYSTEM SET maintenance_work_mem = '256MB';\"" >/dev/null 2>&1 || true
  su - postgres -c "psql -qc \"ALTER SYSTEM SET random_page_cost = 1.1;\"" >/dev/null 2>&1 || true
  su - postgres -c "psql -qc \"ALTER SYSTEM SET synchronous_commit = off;\"" >/dev/null 2>&1 || true
  su - postgres -c "psql -qc \"ALTER SYSTEM SET wal_compression = on;\"" >/dev/null 2>&1 || true
  su - postgres -c "psql -qc \"ALTER SYSTEM SET checkpoint_completion_target = 0.9;\"" >/dev/null 2>&1 || true
  # redémarrage de PostgreSQL uniquement à la première application (shared_buffers / max_connections) : jamais lors d'une
  # simple mise à jour, ça coupait toutes les connexions (panel + edges) et pouvait prendre plusieurs minutes (checkpoint)
  if [[ ! -f "$APP_DIR/.pg_tuned" ]]; then systemctl restart postgresql >/dev/null 2>&1 || true; echo "$(date -Is) shared=${shared}MB" >"$APP_DIR/.pg_tuned"; else su - postgres -c "psql -qc \"SELECT pg_reload_conf();\"" >/dev/null 2>&1 || true; fi
}

setup_redis() {
  # Redis : mémoire bornée, pas de persistance lourde (données volatiles : sessions, connexions)
  local conf=/etc/redis/redis.conf
  local before; before=$(md5sum "$conf" 2>/dev/null | cut -c1-32)
  if [[ -f $conf ]]; then
    local mem_mb; mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
    local rmem=$(( mem_mb / 16 )); [[ $rmem -lt 256 ]] && rmem=256; [[ $rmem -gt 1024 ]] && rmem=1024
    sed -i "s/^# maxmemory .*/maxmemory ${rmem}mb/; s/^maxmemory .*/maxmemory ${rmem}mb/" "$conf"
    grep -q '^maxmemory ' "$conf" || echo "maxmemory ${rmem}mb" >>"$conf"
    # volatile-lru : seules les clés à TTL (caches, connexions) sont évincées, jamais les données sans TTL
    sed -i 's/^# maxmemory-policy .*/maxmemory-policy volatile-lru/; s/^maxmemory-policy .*/maxmemory-policy volatile-lru/' "$conf"
    grep -q '^maxmemory-policy ' "$conf" || echo 'maxmemory-policy volatile-lru' >>"$conf"
    sed -i 's/^tcp-backlog .*/tcp-backlog 65535/' "$conf"
    sed -i 's/^# io-threads .*/io-threads 4/' "$conf"
  fi
  # Main : mot de passe Redis (requis pour ouvrir Redis aux edges en toute sécurité) — généré une fois, propagé dans .env
  if [[ "$MODE" != "edge" && -f $conf ]]; then
    local env="$APP_DIR/backend/.env"; local pass=""
    [[ -f "$env" ]] && pass=$(grep -E '^REDIS_URL=' "$env" | sed -nE 's#^REDIS_URL=redis://:([^@]+)@.*#\1#p')
    [[ -z "$pass" ]] && pass=$(rand 32)
    REDIS_PASSWORD="$pass"
    sed -i -E "s/^#?\s*requirepass .*/requirepass ${pass}/" "$conf"; grep -q "^requirepass " "$conf" || echo "requirepass ${pass}" >>"$conf"
    sed -i -E "s/^protected-mode .*/protected-mode yes/" "$conf"
    if [[ -f "$env" ]] && ! grep -qE '^REDIS_URL=redis://:' "$env"; then sed -i -E "s#^REDIS_URL=redis://#REDIS_URL=redis://:${pass}@#" "$env"; fi
  fi
  systemctl is-enabled --quiet redis-server 2>/dev/null && systemctl is-active --quiet redis-server || systemctl enable --now redis-server >/dev/null 2>&1
  # redémarrage seulement si la configuration a changé (un restart inutile = sauvegarde RDB + coupure des sessions à chaque mise à jour)
  if [[ "$(md5sum "$conf" 2>/dev/null | cut -c1-32)" != "$before" ]] || ! systemctl is-active --quiet redis-server; then systemctl restart redis-server; c_ok "Redis reconfiguré et redémarré"; else c_ok "Redis prêt (configuration inchangée)"; fi
}

write_env_main() {
  local env="$APP_DIR/backend/.env"
  local public_ip
  public_ip=$(curl -4 -fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
  if [[ -f "$env" ]]; then
    c_info ".env existant conservé ($env)"
    sed -i -E "s#^DATABASE_URL=.*#DATABASE_URL=postgres://iptv:${DB_PASSWORD}@127.0.0.1:5432/iptv#" "$env"
    return
  fi
  cat >"$env" <<EOF
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
PUBLIC_URL=http://${public_ip}
DATABASE_URL=postgres://iptv:${DB_PASSWORD}@127.0.0.1:5432/iptv
DB_POOL_MAX=40
# Cluster : auto = (cœurs - 1) workers API sur le main (max 8), 0 sur un edge ; 0 force le processus unique
CLUSTER_WORKERS=auto
UV_THREADPOOL_SIZE=16
NODE_OPTIONS=--max-old-space-size=1536
REDIS_URL=redis://:${REDIS_PASSWORD}@127.0.0.1:6379/0
JWT_SECRET=$(rand 48)
ENCRYPTION_KEY=$(rand 48)
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL=7d
DATA_DIR=${DATA_DIR}
HLS_DIR=${DATA_DIR}/hls
FFMPEG_PATH=$(command -v ffmpeg)
FFPROBE_PATH=$(command -v ffprobe)
SERVER_ID=1
EDGE_MODE=false
GEOIP_ASN_DB=${DATA_DIR}/geoip/GeoLite2-ASN.mmdb
GEOIP_COUNTRY_DB=${DATA_DIR}/geoip/GeoLite2-Country.mmdb
TRUST_PROXY=true
LOG_LEVEL=info
EOF
  chmod 600 "$env"; chown "$APP_USER:$APP_USER" "$env"
  c_ok ".env généré (PUBLIC_URL=http://${public_ip} — modifiable dans $env)"
}

write_env_edge() {
  local env="$APP_DIR/backend/.env"
  local src="$APP_DIR/.env.edge"
  [[ -f "$src" ]] || src="$SRC_DIR/.env.edge"
  [[ -f "$src" ]] || { c_err "Mode edge : fichier .env.edge introuvable (généré par le panel lors de l'installation SSH)"; exit 1; }
  {
    echo "NODE_ENV=production"; echo "HOST=127.0.0.1"; echo "PORT=3000"
    cat "$src"
    echo "DATA_DIR=${DATA_DIR}"; echo "HLS_DIR=${DATA_DIR}/hls"
    echo "FFMPEG_PATH=$(command -v ffmpeg)"; echo "FFPROBE_PATH=$(command -v ffprobe)"
    echo "TRUST_PROXY=true"; echo "LOG_LEVEL=info"
  } >"$env"
  chmod 600 "$env"; chown "$APP_USER:$APP_USER" "$env"
  c_ok ".env edge généré"
}

# ---------------------------------------------------------------------------
# 4. Build & migrations
# ---------------------------------------------------------------------------
build_app() {
  local t0=$SECONDS
  # npm à jour (une fois par version majeure : ~10 s)
  if [[ "$(npm -v 2>/dev/null | cut -d. -f1)" -lt 12 ]]; then c_info "Mise à jour de npm…"; npm install -g npm@latest --no-audit --no-fund --loglevel=error >/dev/null 2>&1 && c_ok "npm $(npm -v)" || c_warn "npm non mis à jour (réseau ?)"; fi
  # dépendances backend : seulement si package.json / package-lock ont changé depuis la dernière installation
  # signature = dépendances uniquement (pas la version du panel, qui change à chaque livraison)
  local sig; sig=$( node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));let l={};try{l=JSON.parse(fs.readFileSync(process.argv[2],"utf8"));}catch{} delete l.version; if(l.packages&&l.packages[""])delete l.packages[""].version; console.log(JSON.stringify([p.dependencies,p.optionalDependencies,l]))' "$APP_DIR/backend/package.json" "$APP_DIR/backend/package-lock.json" 2>/dev/null | sha256sum | cut -c1-16)
  if [[ -d "$APP_DIR/backend/node_modules" && "$(cat "$APP_DIR/backend/.deps_sig" 2>/dev/null)" == "$sig" ]]; then
    c_ok "Dépendances backend inchangées"
  else
    c_info "Installation des dépendances backend…"
    (cd "$APP_DIR/backend" && sudo -u "$APP_USER" env NPM_CONFIG_UPDATE_NOTIFIER=false npm install --omit=dev --no-audit --no-fund --loglevel=error) || { c_err "npm install (backend) a échoué — vérifiez l'accès réseau à registry.npmjs.org depuis ce serveur"; exit 1; }
    echo "$sig" >"$APP_DIR/backend/.deps_sig"; chown "$APP_USER:$APP_USER" "$APP_DIR/backend/.deps_sig"
  fi
  if [[ "$MODE" != "edge" ]]; then
    # frontend : l'archive contient déjà le build (frontend/dist) -> rien à compiler sur le serveur (2 min et 1 Go de RAM économisés)
    if [[ -f "$SRC_DIR/frontend/dist/index.html" && "$SRC_DIR" != "$APP_DIR" ]]; then
      rm -rf "$APP_DIR/frontend/dist"; cp -r "$SRC_DIR/frontend/dist" "$APP_DIR/frontend/dist"; chown -R "$APP_USER:$APP_USER" "$APP_DIR/frontend/dist"
      c_ok "Frontend pré-compilé installé (bundle $(ls "$APP_DIR/frontend/dist/assets" 2>/dev/null | grep -o '^App-[^.]*' | head -1))"
    elif [[ -d "$APP_DIR/frontend/src" ]]; then
      c_info "Build du frontend (Vite)…"
      (cd "$APP_DIR/frontend" && sudo -u "$APP_USER" npm install --no-audit --no-fund --loglevel=error && sudo -u "$APP_USER" npm run build --silent)
    elif [[ ! -d "$APP_DIR/frontend/dist" ]]; then
      c_warn "Aucun frontend trouvé (ni src ni dist)"
    fi
  fi
  c_ok "Build terminé ($(( SECONDS - t0 )) s)"
}

# Vrai si toutes les migrations du dossier sont déjà appliquées. Chemin rapide : psql local (≈ 50 ms) ; repli : node migrate.js --pending (≈ 1 s)
migrations_up_to_date() {
  local db; db=$(grep -E '^DATABASE_URL=' "$APP_DIR/backend/.env" 2>/dev/null | sed -nE 's#^DATABASE_URL=postgres(ql)?://[^@]*@[^/]+/([^?]+).*#\2#p')
  if [[ -n "$db" ]] && command -v psql >/dev/null 2>&1 && id postgres >/dev/null 2>&1; then
    local applied; applied=$(su - postgres -c "psql -d '$db' -Atc 'SELECT name FROM _migrations'" 2>/dev/null) || applied=""
    if [[ -n "$applied" ]]; then
      local f; for f in "$APP_DIR"/backend/migrations/*.sql; do grep -qxF "$(basename "$f")" <<<"$applied" || return 1; done
      return 0
    fi
  fi
  (cd "$APP_DIR/backend" && sudo -u "$APP_USER" timeout 20 bash -c 'set -a; . ./.env; set +a; node src/db/migrate.js --pending' >/dev/null 2>&1)
}
run_migrations() {
  c_info "Migrations de la base…"
  # 3 minutes maximum : au-delà on continue (le panel rejoue les migrations à son démarrage) au lieu de bloquer la mise à jour
  local t0=$SECONDS
  if (cd "$APP_DIR/backend" && sudo -u "$APP_USER" timeout 180 bash -c 'set -a; . ./.env; set +a; node src/db/migrate.js'); then
    c_ok "Migrations OK ($(( SECONDS - t0 )) s)"
  else
    c_warn "Migrations non terminées après $(( SECONDS - t0 )) s (verrou tenu par le panel ?) — elles seront rejouées au redémarrage du service"
  fi
}

create_admin() {
  local pw="${ADMIN_PASSWORD:-$(rand 14)}"
  local extra=""
  # installation neuve : mot de passe temporaire à changer à la première connexion + assistant de première installation + langue
  if [[ "${FRESH_INSTALL:-0}" == 1 ]]; then extra="--fresh --lang ${PANEL_LANG:-en}"; fi
  (cd "$APP_DIR/backend" && sudo -u "$APP_USER" bash -c "set -a; . ./.env; set +a; node src/db/createAdmin.js admin '$pw' $extra" >/dev/null)
  ADMIN_PW="$pw"
}

# ---------------------------------------------------------------------------
# 5. Nginx, systemd, pare-feu, tuning
# ---------------------------------------------------------------------------
# 3.13.6 : tampons du relais Nginx -> Node portés à 64 Ko. Avec proxy_buffering off, Nginx lisait chaque flux .ts par morceaux de 4 à 8 Ko :
# une lecture + une écriture par morceau et par spectateur (13 fois plus d'appels système que nécessaire, mesuré à 80 lecteurs).
# Fichier séparé au niveau http : hérité par tous les serveurs (HTTP, HTTPS, domaines relayés) ; retiré si la configuration ne passe pas.
nginx_proxy_buffers() {
  local f=/etc/nginx/conf.d/iptv-proxy-buffers.conf
  [[ -d /etc/nginx/conf.d ]] || return 0
  printf '%s\n' 'proxy_buffer_size 64k;' 'proxy_buffers 8 64k;' 'proxy_busy_buffers_size 128k;' >"$f"
  if nginx -t >/dev/null 2>&1; then systemctl reload nginx >/dev/null 2>&1 || true; c_ok "Nginx : tampons de relais 64 Ko"
  else rm -f "$f"; c_warn "Nginx : tampons de relais non appliqués (configuration refusée, fichier retiré)"; fi
}

setup_nginx() {
  cp "$APP_DIR/deploy/nginx.conf" /etc/nginx/sites-available/iptv-panel
  ln -sf /etc/nginx/sites-available/iptv-panel /etc/nginx/sites-enabled/iptv-panel
  rm -f /etc/nginx/sites-enabled/default
  # worker tuning
  sed -i 's/^\s*worker_connections .*/    worker_connections 65535;/' /etc/nginx/nginx.conf
  grep -q 'worker_rlimit_nofile' /etc/nginx/nginx.conf || sed -i '1i worker_rlimit_nofile 1048576;' /etc/nginx/nginx.conf
  if ! nginx -t >/dev/null 2>&1; then
    # Hôte sans IPv6 : on retire les listen [::]
    sed -i '/listen \[::\]/d' /etc/nginx/sites-available/iptv-panel
  fi
  if nginx -t >/dev/null 2>&1; then
    systemctl enable --now nginx >/dev/null; systemctl reload nginx
    c_ok "Nginx configuré (port 80)"
    nginx_proxy_buffers
  else
    c_err "Configuration Nginx invalide :"; nginx -t
  fi
}

# Mot de passe PostgreSQL hors des arguments (3.18.0) : les arguments d'un processus sont lisibles dans la liste des processus.
# pg_pass : mot de passe de l'adresse (décodé) ; pg_url : la même adresse sans mot de passe. Usage : PGPASSWORD="$(pg_pass "$U")" psql "$(pg_url "$U")"
pg_pass() { local p; p=$(printf '%s' "$1" | sed -nE 's#^[a-z]+://[^:/@]*:([^@]*)@.*#\1#p'); printf '%b' "$(printf '%s' "$p" | sed 's/%/\\x/g')"; }
pg_url() { printf '%s' "$1" | sed -E 's#^([a-z]+://[^:/@]*):[^@]*@#\1@#'; }

setup_helper() {
  install -m 0755 -o root -g root "$APP_DIR/deploy/iptv-panel-helper" /usr/local/sbin/iptv-panel-helper
  echo "${APP_USER} ALL=(root) NOPASSWD: /usr/local/sbin/iptv-panel-helper" > /etc/sudoers.d/iptv-panel
  chmod 0440 /etc/sudoers.d/iptv-panel
  command -v sudo >/dev/null 2>&1 || apt-get install -y -qq sudo >/dev/null
  # renouvellement SSL hebdomadaire
  cat > /etc/cron.weekly/iptv-panel-ssl <<'EOF2'
#!/bin/sh
command -v certbot >/dev/null 2>&1 && /usr/local/sbin/iptv-panel-helper ssl-renew >/dev/null 2>&1 || true
EOF2
  chmod +x /etc/cron.weekly/iptv-panel-ssl
  c_ok "Helper système installé (SSL / domaines / Cloudflare)"
}

# 2.8.9 : nginx → Node par socket Unix (moins de CPU que la boucle TCP locale pour les relais TS). Mise à jour en place de la
# configuration existante (on ne la réécrit pas : elle peut contenir le bloc HTTPS de certbot), repli TCP conservé.
upgrade_nginx_socket() {
  local f=/etc/nginx/sites-available/iptv-panel
  [[ -f "$f" ]] || return 0
  grep -q 'api.sock' "$f" && return 0
  cp "$f" "$f.bak-$(date +%Y%m%d%H%M%S)"
  python3 - "$f" <<'PY'
import re, sys
p = sys.argv[1]; s = open(p).read()
s2 = re.sub(r'upstream iptv_backend \{\s*server 127\.0\.0\.1:3000;', 'upstream iptv_backend {\n    server unix:/run/iptv-panel/api.sock;\n    server 127.0.0.1:3000 backup;', s, count=1)
if s2 == s: sys.exit(1)
s2 = s2.replace('map $http_upgrade $connection_upgrade', 'upstream iptv_backend_tcp {\n    server 127.0.0.1:3000;\n    keepalive 16;\n}\n\nmap $http_upgrade $connection_upgrade', 1)
s2 = re.sub(r'(location /api/ws \{\s*proxy_pass http://)iptv_backend;', r'\1iptv_backend_tcp;', s2)
open(p, 'w').write(s2)
PY
  if [[ $? -ne 0 ]]; then c_warn "Nginx : bloc upstream non reconnu, configuration inchangée (TCP)"; return 0; fi
  if nginx -t >/dev/null 2>&1; then systemctl reload nginx; c_ok "Nginx : socket Unix /run/iptv-panel/api.sock activé (repli TCP conservé)"; else cp "$f.bak-"* "$f" 2>/dev/null; c_warn "Nginx : configuration invalide après modification, restaurée"; fi
}

setup_systemd() {
  cp "$APP_DIR/deploy/iptv-panel.service" /etc/systemd/system/iptv-panel.service
  # 3.17.0 — socket de nginx tenu par systemd : les requêtes attendent pendant un redémarrage du service
  cp "$APP_DIR/deploy/iptv-panel.socket" /etc/systemd/system/iptv-panel.socket
  systemctl daemon-reload
  systemctl enable iptv-panel iptv-panel.socket >/dev/null 2>&1 || systemctl enable iptv-panel >/dev/null
  systemctl restart iptv-panel
  c_ok "Service systemd 'iptv-panel' démarré"
}

setup_firewall() {
  if command -v ufw >/dev/null 2>&1; then
    ufw allow 22/tcp >/dev/null 2>&1 || true
    ufw allow 80/tcp >/dev/null 2>&1 || true
    ufw allow 443/tcp >/dev/null 2>&1 || true
    if [[ "$MODE" == "main" ]]; then
      c_warn "Pour des serveurs EDGE, autorisez leurs IP vers PostgreSQL (5432) et Redis (6379) :"
      echo "      ufw allow from <IP_EDGE> to any port 5432 proto tcp ; ufw allow from <IP_EDGE> to any port 6379 proto tcp"
      echo "      + listen_addresses='*' dans postgresql.conf, ligne host dans pg_hba.conf, bind 0.0.0.0 + requirepass dans redis.conf"
    fi
    ufw status | grep -q inactive && c_warn "ufw est inactif : activez-le avec 'ufw enable' si souhaité (règles 22/80/443 déjà ajoutées)"
  fi
}

tune_system() {
  cat >/etc/sysctl.d/99-iptv-panel.conf <<'EOF'
net.core.somaxconn = 65535
net.core.netdev_max_backlog = 65535
net.ipv4.tcp_max_syn_backlog = 65535
net.ipv4.ip_local_port_range = 1024 65535
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_fin_timeout = 15
# détection rapide des lecteurs disparus (box éteinte, réseau mobile coupé) : keepalive 30 s + 5 sondes de 10 s,
# et abandon des retransmissions après ~1,5 min au lieu de ~15 min (sinon la connexion restait « active » dans le panel)
net.ipv4.tcp_keepalive_time = 30
net.ipv4.tcp_keepalive_intvl = 10
net.ipv4.tcp_keepalive_probes = 5
net.ipv4.tcp_retries2 = 8
net.core.rmem_max = 16777216
net.core.wmem_max = 16777216
net.ipv4.tcp_rmem = 4096 87380 16777216
net.ipv4.tcp_wmem = 4096 65536 16777216
fs.file-max = 6815744
fs.nr_open = 6815744
fs.aio-max-nr = 6815744
net.ipv4.tcp_no_metrics_save = 1
net.ipv4.tcp_moderate_rcvbuf = 1
net.ipv4.tcp_sack = 1
net.ipv4.tcp_window_scaling = 1
net.ipv4.tcp_max_tw_buckets = 400000
net.ipv4.tcp_slow_start_after_idle = 0
net.core.optmem_max = 524287
net.core.rmem_default = 524287
net.core.wmem_default = 524287
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
vm.max_map_count = 655300
vm.overcommit_memory = 1
vm.swappiness = 10
EOF
  modprobe tcp_bbr >/dev/null 2>&1 || true
  if ! grep -qw bbr /proc/sys/net/ipv4/tcp_available_congestion_control 2>/dev/null; then sed -i '/tcp_congestion_control = bbr/d; /default_qdisc = fq/d' /etc/sysctl.d/99-iptv-panel.conf; fi
  sysctl -q --system >/dev/null 2>&1 || true
  # valeurs plus agressives quand le noyau les accepte (ignorées silencieusement sinon)
  sysctl -w net.core.somaxconn=655350 >/dev/null 2>&1 || true
  sysctl -w net.core.netdev_max_backlog=300000 >/dev/null 2>&1 || true
  sysctl -w net.ipv4.tcp_max_syn_backlog=300000 >/dev/null 2>&1 || true
  sysctl -w net.netfilter.nf_conntrack_max=1048576 >/dev/null 2>&1 || true
  cat >/etc/security/limits.d/99-iptv-panel.conf <<'EOF'
*     soft nofile 1048576
*     hard nofile 1048576
iptv  soft nofile 1048576
iptv  hard nofile 1048576
EOF
  setup_tmpfs
}

# Nettoyage disque : contenu caché SOUS le point de montage tmpfs (anciens segments / live.ts géants restés sur le disque quand
# le tmpfs a été monté par-dessus), caches apt/npm, journaux. Lancé quand l'espace libre est faible, et à chaque mise à jour.
disk_clean() {
  local before; before=$(df -m / | awk 'NR==2 {print $4}')
  if mountpoint -q "$DATA_DIR/hls"; then
    local b; b=$(mktemp -d)
    if mount --bind / "$b" 2>/dev/null; then
      local hidden="$b$DATA_DIR/hls"
      if [[ -d "$hidden" ]] && [[ -n "$(ls -A "$hidden" 2>/dev/null)" ]]; then
        local sz; sz=$(du -sm "$hidden" 2>/dev/null | cut -f1)
        rm -rf "${hidden:?}"/* 2>/dev/null || true
        c_ok "Anciens fichiers HLS cachés sous le tmpfs supprimés (${sz:-?} Mo libérés)"
      fi
      umount "$b" 2>/dev/null || true
    fi
    rmdir "$b" 2>/dev/null || true
  fi
  rm -rf "$APP_DIR/.npm/_cacache" /root/.npm/_cacache 2>/dev/null || true
  apt-get clean >/dev/null 2>&1 || true
  journalctl --vacuum-size=200M >/dev/null 2>&1 || true
  find /var/log -name "iptv-panel-update.log.*" -mtime +7 -delete 2>/dev/null || true
  local after; after=$(df -m / | awk 'NR==2 {print $4}')
  c_ok "Disque : ${after} Mo libres sur / (+$(( after - before )) Mo)"
}
check_disk() {
  local free; free=$(df -m "$APP_DIR" 2>/dev/null | awk 'NR==2 {print $4}')
  if [[ -n "$free" && "$free" -lt 1024 ]]; then c_warn "Moins de 1 Go libre sur le disque (${free} Mo) : nettoyage…"; disk_clean; fi
  free=$(df -m "$APP_DIR" 2>/dev/null | awk 'NR==2 {print $4}')
  [[ -n "$free" && "$free" -lt 300 ]] && { c_err "Disque plein (${free} Mo libres) : libérez de l'espace (df -h ; du -sh /var/lib/iptv-panel/* /var/log /opt) puis relancez"; exit 1; }
  return 0
}

# HLS en RAM (tmpfs) : indispensable — sur disque, l'écriture/suppression permanente des segments sature les E/S (charge 70+,
# panel bloqué). Appelé à l'installation ET à chaque mise à jour (service arrêté) tant que le montage n'est pas en place.
setup_tmpfs() {
  local mem_mb; mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
  [[ $mem_mb -ge 2048 ]] || { c_warn "Moins de 2 Go de RAM : segments HLS laissés sur disque"; return; }
  # moitié de la RAM par défaut (~30 Mo par flux en cours) : un tmpfs ne consomme que ce qui y est réellement écrit
  local size=$(( mem_mb / 2 )); [[ $size -lt 512 ]] && size=512
  mkdir -p "$DATA_DIR/hls"
  if ! grep -q "[[:space:]]$DATA_DIR/hls[[:space:]]" /etc/fstab; then
    echo "tmpfs ${DATA_DIR}/hls tmpfs defaults,size=${size}m,uid=${APP_USER},gid=${APP_USER},mode=0750 0 0 # panel-auto" >>/etc/fstab
  elif grep -q "[[:space:]]$DATA_DIR/hls[[:space:]].*# [a-z]*-auto" /etc/fstab || ! grep -q "[[:space:]]$DATA_DIR/hls[[:space:]].*# [a-z]*-custom" /etc/fstab; then
    # taille automatique (pas fixée depuis le panel) : on l'aligne sur la règle courante et on remonte à chaud
    sed -i -E "s#^(tmpfs[[:space:]]+$DATA_DIR/hls[[:space:]]+tmpfs[[:space:]]+)[^ ]*( .*)?\$#\1defaults,size=${size}m,uid=${APP_USER},gid=${APP_USER},mode=0750 0 0 \# panel-auto#" /etc/fstab
    mountpoint -q "$DATA_DIR/hls" && mount -o "remount,size=${size}m" "$DATA_DIR/hls" 2>/dev/null && c_ok "tmpfs HLS redimensionné à ${size} Mo (moitié de la RAM)"
  fi
  if mountpoint -q "$DATA_DIR/hls"; then
    c_ok "Segments HLS en RAM (tmpfs $(df -m "$DATA_DIR/hls" | awk 'NR==2 {print $2}') Mo)"
    disk_clean
  else
    if mount "$DATA_DIR/hls" 2>/dev/null; then
      chown "$APP_USER:$APP_USER" "$DATA_DIR/hls"; chmod 750 "$DATA_DIR/hls"
      c_ok "Segments HLS déplacés en RAM (tmpfs ${size} Mo) — les flux en cours sont relancés au redémarrage du service"
      disk_clean
    else
      c_warn "Montage tmpfs de $DATA_DIR/hls impossible (vérifiez /etc/fstab) — segments laissés sur disque"
    fi
  fi
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
case "$MODE" in
  main)
    # installation neuve = pas encore de backend/.env (une relance de install.sh sur un panel existant ne relance pas l'assistant)
    FRESH_INSTALL=0; [[ -f "$APP_DIR/backend/.env" ]] || FRESH_INSTALL=1
    [[ $FRESH_INSTALL == 1 ]] && ask_language
    install_packages; setup_dirs; setup_database; setup_redis; write_env_main
    build_app; run_migrations; create_admin
    setup_nginx; setup_helper; setup_systemd; setup_firewall; tune_system
    sleep 2
    PUBLIC_URL=$(grep -E '^PUBLIC_URL=' "$APP_DIR/backend/.env" | cut -d= -f2)
    echo
    echo "=============================================================="
    c_ok "NetCast installé !"
    echo "   Panel        : ${PUBLIC_URL}"
    echo "   Utilisateur  : admin"
    echo "   Mot de passe : ${ADMIN_PW}   (temporaire)"
    if [[ "${FRESH_INSTALL:-0}" == 1 ]]; then
      echo
      echo "   Première connexion : le panel vous demandera de choisir un nouveau mot de passe, puis"
      echo "   l'assistant de première installation vous guidera (restauration d'une sauvegarde,"
      echo "   import depuis XUI / XC_VM / Xtream, paramètres, e-mail)."
    fi
    echo "   API Xtream   : ${PUBLIC_URL}/player_api.php   (get.php, xmltv.php, /live /movie /series)"
    echo "   Portail MAG  : ${PUBLIC_URL}/c/"
    echo
    echo "   Service      : systemctl status iptv-panel   |  journalctl -u iptv-panel -f"
    echo "   Config       : ${APP_DIR}/backend/.env  (PUBLIC_URL, TMDB via le panel)"
    echo "   Données      : ${DATA_DIR}  (hls/, geoip/)"
    echo "   HTTPS        : apt install certbot python3-certbot-nginx && certbot --nginx -d votre-domaine"
    echo "=============================================================="
    if curl -fsS --max-time 3 http://127.0.0.1:3000/health >/dev/null; then c_ok "Backend en ligne"; else c_err "Le backend ne répond pas — journalctl -u iptv-panel -n 50"; fi
    ;;
  edge)
    install_packages; setup_dirs; check_disk; setup_redis; write_env_edge
    build_app; setup_nginx; setup_helper; setup_systemd; setup_firewall; tune_system
    sleep 2
    curl -fsS --max-time 3 http://127.0.0.1:3000/health >/dev/null && c_ok "Edge en ligne et connecté au main" || c_err "L'edge ne démarre pas — vérifiez l'accès PostgreSQL/Redis du main : journalctl -u iptv-panel -n 50"
    ;;
  update)
    sed -i 's/^NODE_OPTIONS=--max-old-space-size=4096$/NODE_OPTIONS=--max-old-space-size=1536/' "$APP_DIR/backend/.env" 2>/dev/null || true
    grep -q '^CLUSTER_WORKERS=' "$APP_DIR/backend/.env" 2>/dev/null || echo 'CLUSTER_WORKERS=auto' >>"$APP_DIR/backend/.env"
    setup_dirs; check_disk; build_app
    command -v ping >/dev/null 2>&1 || apt-get install -y -qq iputils-ping >/dev/null 2>&1 || true # 2.7.0 : status des services (ping ICMP)
    [[ -x /usr/local/bin/yt-dlp || -x /usr/bin/yt-dlp ]] || install_ytdlp # 2.9.35 : sources YouTube / Twitch / Dailymotion
    # 2.2.0 : le job GeoIP tournait en boucle (timer de 30 jours débordé) — on nettoie d'éventuels npm/helper résiduels
    pkill -f 'iptv-panel-helper geoip-update' >/dev/null 2>&1 || true; pkill -f 'npm update --no-audit' >/dev/null 2>&1 || true
    # arrêt du service AVANT les migrations : plus aucun verrou (le panel tenait des transactions sur streams/lines -> minutes d'attente).
    # Les FFmpeg continuent (KillMode=process) et sont adoptés au redémarrage : aucune coupure des flux.
    # Sans migration en attente (et PostgreSQL déjà réglé) on ne s'arrête pas ici : une seule coupure, celle du redémarrage final (~3 s).
    need_stop=0
    if grep -q '^EDGE_MODE=true' "$APP_DIR/backend/.env" 2>/dev/null; then need_stop=0
    elif [[ ! -f "$APP_DIR/.pg_tuned" ]]; then need_stop=1
    elif ! migrations_up_to_date; then need_stop=1; fi
    if [[ $need_stop == 1 ]]; then c_info "Arrêt du service pour les migrations (les flux FFmpeg continuent)…"; systemctl stop iptv-panel.socket iptv-panel >/dev/null 2>&1 || systemctl stop iptv-panel >/dev/null 2>&1 || true; fi
    setup_tmpfs
    if grep -q '^EDGE_MODE=true' "$APP_DIR/backend/.env" 2>/dev/null; then :; else setup_redis; if [[ $need_stop == 1 ]]; then run_migrations; else c_ok "Base à jour (aucune migration en attente)"; fi; tune_postgres; [[ -f "$APP_DIR/.pg_createdb" ]] || grant_createdb; fi
    c_info "Helper système…"; setup_helper; tune_system >/dev/null 2>&1 || true
    upgrade_nginx_socket
    nginx_proxy_buffers
    # 2.9.8 : envois jusqu'à 1 Go (zips, vidéos) + location ACME
    if [[ -f /etc/nginx/sites-available/iptv-panel ]] && grep -q 'client_max_body_size 200m' /etc/nginx/sites-available/iptv-panel; then sed -i 's/client_max_body_size 200m;/client_max_body_size 1g;/' /etc/nginx/sites-available/iptv-panel; nginx -t >/dev/null 2>&1 && systemctl reload nginx; fi
    /usr/local/sbin/iptv-panel-helper acme-setup >/dev/null 2>&1 || true
    command -v zip >/dev/null 2>&1 && command -v dig >/dev/null 2>&1 || apt-get install -y -qq zip dnsutils >/dev/null 2>&1 || true
    c_info "Redémarrage du service…"; setup_systemd
    # le service adopte les FFmpeg en cours : on lui laisse jusqu'à 45 s ; si systemd le relance (crash) on affiche le journal tout de suite
    nr0=$(systemctl show -p NRestarts --value iptv-panel 2>/dev/null || echo 0)
    for i in $(seq 1 180); do
      curl -fsS --max-time 3 http://127.0.0.1:3000/health >/dev/null 2>&1 && break
      [[ $(( i % 4 )) == 0 && "$(systemctl show -p NRestarts --value iptv-panel 2>/dev/null || echo 0)" != "$nr0" ]] && { c_warn "le service a redémarré tout seul (crash au démarrage)"; break; }
      sleep 0.25
    done
    if curl -fsS --max-time 3 http://127.0.0.1:3000/health >/dev/null 2>&1; then
      c_ok "Mise à jour terminée — service en ligne ($(curl -fsS --max-time 3 http://127.0.0.1:3000/health)) ; les flux FFmpeg en cours ont été conservés"
      c_info "Si le navigateur affiche encore l'ancienne interface : Ctrl+F5 ; derrière Cloudflare, purgez le cache (Caching → Purge Everything)."
    else
      c_err "Le service ne répond pas après la mise à jour. Dernières lignes du journal :"
      journalctl -u iptv-panel -n 40 --no-pager 2>/dev/null | tail -40
      echo
      c_info "Si une dépendance manque (Cannot find package …) : cd $APP_DIR/backend && sudo -u $APP_USER npm install --omit=dev && systemctl restart iptv-panel"
      exit 1
    fi
    ;;
  restore)
    # Réimporte une sauvegarde du panel (Paramètres → Sauvegardes, ou pg_dump --clean) sur une installation fraîche.
    [[ -f "${RESTORE_FILE:-}" ]] || { c_err "fichier de sauvegarde introuvable : ${RESTORE_FILE:-?}"; exit 1; }
    [[ -f "$APP_DIR/backend/.env" ]] || { c_err "installez d'abord le panel (sudo bash install.sh) puis relancez --restore"; exit 1; }
    if [[ -n "${RESTORE_ENV:-}" ]]; then
      [[ -f "$RESTORE_ENV" ]] || { c_err "ancien .env introuvable : $RESTORE_ENV"; exit 1; }
      # reprend les secrets de l'ancienne installation : ENCRYPTION_KEY (mots de passe SSH chiffrés en base), JWT, PUBLIC_URL, TMDB…
      for k in ENCRYPTION_KEY JWT_SECRET PUBLIC_URL; do
        v=$(grep -E "^${k}=" "$RESTORE_ENV" | head -1 | cut -d= -f2-); [[ -n "$v" ]] || continue
        sed -i -E "s#^${k}=.*#${k}=${v}#" "$APP_DIR/backend/.env"
      done
      c_ok "secrets repris de l'ancien .env (ENCRYPTION_KEY, JWT_SECRET, PUBLIC_URL)"
    fi
    systemctl stop iptv-panel.socket iptv-panel >/dev/null 2>&1 || systemctl stop iptv-panel >/dev/null 2>&1 || true
    DB_URL=$(grep -E '^DATABASE_URL=' "$APP_DIR/backend/.env" | cut -d= -f2-)
    c_info "Import de $RESTORE_FILE dans PostgreSQL…"
    export PGPASSWORD; PGPASSWORD="$(pg_pass "$DB_URL")"
    if [[ "$RESTORE_FILE" == *.gz ]]; then gunzip -c "$RESTORE_FILE" | psql -q -v ON_ERROR_STOP=0 "$(pg_url "$DB_URL")" >/dev/null 2>/tmp/iptv-restore.log
    else psql -q -v ON_ERROR_STOP=0 "$(pg_url "$DB_URL")" < "$RESTORE_FILE" >/dev/null 2>/tmp/iptv-restore.log; fi
    grep -ci "^ERROR" /tmp/iptv-restore.log >/dev/null && c_warn "$(grep -ci '^ERROR' /tmp/iptv-restore.log) avertissement(s) — détail : /tmp/iptv-restore.log" || true
    run_migrations
    # l'ID de ce serveur est 1 (main) : on remet son hôte à l'IP actuelle si elle a changé
    ip=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
    psql -q "$(pg_url "$DB_URL")" -c "UPDATE servers SET host='${ip}', status='online' WHERE id=1;" >/dev/null 2>&1 || true
    chown -R "$APP_USER:$APP_USER" "$DATA_DIR"
    systemctl start iptv-panel
    sleep 3
    curl -fsS --max-time 3 http://127.0.0.1:3000/health >/dev/null && c_ok "Sauvegarde restaurée — panel en ligne (lines, streams, VOD, bouquets, revendeurs, paramètres)" || c_err "Le backend ne répond pas — journalctl -u iptv-panel -n 50"
    ;;
  migrate-main)
    # ---------------------------------------------------------------------------------------------------------------
    # Changement de serveur main. À lancer sur le NOUVEAU serveur :
    #   - machine neuve : installe d'abord le panel (sudo bash install.sh) puis --migrate-main ;
    #   - edge existant : --migrate-main directement (PostgreSQL / Redis sont installés, l'edge est « promu » main #1 et son
    #     ancienne fiche est fusionnée : flux, VOD, lines forcées, domaines… réécrits vers le serveur 1).
    # Ce qui est copié depuis l'ancien main par SSH (root) : la base PostgreSQL (pg_dump), backend/.env (secrets : ENCRYPTION_KEY,
    # JWT_SECRET, PUBLIC_URL), et /var/lib/iptv-panel (VOD, archives, logos, site client, GeoIP ; hls/ exclu).
    # Ensuite : chaque edge est réaligné par SSH (DATABASE_URL / REDIS_URL / MAIN_URL → ce serveur) et les domaines du main sont
    # re-certifiés dès que leurs DNS pointent ici. L'ancien main n'est pas modifié : arrêtez-le quand tout est vérifié.
    # ---------------------------------------------------------------------------------------------------------------
    [[ -n "${OLD_MAIN:-}" ]] || { c_err "usage : install.sh --migrate-main <ip-ancien-main> [port-ssh]"; exit 1; }
    [[ -f "$APP_DIR/backend/.env" ]] || { c_err "installez d'abord le panel sur cette machine (sudo bash install.sh), puis relancez --migrate-main"; exit 1; }
    command -v rsync >/dev/null 2>&1 || apt-get install -y -qq rsync >/dev/null
    WAS_EDGE=0; OLD_EDGE_ID=0
    if grep -q '^EDGE_MODE=true' "$APP_DIR/backend/.env"; then WAS_EDGE=1; OLD_EDGE_ID=$(grep -E '^SERVER_ID=' "$APP_DIR/backend/.env" | cut -d= -f2 | tr -dc 0-9); fi
    # promotion précédente interrompue (le .env est déjà celui d'un main) : on reprend l'id de l'edge depuis la sauvegarde
    if [[ $WAS_EDGE == 0 && -f "$APP_DIR/backend/.env.edge-backup" ]]; then WAS_EDGE=1; OLD_EDGE_ID=$(grep -E '^SERVER_ID=' "$APP_DIR/backend/.env.edge-backup" | cut -d= -f2 | tr -dc 0-9); c_info "Reprise d'une promotion interrompue (ancien edge #${OLD_EDGE_ID})"; fi
    new_ip=$(curl -4 -fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
    echo
    echo "=============================================================="
    echo "  Migration du main : ${OLD_MAIN} → ${new_ip} (cette machine$( [[ $WAS_EDGE == 1 ]] && echo ", actuellement edge #${OLD_EDGE_ID}" ))"
    echo "  Connexion SSH root@${OLD_MAIN}:${OLD_SSH_PORT} (mot de passe ou clé) — l'ancien main n'est pas modifié."
    echo "=============================================================="
    # une seule authentification SSH pour toute la migration (connexion maître réutilisée)
    SSHC="-o ControlMaster=auto -o ControlPath=/run/iptv-migrate-%C -o ControlPersist=15m -o StrictHostKeyChecking=accept-new -p ${OLD_SSH_PORT}"
    # PROMOTE_SSH_KEY=<clé privée> : promotion lancée depuis le panel (clé temporaire autorisée sur l'ancien main) → non interactif
    [[ -n "${PROMOTE_SSH_KEY:-}" && -f "${PROMOTE_SSH_KEY}" ]] && SSHC="$SSHC -i ${PROMOTE_SSH_KEY} -o BatchMode=yes -o IdentitiesOnly=yes"
    ssh $SSHC "root@${OLD_MAIN}" 'test -f /opt/iptv-panel/backend/.env && echo SSH_OK' | grep -q SSH_OK || { c_err "impossible de joindre l'ancien main en SSH, ou /opt/iptv-panel/backend/.env absent"; exit 1; }
    old_ver=$(ssh $SSHC "root@${OLD_MAIN}" "grep -o '\"version\": *\"[^\"]*\"' /opt/iptv-panel/backend/package.json | head -1 | cut -d'\"' -f4"); new_ver=$(grep -o '"version": *"[^"]*"' "$APP_DIR/backend/package.json" | head -1 | cut -d'"' -f4)
    [[ "$old_ver" == "$new_ver" ]] || c_warn "versions différentes : ancien main $old_ver, cette machine $new_ver — les migrations SQL manquantes seront appliquées ici"
    tmp=$(mktemp -d /tmp/iptv-migrate.XXXXXX)
    c_info "Sauvegarde de la base de l'ancien main (pg_dump)…"; t0=$SECONDS
    ssh $SSHC "root@${OLD_MAIN}" 'set -a; . /opt/iptv-panel/backend/.env; set +a; export PGPASSWORD="$(printf %s "$DATABASE_URL" | sed -nE "s#^[a-z]+://[^:/@]*:([^@]*)@.*#\1#p")"; pg_dump --clean --if-exists --no-owner --no-privileges "$(printf %s "$DATABASE_URL" | sed -E "s#^([a-z]+://[^:/@]*):[^@]*@#\1@#")" | gzip -3' >"$tmp/db.sql.gz"
    [[ -s "$tmp/db.sql.gz" ]] || { c_err "pg_dump vide : vérifiez PostgreSQL sur l'ancien main"; exit 1; }
    ssh $SSHC "root@${OLD_MAIN}" 'cat /opt/iptv-panel/backend/.env' >"$tmp/old.env"
    c_ok "Base sauvegardée ($(du -h "$tmp/db.sql.gz" | cut -f1), $(( SECONDS - t0 )) s)"
    c_info "Copie des données (/var/lib/iptv-panel : VOD, archives, logos, site client — hls/ exclu)…"; t0=$SECONDS
    rsync -a --info=progress2 --exclude 'hls' --exclude 'hls/**' --exclude 'backups' -e "ssh $SSHC" "root@${OLD_MAIN}:/var/lib/iptv-panel/" "$DATA_DIR/" || c_warn "rsync incomplet (relancez la commande : la copie reprend là où elle s'est arrêtée)"
    chown -R "$APP_USER:$APP_USER" "$DATA_DIR"; c_ok "Données copiées ($(( SECONDS - t0 )) s)"
    systemctl stop iptv-panel.socket iptv-panel >/dev/null 2>&1 || systemctl stop iptv-panel >/dev/null 2>&1 || true
    if [[ $WAS_EDGE == 1 ]]; then
      c_info "Promotion de l'edge en main : PostgreSQL + Redis locaux…"
      MODE="main"; install_packages; setup_database; setup_redis
      # .env main neuf (DATABASE_URL / REDIS_URL locaux, SERVER_ID=1) ; l'ancien .env edge est conservé en .env.edge-backup
      if grep -q '^EDGE_MODE=true' "$APP_DIR/backend/.env"; then cp "$APP_DIR/backend/.env" "$APP_DIR/backend/.env.edge-backup"; rm -f "$APP_DIR/backend/.env"; fi
      write_env_main
    fi
    env="$APP_DIR/backend/.env"
    # secrets et URL publique de l'ancien main (ENCRYPTION_KEY : mots de passe SSH des edges chiffrés en base ; JWT ; PUBLIC_URL)
    for k in ENCRYPTION_KEY JWT_SECRET PUBLIC_URL TMDB_API_KEY; do
      v=$(grep -E "^${k}=" "$tmp/old.env" 2>/dev/null | head -1 | cut -d= -f2- || true); [[ -n "$v" ]] || continue  # clé absente (ex. TMDB_API_KEY) : on passe, sans faire échouer le script (set -e + pipefail)
      if grep -qE "^${k}=" "$env"; then sed -i -E "s#^${k}=.*#${k}=${v}#" "$env"; else echo "${k}=${v}" >>"$env"; fi
    done
    c_ok "secrets repris de l'ancien main (ENCRYPTION_KEY, JWT_SECRET, PUBLIC_URL)"
    DB_URL=$(grep -E '^DATABASE_URL=' "$env" | cut -d= -f2-)
    c_info "Import de la base…"; t0=$SECONDS
    gunzip -c "$tmp/db.sql.gz" | PGPASSWORD="$(pg_pass "$DB_URL")" psql -q -v ON_ERROR_STOP=0 "$(pg_url "$DB_URL")" >/dev/null 2>"$tmp/restore.log" || true
    n_err=$(grep -ci '^ERROR' "$tmp/restore.log" || true); [[ "${n_err:-0}" -gt 0 ]] && c_warn "${n_err} avertissement(s) à l'import — détail : $tmp/restore.log"
    c_ok "Base importée ($(( SECONDS - t0 )) s)"
    run_migrations
    c_info "Réécriture des références serveur (main #1 = ${new_ip}$( [[ $WAS_EDGE == 1 ]] && echo ", fusion de l'edge #${OLD_EDGE_ID}" ))…"
    (cd "$APP_DIR/backend" && sudo -u "$APP_USER" bash -c "set -a; . ./.env; set +a; node src/db/migrateMain.js fix --ip ${new_ip} $( [[ $WAS_EDGE == 1 && ${OLD_EDGE_ID:-0} -gt 1 ]] && echo "--merge-edge ${OLD_EDGE_ID}" )") || { c_err "réécriture des références impossible — voir le message ci-dessus"; exit 1; }
    setup_nginx; setup_helper; setup_systemd; setup_firewall >/dev/null 2>&1 || true
    for i in $(seq 1 120); do curl -fsS --max-time 3 http://127.0.0.1:3000/health >/dev/null 2>&1 && break; sleep 0.25; done
    curl -fsS --max-time 3 http://127.0.0.1:3000/health >/dev/null 2>&1 && c_ok "Nouveau main en ligne ($(curl -fsS --max-time 3 http://127.0.0.1:3000/health))" || { c_err "le panel ne répond pas — journalctl -u iptv-panel -n 50"; exit 1; }
    c_info "Réalignement des edges (SSH : DATABASE_URL / REDIS_URL / MAIN_URL → ${new_ip}, puis redémarrage)…"
    (cd "$APP_DIR/backend" && sudo -u "$APP_USER" timeout 600 bash -c 'set -a; . ./.env; set +a; node src/db/migrateMain.js repair-edges') && c_ok "Edges réalignés" || c_warn "au moins un edge n'a pas pu être réaligné : Serveurs → « Réparer l'accès » sur chacun (ou vérifiez ses identifiants SSH)"
    ssh $SSHC -O exit "root@${OLD_MAIN}" >/dev/null 2>&1 || true
    rm -f "$tmp/old.env"
    echo
    echo "=============================================================="
    c_ok "Migration terminée — ce serveur est le main (#1, ${new_ip})"
    echo "   Panel : $(grep -E '^PUBLIC_URL=' "$env" | cut -d= -f2-)"
    echo
    echo "   À faire maintenant :"
    echo "   1. DNS : faites pointer les domaines du panel (et ceux des revendeurs rattachés au main) vers ${new_ip}."
    echo "      Puis Domaines → « Appliquer » (ou : sudo bash $APP_DIR/install.sh --apply-domains) pour générer les certificats SSL ici."
    echo "      Sans action, le renouvellement quotidien les re-demandera automatiquement dès que les DNS répondent."
    echo "   2. Serveurs : vérifiez que chaque edge est « en ligne » (sinon « Réparer l'accès »)."
    echo "   3. Ancien main (${OLD_MAIN}) : quand tout est vérifié, arrêtez-le :  ssh root@${OLD_MAIN} systemctl disable --now iptv-panel.socket iptv-panel"
    echo "      (sauvegarde de sa base conservée ici : $tmp/db.sql.gz)"
    echo "=============================================================="
    ;;
  apply-domains)
    (cd "$APP_DIR/backend" && sudo -u "$APP_USER" timeout 600 bash -c 'set -a; . ./.env; set +a; node src/db/migrateMain.js apply-domains')
    ;;
  add-superadmin)
    [[ "${NEW_SA:-}" =~ ^[A-Za-z0-9_.-]{3,32}$ ]] || { c_err "usage : install.sh --add-superadmin <utilisateur> (3-32 caractères, lettres/chiffres/_ . -)"; exit 1; }
    read -rsp "Mot de passe pour '$NEW_SA' : " pw; echo
    [[ ${#pw} -ge 8 ]] || { c_err "8 caractères minimum"; exit 1; }
    (cd "$APP_DIR/backend" && sudo -u "$APP_USER" bash -c "set -a; . ./.env; set +a; node src/db/createAdmin.js '$NEW_SA' '$pw'" >/dev/null)
    c_ok "Super Admin '$NEW_SA' créé (ou mis à jour)"
    ;;
  reset-admin)
    read -rsp "Nouveau mot de passe admin : " pw; echo
    ADMIN_PASSWORD="$pw" create_admin
    c_ok "Mot de passe de 'admin' réinitialisé"
    ;;
  uninstall)
    # Désinstallation : service, nginx, helper, sudoers, cron, tuning, code. Les DONNÉES (/var/lib/iptv-panel : VOD, sauvegardes…)
    # et la BASE ne sont supprimées qu'avec --purge (confirmation explicite). PostgreSQL / Redis / nginx / FFmpeg restent installés.
    echo "Désinstallation du panel sur cette machine ($( [[ -f "$APP_DIR/backend/.env" ]] && grep -q '^EDGE_MODE=true' "$APP_DIR/backend/.env" && echo edge || echo main ))."
    if [[ "${PURGE:-0}" == 1 ]]; then
      c_warn "--purge : la base de données 'iptv', le rôle PostgreSQL, Redis (vidé) et $DATA_DIR (VOD, sauvegardes, logos, EPG) seront SUPPRIMÉS définitivement."
      read -rp "Tapez SUPPRIMER pour confirmer : " ok; [[ "$ok" == "SUPPRIMER" ]] || { c_err "annulé"; exit 1; }
    else
      read -rp "Continuer ? Le code et la configuration sont retirés, les données et la base conservées [o/N] : " ok; [[ "$ok" =~ ^[oOyY]$ ]] || { c_err "annulé"; exit 1; }
    fi
    # sauvegarde de sécurité de la base avant toute chose (main seulement)
    if [[ "${PURGE:-0}" == 1 && -f "$APP_DIR/backend/.env" ]] && ! grep -q '^EDGE_MODE=true' "$APP_DIR/backend/.env" && command -v pg_dump >/dev/null 2>&1; then
      DB_URL=$(grep -E '^DATABASE_URL=' "$APP_DIR/backend/.env" | cut -d= -f2- | tr -d '"'); out="/root/iptv-panel-derniere-sauvegarde-$(date +%Y%m%d-%H%M%S).sql.gz"
      PGPASSWORD="$(pg_pass "$DB_URL")" pg_dump "$(pg_url "$DB_URL")" 2>/dev/null | gzip >"$out" && c_ok "Sauvegarde de la base avant suppression : $out" || { rm -f "$out"; c_warn "sauvegarde impossible (base déjà absente ?)"; }
    fi
    systemctl disable --now iptv-panel.socket >/dev/null 2>&1 || true
    systemctl disable --now iptv-panel >/dev/null 2>&1 || true
    pkill -u "$APP_USER" ffmpeg >/dev/null 2>&1 || true; pkill -u "$APP_USER" -f 'src/server.js' >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/iptv-panel.service /etc/systemd/system/iptv-panel.socket; systemctl daemon-reload
    rm -f /etc/nginx/sites-enabled/iptv-panel /etc/nginx/sites-available/iptv-panel /etc/nginx/sites-enabled/iptv-panel-proxy /etc/nginx/sites-available/iptv-panel-proxy \
          /etc/nginx/conf.d/iptv-panel-force-https.conf /etc/nginx/conf.d/iptv-cloudflare-realip.conf /etc/nginx/conf.d/iptv-proxy-buffers.conf /etc/nginx/snippets/iptv-trusted-proxies.conf
    rm -rf /var/www/iptv-acme
    if nginx -t >/dev/null 2>&1; then systemctl reload nginx >/dev/null 2>&1 || true; else c_warn "nginx -t échoue après retrait du site (autre site cassé ?) : vérifiez /etc/nginx"; fi
    systemctl disable --now iptv-archive-sftp >/dev/null 2>&1 || true; rm -f /etc/systemd/system/iptv-archive-sftp.service /etc/iptv-panel/archive-sftp.pass /etc/iptv-panel/archive-sftp.key /etc/iptv-panel/archive-sftp.known_hosts; umount -l /mnt/iptv-archive 2>/dev/null || true # archives catch-up sur SFTP (1.1.3)
    rm -f /etc/sudoers.d/iptv-panel /usr/local/sbin/iptv-panel-helper /usr/local/bin/iptv-panel-helper
    rm -f /etc/cron.weekly/iptv-panel-ssl /etc/cron.weekly/iptv-panel-ytdlp /etc/cron.d/iptv-panel* /etc/logrotate.d/iptv-panel
    rm -f /etc/sysctl.d/99-iptv-panel.conf /etc/security/limits.d/99-iptv-panel.conf; sysctl --system >/dev/null 2>&1 || true
    # tmpfs HLS : démontage + retrait de fstab
    if mountpoint -q "$DATA_DIR/hls" 2>/dev/null; then umount "$DATA_DIR/hls" 2>/dev/null || umount -l "$DATA_DIR/hls" 2>/dev/null || true; fi
    sed -i "\#[[:space:]]$DATA_DIR/hls[[:space:]]#d" /etc/fstab 2>/dev/null || true
    rm -rf /etc/iptv-panel /var/log/iptv-panel-update.log
    # certificats Let's Encrypt du panel : conservés (certbot delete --cert-name <domaine> pour les retirer)
    [[ -f "$APP_DIR/backend/.env" ]] && cp "$APP_DIR/backend/.env" "/root/iptv-panel.env.bak" 2>/dev/null && c_info "copie du .env conservée : /root/iptv-panel.env.bak"
    rm -rf "$APP_DIR"
    if [[ "${PURGE:-0}" == 1 ]]; then
      rm -rf "$DATA_DIR"
      if command -v psql >/dev/null 2>&1 && id postgres >/dev/null 2>&1; then
        su - postgres -c "psql -qc \"DROP DATABASE IF EXISTS iptv;\"" >/dev/null 2>&1 || true
        su - postgres -c "psql -qc \"DROP ROLE IF EXISTS iptv;\"" >/dev/null 2>&1 || true
        c_ok "Base 'iptv' et rôle supprimés"
      fi
      if command -v redis-cli >/dev/null 2>&1; then pw=$(grep -E '^requirepass' /etc/redis/redis.conf 2>/dev/null | awk '{print $2}'); redis-cli ${pw:+-a "$pw"} --no-auth-warning FLUSHALL >/dev/null 2>&1 || true; fi
      userdel "$APP_USER" >/dev/null 2>&1 || true
      c_ok "Données, base et utilisateur système supprimés"
    else
      c_info "Conservés : $DATA_DIR (données), la base PostgreSQL 'iptv', l'utilisateur système '$APP_USER'. Pour tout effacer : sudo bash install.sh --uninstall --purge"
    fi
    c_ok "Panel désinstallé. Paquets système (nginx, PostgreSQL, Redis, FFmpeg, Node) laissés en place : apt-get remove si vous n'en avez plus besoin."
    ;;
esac
