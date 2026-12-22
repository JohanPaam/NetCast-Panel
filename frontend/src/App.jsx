import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth.jsx';
import { ToastProvider, Spinner } from './components/ui.jsx';
import Layout from './components/Layout.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import Login from './pages/Login.jsx';
import Setup from './pages/Setup.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Versions from './pages/Versions.jsx';
import Streams from './pages/Streams.jsx';
import Categories from './pages/Categories.jsx';
import Lines from './pages/Lines.jsx';
import { Movies, Series, Episodes } from './pages/Vod.jsx';
import Tickets from './pages/Tickets.jsx';
import Requests from './pages/Requests.jsx';
import VodInbox from './pages/VodInbox.jsx';
import Ads from './pages/Ads.jsx';
import Monitors from './pages/Monitors.jsx';
import SiteBuilder from './pages/SiteBuilder.jsx';
import LandingBuilder from './pages/LandingBuilder.jsx';
import Import from './pages/Import.jsx';
import Epg from './pages/Epg.jsx';
import { Bouquets, Packages } from './pages/Bouquets.jsx';
import Servers from './pages/Servers.jsx';
import Capacity from './pages/Capacity.jsx';
import Events from './pages/Events.jsx';
import Restream from './pages/Restream.jsx';
import Groups from './pages/Groups.jsx';
import LoadBalancing from './pages/LoadBalancing.jsx';
import AccessCodes from './pages/AccessCodes.jsx';
import Processes from './pages/Processes.jsx';
import Recordings from './pages/Recordings.jsx';
import Checker from './pages/Checker.jsx';
import Users from './pages/Users.jsx';
import { Connections, Security, Settings, Profile } from './pages/System.jsx';
import Audience from './pages/Audience.jsx';
import AudienceOverview from './pages/audience/Overview.jsx';
import AudienceChannels from './pages/audience/Channels.jsx';
import AudienceVod from './pages/audience/Vod.jsx';
import AudienceLines from './pages/audience/LinesStats.jsx';
import AudienceLive from './pages/audience/Live.jsx';
import AudienceRequests from './pages/audience/RequestsStats.jsx';
import AudienceWrapped from './pages/audience/Wrapped.jsx';
import Domains from './pages/Domains.jsx';
import Services from './pages/Services.jsx';
import MailSettings from './pages/MailSettings.jsx';
import Providers from './pages/Providers.jsx';
import Logs from './pages/Logs.jsx';
import Migration from './pages/Migration.jsx';

