import express from 'express';
import pool from '../db/connection';
import { authMiddleware, AuthRequest, requireRole } from '../middleware/auth';

const router = express.Router();
const operators = requireRole(['validator', 'admin']);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
router.param('id', (_req, res, next, id) => {
  if (uuid.test(id)) return next();
  res.status(400).json({ error: 'Identifiant de lieu invalide.' });
});

function validCoordinates(lat: unknown, lon: unknown) {
  return typeof lat === 'number' && typeof lon === 'number' &&
    Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

router.get('/nearby', async (req, res) => {
  const { lat, lon } = req.query;
  if (typeof lat !== 'string' || !lat.trim() || typeof lon !== 'string' || !lon.trim() ||
      !validCoordinates(Number(lat), Number(lon))) {
    return res.status(400).json({ error: 'Position invalide.' });
  }
  const result = await pool.query(
    `SELECT id, name, address, status, earth_distance(ll_to_earth(latitude, longitude),
      ll_to_earth($1,$2)) AS meters FROM establishments
     WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND status <> 'closed'
       AND earth_box(ll_to_earth($1,$2), 300) @> ll_to_earth(latitude, longitude)
       AND earth_distance(ll_to_earth(latitude, longitude), ll_to_earth($1,$2)) <= 300
     ORDER BY meters, name LIMIT 30`, [lat, lon]);
  res.json(result.rows);
});

router.post('/venues', authMiddleware, async (req, res) => {
  const { name, address, city, country, latitude, longitude } = req.body ?? {};
  if (![name, address, city, country].every(x => typeof x === 'string' && x.trim() && x.length <= 250) ||
      country.length > 100 || !validCoordinates(latitude, longitude)) {
    return res.status(400).json({ error: 'Nom, adresse, ville, pays et position sont requis.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize proposals for one city so repeated scans also find pending venues.
    await client.query('SELECT pg_advisory_xact_lock(hashtext(lower($1)),hashtext(lower($2)))',
      [city.trim(), country.trim()]);
    let cityRow = (await client.query('SELECT id FROM cities WHERE lower(name)=lower($1) AND lower(country)=lower($2) ORDER BY id LIMIT 1',
      [city.trim(), country.trim()])).rows[0];
    if (!cityRow) {
      cityRow = (await client.query('INSERT INTO cities(name,country) VALUES ($1,$2) RETURNING id',
        [city.trim(),country.trim()])).rows[0];
    }
    const existing = await client.query(`SELECT id FROM establishments WHERE status <> 'closed'
      AND lower(trim(name))=lower($1) AND ((city_id=$2 AND lower(trim(address))=lower($3))
      OR earth_distance(ll_to_earth(latitude,longitude),ll_to_earth($4,$5))<=50)
      ORDER BY id LIMIT 1`, [name.trim(),cityRow.id,address.trim(),latitude,longitude]);
    const venue = existing.rows[0] ?? (await client.query(
      `INSERT INTO establishments(city_id,name,address,latitude,longitude,status)
       VALUES ($1,$2,$3,$4,$5,'pending_validation') RETURNING id`,
      [cityRow.id,name.trim(),address.trim(),latitude,longitude])).rows[0];
    await client.query('COMMIT');
    res.status(existing.rowCount ? 200 : 201).json(venue);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

router.get('/pending', authMiddleware, operators, async (_req, res) => {
  const result = await pool.query(`SELECT e.id,e.name,e.address,c.name AS city FROM establishments e
    JOIN cities c ON c.id=e.city_id WHERE status='pending_validation' ORDER BY e.created_at`);
  res.json(result.rows);
});

router.get('/:id/duty', async (req, res) => {
  const result = await pool.query(`SELECT CASE WHEN e.status='validated' AND d.available_until>now()
    THEN d.available_until END AS until FROM establishments e
    LEFT JOIN venue_duties d ON d.establishment_id=e.id WHERE e.id=$1`, [req.params.id]);
  res.set('Cache-Control','no-store');
  if (!result.rowCount) return res.sendStatus(404);
  res.json(result.rows[0]);
});

router.get('/:id/assignment', authMiddleware, async (req: AuthRequest, res) => {
  const result = await pool.query('SELECT 1 FROM venue_duties WHERE establishment_id=$1 AND responsible_id=$2',
    [req.params.id, req.user!.id]);
  res.set('Cache-Control','no-store').json({ assigned: Boolean(result.rowCount) });
});

router.put('/:id/assignment', authMiddleware, operators, async (req, res) => {
  const username = req.body?.username;
  if (typeof username !== 'string' || !username.trim()) return res.sendStatus(400);
  const result = await pool.query(`WITH confirmed AS (
    UPDATE establishments SET status='validated' WHERE id=$1 AND status <> 'closed'
      AND EXISTS (SELECT 1 FROM users WHERE username=$2) RETURNING id
    ) INSERT INTO venue_duties(establishment_id,responsible_id)
    SELECT confirmed.id,u.id FROM confirmed JOIN users u ON u.username=$2
    ON CONFLICT(establishment_id) DO UPDATE SET responsible_id=EXCLUDED.responsible_id,
      available_until=CASE WHEN venue_duties.responsible_id=EXCLUDED.responsible_id THEN venue_duties.available_until END
    RETURNING establishment_id`, [req.params.id, username.trim()]);
  if (!result.rowCount) return res.status(404).json({ error: 'Lieu fermé, lieu inconnu ou pseudo introuvable.' });
  res.sendStatus(204);
});

router.put('/:id/duty', authMiddleware, async (req: AuthRequest, res) => {
  const { minutes } = req.body ?? {};
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 720) return res.sendStatus(400);
  const result = await pool.query(`UPDATE venue_duties d SET available_until=
    CASE WHEN $3::int>0 THEN now()+$3::int*interval '1 minute' END
    FROM establishments e WHERE d.establishment_id=e.id AND e.id=$1
    AND d.responsible_id=$2 AND (e.status='validated' OR $3::int=0)
    RETURNING available_until AS until`, [req.params.id, req.user!.id, minutes]);
  if (!result.rowCount) return res.sendStatus(403);
  res.json(result.rows[0]);
});
export default router;
