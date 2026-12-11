import pg from 'pg';
import { config } from '../config.js';

// Numeric -> JS number (NUMERIC(12,2) crédits, BIGINT compteurs)
pg.types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export const pool = new pg.Pool({
  connectionString: config.db.connectionString,
  max: config.db.max,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000, // ne jamais attendre indéfiniment une connexion (migrations, base saturée)
});

pool.on('error', (err) => console.error('[pg] idle client error', err));

/** Requête simple : query('SELECT ... WHERE id=$1', [id]) */
export const query = (text, params) => pool.query(text, params);

/** Retourne la première ligne ou null */
export async function one(text, params) {
  const { rows } = await pool.query(text, params);
  return rows[0] ?? null;
}

/** Retourne toutes les lignes */
export async function many(text, params) {
  const { rows } = await pool.query(text, params);
  return rows;
}

/** Transaction : await tx(async (client) => { ... }) */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Construit un UPDATE dynamique à partir d'un objet de champs autorisés.
 * buildUpdate('lines', {max_connections: 2}, ['max_connections'], 12)
 */
export function buildUpdate(table, data, allowed, id) {
  const sets = [];
  const params = [];
  for (const k of allowed) {
    if (data[k] !== undefined) {
      params.push(data[k]);
      sets.push(`${k} = $${params.length}`);
    }
  }
  if (!sets.length) return null;
  params.push(id);
  return { text: `UPDATE ${table} SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`, params };
}