function Guard({ role, perm, children }) {
  const { user, loading, hasRole, hasPerm } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="min-h-screen flex items-center justify-center"><Spinner /></div>;
  if (!user) return <Navigate to="/login" replace />;
  if (user.totp_required && !user.totp_enabled && loc.pathname !== '/profile') return <Navigate to="/profile?setup2fa=1" replace />;
  // perm : permission granulaire (avec ou sans rôle minimum) — ex. un revendeur autorisé à voir les flux, ou un admin privé des logs
  if (role && !hasRole(role)) return <Navigate to="/" replace />;
  if (perm && !hasPerm(...[].concat(perm))) return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  return (
    <ErrorBoundary>
    <ToastProvider>
      <AuthProvider>
        <BrowserRouter basename={window.__BASE__ && window.__BASE__ !== '/' ? window.__BASE__ : undefined}>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/setup" element={<Guard role="superadmin"><Setup /></Guard>} />
            <Route element={<Guard><Layout /></Guard>}>
              <Route index element={<Dashboard />} />
              <Route path="lines" element={<Lines key="m3u" kind="m3u" />} />
              <Route path="mac" element={<Lines key="mac" kind="mac" />} />
              <Route path="enigma2" element={<Lines key="enigma2" kind="enigma2" />} />
              <Route path="users" element={<Users key="all" />} />
              <Route path="admins" element={<Guard role="admin"><Users key="staff" staff /></Guard>} />
              <Route path="groups" element={<Guard role="admin"><Groups /></Guard>} />
              <Route path="profile" element={<Profile />} />
              <Route path="streams" element={<Guard perm="streams_view"><Streams /></Guard>} />
              <Route path="categories" element={<Guard perm={["categories_manage", "streams_view", "vod_view"]}><Categories /></Guard>} />
              <Route path="movies" element={<Guard perm="vod_view"><Movies /></Guard>} />
              <Route path="series" element={<Guard perm="vod_view"><Series /></Guard>} />
              <Route path="episodes" element={<Guard perm="vod_view"><Episodes /></Guard>} />
              <Route path="radios" element={<Guard perm="streams_view"><Streams radio /></Guard>} />
              <Route path="vod-inbox" element={<Guard role="admin" perm="vod_import"><VodInbox /></Guard>} />
              <Route path="ads" element={<Guard role="admin"><Ads /></Guard>} />
              <Route path="monitors" element={<Guard perm="monitors_manage"><Monitors /></Guard>} />
              <Route path="site-builder" element={<Guard role="admin"><SiteBuilder /></Guard>} />
              <Route path="landing-builder" element={<Guard role="admin"><LandingBuilder /></Guard>} />
              <Route path="tickets" element={<Tickets />} />
              <Route path="requests" element={<Requests />} />
              <Route path="audience" element={<Audience />}>
                <Route index element={<AudienceOverview />} />
                <Route path="channels" element={<AudienceChannels />} />
                <Route path="vod" element={<AudienceVod />} />
                <Route path="lines" element={<AudienceLines />} />
                <Route path="live" element={<AudienceLive />} />
                <Route path="requests" element={<AudienceRequests />} />
                <Route path="wrapped" element={<AudienceWrapped />} />
              </Route>
              <Route path="domains" element={<Domains />} />
              <Route path="services" element={<Services />} />
              <Route path="mail-settings" element={<MailSettings />} />
              <Route path="providers" element={<Providers />} />
              <Route path="import" element={<Guard role="admin" perm="vod_import"><Import /></Guard>} />
              <Route path="epg" element={<Guard perm="epg_manage"><Epg /></Guard>} />
              <Route path="bouquets" element={<Guard perm="bouquets_manage"><Bouquets /></Guard>} />
              <Route path="packages" element={<Guard role="admin" perm="bouquets_manage"><Packages /></Guard>} />
              <Route path="servers" element={<Guard perm="servers_manage"><Servers /></Guard>} />
              <Route path="capacity" element={<Guard perm="servers_manage"><Capacity /></Guard>} />
              <Route path="events" element={<Guard perm="servers_manage"><Events /></Guard>} />
              <Route path="connections" element={<Guard role="admin"><Connections /></Guard>} />
              <Route path="security" element={<Guard role="admin"><Security /></Guard>} />
              <Route path="restream" element={<Guard role="admin"><Restream key="rs" /></Guard>} />
              <Route path="vod-theft" element={<Guard role="admin"><Restream key="vod" vod /></Guard>} />
              <Route path="access-codes" element={<Guard role="superadmin"><AccessCodes /></Guard>} />
              <Route path="load-balancing" element={<Guard role="admin" perm="servers_manage"><LoadBalancing /></Guard>} />
              <Route path="checker" element={<Guard role="admin"><Checker /></Guard>} />
              <Route path="recordings" element={<Guard role="admin" perm="vod_view"><Recordings /></Guard>} />
              <Route path="processes" element={<Guard role="admin" perm="servers_manage"><Processes /></Guard>} />
              <Route path="logs" element={<Guard perm="logs_view"><Logs /></Guard>} />
              <Route path="migration" element={<Guard role="superadmin"><Migration /></Guard>} />
              <Route path="versions" element={<Guard role="superadmin"><Versions /></Guard>} />
              <Route path="settings" element={<Guard role="superadmin"><Settings key="all" /></Guard>} />
              <Route path="transcode-profiles" element={<Guard role="superadmin"><Settings key="profiles" only="profiles" /></Guard>} />
              <Route path="backups" element={<Guard role="superadmin"><Settings key="backup" only="backup" /></Guard>} />
              <Route path="log-settings" element={<Guard role="superadmin"><Settings key="logs" only="logs" /></Guard>} />
              <Route path="client-settings" element={<Guard role="superadmin"><Settings key="client" only="client" /></Guard>} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ToastProvider>
    </ErrorBoundary>
  );
}
