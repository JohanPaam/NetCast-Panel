// Adresse PostgreSQL pour pg_dump / psql (3.18.0) : le mot de passe passe par l'environnement du processus (PGPASSWORD),
// jamais par ses arguments — les arguments sont lisibles par tous dans la liste des processus.
export function pgConn(connectionString) {
  try {
    const u = new URL(connectionString);
    const password = decodeURIComponent(u.password);
    if (!password) return { dbname: connectionString, env: {} };
    u.password = '';
    return { dbname: u.toString(), env: { PGPASSWORD: password } };
  } catch { return { dbname: connectionString, env: {} }; }
}
