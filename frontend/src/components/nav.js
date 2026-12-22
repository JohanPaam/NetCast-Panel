// Menu du panel (3.0) : groupes repliables, sous-menus. Utilisé par la barre latérale et par le menu horizontal (thème Horizon).
// Entrée : { to, label, icon, role?, maxRole?, perm?, badge? } ; sous-menu : { label, icon, items: [...] }.
import { t } from '../lib/i18n.js';
import { ListChecks, Globe, Network, Mail, Sparkles, LayoutDashboard, Tv, FolderTree, DatabaseZap, Film, Clapperboard, CalendarDays, Layers, Users, Server, Shield, Settings, ScrollText, Package, Upload, UserCircle, Radio, RadioTower, ListVideo, Inbox, MessageSquare, Satellite, ClipboardList, Megaphone, Activity, LayoutTemplate, ListOrdered, Ban, Video, HardDrive, Tablet, Library, Wrench, FileText, LogIn, AlertTriangle, History, FolderSearch, BookOpen, Cpu, Radar, Coins, Trophy, Bug, ShieldCheck, UsersRound, Gauge, KeyRound, SlidersHorizontal, Scale, DatabaseBackup } from 'lucide-react';

export const NAV = [
  { label: t('Dashboard'), icon: LayoutDashboard, items: [
    { to: '/', label: t('Dashboard'), icon: LayoutDashboard, role: 'subreseller' },
    { to: '/connections', label: t('Live Connections'), icon: Radio, role: 'admin' },
    { to: '/tickets', label: t('Tickets'), icon: MessageSquare, role: 'subreseller', badge: 'tickets' },
    { to: '/audience', label: t('Audience'), icon: Sparkles, role: 'subreseller' },
  ] },
  { label: t('Gestion'), icon: Users, items: [
    { to: '/lines', label: t('Lines'), icon: Users, role: 'subreseller' },
    { to: '/users', label: t('Utilisateurs'), icon: UserCircle, role: 'subreseller' },
    { to: '/mac', label: t('MAG Devices'), icon: Tablet, role: 'subreseller' },
    { to: '/enigma2', label: t('Enigma2 Devices'), icon: HardDrive, role: 'subreseller' },
    { to: '/packages', label: t('Packages'), icon: Package, role: 'admin', perm: 'bouquets_manage' },
  ] },
  { label: t('Contenu'), icon: Tv, items: [
    { to: '/streams', label: t('Live Streams'), icon: Tv, perm: 'streams_view' },
    { to: '/radios', label: t('Radios'), icon: RadioTower, perm: 'streams_view' },
    { to: '/movies', label: t('Films'), icon: Film, perm: 'vod_view' },
    { to: '/series', label: t('Séries'), icon: Clapperboard, perm: 'vod_view' },
    { to: '/episodes', label: t('Épisodes'), icon: ListVideo, perm: 'vod_view' },
    { to: '/ads', label: t('Pubs'), icon: Megaphone, role: 'admin' },
    { to: '/recordings', label: t('Recordings'), icon: Video, role: 'admin', perm: 'vod_view' },
    { to: '/providers', label: t('Stream Providers'), icon: Satellite, role: 'admin' },
    { to: '/checker', label: t('IPTV Checker'), icon: ListChecks, role: 'admin' },
  ] },
  { label: t('Catalogue'), icon: Library, items: [
    { to: '/bouquets', label: t('Bouquets'), icon: Layers, perm: 'bouquets_manage' },
    { to: '/categories', label: t('Catégories'), icon: FolderTree, perm: ['categories_manage', 'streams_view', 'vod_view'] },
    { to: '/streams?reorder=1', label: t('Ordre des chaînes'), icon: ListOrdered, perm: 'streams_bulk' },
    { to: '/epg?tab=sources', label: t('Sources EPG'), icon: CalendarDays, perm: 'epg_manage' },
    { to: '/epg', label: t('Guide TV'), icon: BookOpen, perm: 'epg_manage' },
    { label: t('Import'), icon: Upload, items: [
      { to: '/vod-inbox', label: t('Boîte VOD'), icon: Inbox, role: 'admin', perm: 'vod_import', badge: 'inbox' },
      { to: '/import', label: t('Import massif'), icon: Upload, role: 'admin', perm: 'vod_import' },
    ] },
  ] },
  { label: t('Espace client'), icon: LayoutTemplate, items: [
    { to: '/requests', label: t('Demandes'), icon: ClipboardList, role: 'subreseller', badge: 'requests' },
    { to: '/site-builder', label: t('Site client (builder)'), icon: LayoutTemplate, role: 'admin' },
    { to: '/client-settings', label: t('Paramètres'), icon: Settings, role: 'superadmin' },
  ] },
  { label: t('Infrastructure'), icon: Server, items: [
    { to: '/servers', label: t('Serveurs'), icon: Server, perm: 'servers_manage' },
    { to: '/capacity', label: t('Capacité'), icon: Gauge, perm: 'servers_manage' },
    { to: '/events', label: t('Événements'), icon: CalendarDays, perm: 'servers_manage' },
    { to: '/load-balancing', label: t('Load Balancing'), icon: Scale, role: 'admin', perm: 'servers_manage' },
    { to: '/processes', label: t('Process Monitor'), icon: Cpu, role: 'admin', perm: 'servers_manage' },
    { to: '/transcode-profiles', label: t('Transcode Profiles'), icon: SlidersHorizontal, role: 'superadmin' },
  ] },
  { label: t('Sécurité & accès'), icon: Shield, items: [
    { to: '/admins', label: t('Admins & Resellers'), icon: ShieldCheck, role: 'admin' },
    { to: '/groups', label: t('Groups & Permissions'), icon: UsersRound, role: 'admin' },
    { to: '/access-codes', label: t('Access Codes'), icon: KeyRound, role: 'superadmin' },
    { to: '/security', label: t('Règles de sécurité'), icon: Shield, role: 'admin' },
    { label: t('Bloqué'), icon: Ban, items: [
      { to: '/security?tab=blocked-ips', label: t('IP'), icon: Ban, role: 'admin' },
      { to: '/security?tab=blocked-isps', label: t('ASN / ISP'), icon: Network, role: 'admin' },
      { to: '/security?tab=blocked-uas', label: t('User Agents'), icon: Tablet, role: 'admin' },
    ] },
  ] },
  { label: t('Anti-abus'), icon: Radar, items: [
    { to: '/restream', label: t('Restream Detection'), icon: Radar, role: 'admin' },
    { to: '/vod-theft', label: t('VOD Theft'), icon: Film, role: 'admin' },
  ] },
  { label: t('Logs'), icon: ScrollText, items: [
    { to: '/logs?kind=changes', label: t('Activity Logs'), icon: History, perm: 'logs_view' },
    { to: '/logs?kind=activity', label: t('Client Logs'), icon: FileText, perm: 'logs_view' },
    { to: '/logs?kind=panel', label: t('Login Logs'), icon: LogIn, perm: 'logs_view' },
    { to: '/logs?kind=errors', label: t('Stream Errors'), icon: AlertTriangle, perm: 'logs_view' },
    { to: '/logs?kind=imports', label: t('Watch Folder Logs'), icon: FolderSearch, perm: 'logs_view' },
    { to: '/logs?kind=credits', label: t('Credit Logs'), icon: Coins, perm: 'logs_view' },
    { to: '/logs?kind=reseller', label: t('Reseller Logs'), icon: UserCircle, perm: 'logs_view' },
    { to: '/logs?kind=mag', label: t('MAG Events'), icon: Tablet, perm: 'logs_view' },
    { to: '/logs?kind=rank', label: t('Stream Rank'), icon: Trophy, perm: 'logs_view' },
    { to: '/logs?kind=engine', label: t('Engine Errors'), icon: Bug, perm: 'logs_view' },
    { to: '/logs', label: t('System Logs'), icon: ScrollText, perm: 'logs_view' },
    { to: '/log-settings', label: t('Logs & rétention'), icon: Settings, role: 'superadmin' },
  ] },
  { label: t('Système'), icon: Wrench, items: [
    { to: '/settings', label: t('Paramètres généraux'), icon: Settings, role: 'superadmin' },
    { to: '/backups', label: t('Sauvegardes'), icon: DatabaseBackup, role: 'superadmin' },
    { to: '/versions', label: t('Versions'), icon: Upload, role: 'superadmin' },
    { to: '/landing-builder', label: t('Page d\'accueil'), icon: Globe, role: 'admin' },
    { to: '/migration', label: t('Import XUI'), icon: DatabaseZap, role: 'superadmin' },
    { to: '/monitors', label: t('Status des services'), icon: Activity, perm: 'monitors_manage' },
    { to: '/domains', label: t('Domaines'), icon: Globe, role: 'subreseller', badge: 'domains' },
    { to: '/services', label: t('Services'), icon: Network, role: 'admin' },
    { to: '/mail-settings', label: t('E-mails & intégrations'), icon: Mail, role: 'subreseller', maxRole: 'reseller' },
  ] },
];

