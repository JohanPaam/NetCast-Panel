// Onglet piloté par l'adresse (?tab=…, ?kind=…) : le menu peut ouvrir une page directement sur un onglet.
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
export function useUrlParam(key, set, def) {
  const { search, key: navKey } = useLocation();
  useEffect(() => { const v = new URLSearchParams(search).get(key); if (v != null) set(v); else if (def !== undefined) set(def); }, [search, navKey]);
}
