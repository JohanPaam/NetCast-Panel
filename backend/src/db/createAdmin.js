// Crée (ou réinitialise) le superadmin : node src/db/createAdmin.js <username> <password> [--fresh] [--lang xx]
//   --fresh            : installation neuve → le compte devra changer son mot de passe (must_change_password)
//                        et l'assistant de première installation sera lancé (setup_done=false).
//                        N'a d'effet que si le compte est créé (pas sur une simple réinitialisation de mot de passe),
//                        afin qu'un --restore / --reset-admin ne relance jamais l'assistant.
//   --lang xx          : langue du panel (setting panel_language) : fr, en, es, it, de, ar, nl.
//   Variables d'env équivalentes : FRESH_INSTALL=1, PANEL_LANG=xx
import { pool } from './pool.js';
import { hashPassword } from '../lib/crypto.js';

const LANGS = ['fr', 'en', 'es', 'it', 'de', 'ar', 'nl'];
const args = process.argv.slice(2);
const pos = [];
let fresh = process.env.FRESH_INSTALL === '1' || process.env.FRESH_INSTALL === 'true';
let lang = process.env.PANEL_LANG || '';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--fresh') fresh = true;
  else if (args[i] === '--lang') lang = args[++i] || '';
  else if (args[i].startsWith('--lang=')) lang = args[i].slice(7);
  else pos.push(args[i]);
}
const [username = 'admin', password] = pos;
if (!password) { console.error('Usage: createAdmin.js <username> <password> [--fresh] [--lang xx]'); process.exit(1); }
lang = String(lang || '').trim().toLowerCase().slice(0, 2);
if (lang && !LANGS.includes(lang)) { console.warn(`[admin] langue '${lang}' inconnue (${LANGS.join(', ')}) → en`); lang = 'en'; }

const hash = await hashPassword(password);
// xmax = 0 ⇔ ligne insérée (et non mise à jour par ON CONFLICT)
const { rows } = await pool.query(
  `INSERT INTO users (username, password_hash, role, credits, must_change_password)
   VALUES ($1, $2, 'superadmin', 999999, $3)
   ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'superadmin', status = 'active',
     must_change_password = CASE WHEN $3 THEN users.must_change_password ELSE false END
   RETURNING (xmax = 0) AS inserted`,
  [username, hash, fresh],
);
const inserted = !!rows[0]?.inserted;
if (fresh && inserted) {
  await pool.query(`INSERT INTO settings (key, value) VALUES ('setup_done', 'false') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
  console.log(`[admin] installation neuve : l'assistant de première installation sera lancé à la première connexion`);
}
if (lang) {
  await pool.query(`INSERT INTO settings (key, value) VALUES ('panel_language', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(lang)]);
  console.log(`[admin] langue du panel : ${lang}`);
}
console.log(`[admin] superadmin '${username}' ${inserted ? 'créé' : 'mis à jour'}`);
process.exit(0);
