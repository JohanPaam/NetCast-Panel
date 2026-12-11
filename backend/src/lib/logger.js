// Journal système persistant (table system_logs) + diffusion temps réel via Redis pub/sub
import { query } from '../db/pool.js';
import { redis } from './redis.js';

export async function sysLog(source, message, { level = 'info', meta = {} } = {}) {
  message = String(message).replace(/([?&](?:token|password|pass|key)=)[^&\s'"]+/gi, '$1***'); // jamais de jeton ni de mot de passe de lien dans les journaux (3.12.1)
  try {
    const { rows } = await query(
      `INSERT INTO system_logs (level, source, message, meta) VALUES ($1,$2,$3,$4) RETURNING id, created_at`,
      [level, source, message, JSON.stringify(meta)],
    );
    redis.publish('logs', JSON.stringify({ id: rows[0].id, level, source, message, meta, created_at: rows[0].created_at })).catch(() => {});
  } catch (e) {
    console.error('[syslog]', e.message);
  }
}

export async function audit(req, action, targetType, targetId, details = {}) {
  try {
    await query(
      `INSERT INTO audit_logs (user_id, action, target_type, target_id, details, ip) VALUES ($1,$2,$3,$4,$5,$6)`,
      [req.user?.id ?? null, action, targetType, targetId ?? null, JSON.stringify(details), req.ip],
    );
  } catch (e) {
    console.error('[audit]', e.message);
  }
}