const leaves = (items) => items.flatMap((i) => (i.items ? leaves(i.items) : [i]));
const ALL = leaves(NAV);
const split = (to) => { const [p, q = ''] = to.split('?'); return [p, q]; };
/** Entrée active : même chemin ; une entrée avec paramètre (?tab=x) l'emporte sur l'entrée « nue » du même chemin */
export function isActive(item, loc) {
  const [p, q] = split(item.to); if (loc.pathname !== p) return false;
  const has = (qq) => { const [k, v] = qq.split('='); return new URLSearchParams(loc.search).get(k) === v; };
  if (q) return has(q);
  return !ALL.some((o) => { const [op, oq] = split(o.to); return op === p && oq && has(oq); });
}
/** Filtre selon rôle / permissions ; les groupes et sous-menus vides disparaissent */
export function visibleNav({ hasRole, hasPerm }, items = NAV) {
  return items.map((i) => (i.items ? { ...i, items: visibleNav({ hasRole, hasPerm }, i.items) } : i))
    .filter((i) => (i.items ? i.items.length > 0 : (i.role ? hasRole(i.role) : true) && (i.perm ? hasPerm(...[].concat(i.perm)) : true) && (!i.maxRole || !hasRole('admin'))));
}
export const groupHasActive = (g, loc) => leaves(g.items).some((i) => isActive(i, loc));
export const groupBadge = (g, badges) => leaves(g.items).reduce((a, i) => a + (i.badge ? Number(badges[i.badge]) || 0 : 0), 0);
