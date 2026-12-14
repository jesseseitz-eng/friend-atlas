const useMemoryDb = process.env.USE_IN_MEMORY_DB === 'true';
const JTERM_CODE = (process.env.JTERM_ATLAS_CODE || 'CBSJ27').toUpperCase();
let Pool;
if (useMemoryDb) {
  const { newDb } = require('pg-mem');
  const memoryDb = newDb({ autoCreateForeignKeyIndices: true });
  ({ Pool } = memoryDb.adapters.createPg());
} else {
  ({ Pool } = require('pg'));
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

pool.on('error', (err) => console.error('Database pool error:', err));

async function initialize() {
  const client = await pool.connect();
  try {
    if (useMemoryDb) {
      await client.query(`
        CREATE TABLE IF NOT EXISTS users (
          id VARCHAR(255) PRIMARY KEY, email VARCHAR(255) UNIQUE NOT NULL,
          name VARCHAR(255) NOT NULL, profile_picture VARCHAR(500),
          created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS atlases (
          id SERIAL PRIMARY KEY, code VARCHAR(6) UNIQUE NOT NULL,
          owner_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          owner_name VARCHAR(255) NOT NULL, map_name VARCHAR(120),
          contributions_locked BOOLEAN NOT NULL DEFAULT false,
          contribution_token_hash VARCHAR(64), owner_contact VARCHAR(255),
          connection_guidance VARCHAR(255), created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS friends (
          id SERIAL PRIMARY KEY, atlas_id INTEGER NOT NULL REFERENCES atlases(id) ON DELETE CASCADE,
          user_id VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL, session_id VARCHAR(64),
          name VARCHAR(100) NOT NULL, city VARCHAR(255) NOT NULL, country VARCHAR(100),
          lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, note VARCHAR(500),
          color VARCHAR(7), referred_by VARCHAR(100), pin_type VARCHAR(20) DEFAULT 'current',
          jterm_trip VARCHAR(100), jterm_meet BOOLEAN, jterm_tips BOOLEAN,
          jterm_courses TEXT, jterm_groups TEXT,
          added_by_owner BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS recommendations (
          id SERIAL PRIMARY KEY, friend_id INTEGER NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
          category VARCHAR(30) NOT NULL, name VARCHAR(160) NOT NULL, note VARCHAR(500),
          url VARCHAR(500), sort_order INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS jterm_private_recs (
          id SERIAL PRIMARY KEY, atlas_id INTEGER NOT NULL REFERENCES atlases(id) ON DELETE CASCADE,
          friend_id INTEGER REFERENCES friends(id) ON DELETE CASCADE, session_id VARCHAR(64),
          name VARCHAR(100) NOT NULL, place VARCHAR(255) NOT NULL, notes TEXT NOT NULL,
          other_notes TEXT, created_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);
      return;
    }
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(255) PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        name VARCHAR(255) NOT NULL,
        profile_picture VARCHAR(500),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS atlases (
        id SERIAL PRIMARY KEY,
        code VARCHAR(6) UNIQUE NOT NULL,
        owner_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        owner_name VARCHAR(255) NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS friends (
        id SERIAL PRIMARY KEY,
        atlas_id INTEGER NOT NULL REFERENCES atlases(id) ON DELETE CASCADE,
        user_id VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
        session_id VARCHAR(64),
        name VARCHAR(100) NOT NULL,
        city VARCHAR(255) NOT NULL,
        country VARCHAR(100),
        lat DECIMAL(10, 7) NOT NULL,
        lng DECIMAL(10, 7) NOT NULL,
        note VARCHAR(500),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(atlas_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_atlases_code ON atlases(code);
      CREATE INDEX IF NOT EXISTS idx_atlases_owner ON atlases(owner_id);
      CREATE INDEX IF NOT EXISTS idx_friends_atlas ON friends(atlas_id);
      CREATE INDEX IF NOT EXISTS idx_friends_session ON friends(session_id);

      -- Add session_id column if it doesn't exist (migration for existing DBs)
      DO $$ BEGIN
        ALTER TABLE friends ADD COLUMN IF NOT EXISTS session_id VARCHAR(64);
      EXCEPTION WHEN others THEN NULL;
      END $$;

      -- Add color column for custom pin colors
      DO $$ BEGIN
        ALTER TABLE friends ADD COLUMN IF NOT EXISTS color VARCHAR(7);
      EXCEPTION WHEN others THEN NULL;
      END $$;

      -- Add referred_by column for invite attribution
      DO $$ BEGIN
        ALTER TABLE friends ADD COLUMN IF NOT EXISTS referred_by VARCHAR(100);
      EXCEPTION WHEN others THEN NULL;
      END $$;

      -- Add map_name column so the atlas itself can have a label distinct from owner_name
      DO $$ BEGIN
        ALTER TABLE atlases ADD COLUMN IF NOT EXISTS map_name VARCHAR(120);
      EXCEPTION WHEN others THEN NULL;
      END $$;

      -- Owner moderation and separate contribution-link controls. Existing
      -- atlases keep working until their owner rotates an invitation.
      DO $$ BEGIN
        ALTER TABLE atlases ADD COLUMN IF NOT EXISTS contributions_locked BOOLEAN NOT NULL DEFAULT false;
        ALTER TABLE atlases ADD COLUMN IF NOT EXISTS contribution_token_hash VARCHAR(64);
        ALTER TABLE atlases ADD COLUMN IF NOT EXISTS owner_contact VARCHAR(255);
        ALTER TABLE atlases ADD COLUMN IF NOT EXISTS connection_guidance VARCHAR(255);
      EXCEPTION WHEN others THEN NULL;
      END $$;

      -- Add pin_type so a single person can have multiple pins (home, current, etc.)
      DO $$ BEGIN
        ALTER TABLE friends ADD COLUMN IF NOT EXISTS pin_type VARCHAR(20) DEFAULT 'current';
      EXCEPTION WHEN others THEN NULL;
      END $$;

      -- Track owner-added pins (seeded by atlas creator on someone's behalf)
      DO $$ BEGIN
        ALTER TABLE friends ADD COLUMN IF NOT EXISTS added_by_owner BOOLEAN DEFAULT false;
      EXCEPTION WHEN others THEN NULL;
      END $$;

      -- Older pins have no recorded contact preferences. Never infer consent.
      ALTER TABLE friends ADD COLUMN IF NOT EXISTS jterm_trip VARCHAR(100);
      ALTER TABLE friends ADD COLUMN IF NOT EXISTS jterm_meet BOOLEAN;
      ALTER TABLE friends ADD COLUMN IF NOT EXISTS jterm_tips BOOLEAN;
      ALTER TABLE friends ADD COLUMN IF NOT EXISTS jterm_courses TEXT;
      ALTER TABLE friends ADD COLUMN IF NOT EXISTS jterm_groups TEXT;

      -- Drop the old unique constraint that limited 1 pin per (atlas, user) — now multiple pins per person are allowed
      DO $$ BEGIN
        ALTER TABLE friends DROP CONSTRAINT IF EXISTS friends_atlas_id_user_id_key;
      EXCEPTION WHEN others THEN NULL;
      END $$;

      -- Recommendations table — each pin can have a list of restaurant/bar/activity picks
      CREATE TABLE IF NOT EXISTS recommendations (
        id SERIAL PRIMARY KEY,
        friend_id INTEGER NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
        category VARCHAR(30) NOT NULL,
        name VARCHAR(160) NOT NULL,
        note VARCHAR(500),
        url VARCHAR(500),
        sort_order INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_recs_friend ON recommendations(friend_id);

      CREATE TABLE IF NOT EXISTS jterm_private_recs (
        id SERIAL PRIMARY KEY,
        atlas_id INTEGER NOT NULL REFERENCES atlases(id) ON DELETE CASCADE,
        friend_id INTEGER REFERENCES friends(id) ON DELETE CASCADE,
        session_id VARCHAR(64),
        name VARCHAR(100) NOT NULL,
        place VARCHAR(255) NOT NULL,
        notes TEXT NOT NULL,
        other_notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_jterm_private_recs_atlas ON jterm_private_recs(atlas_id);
    `);
  } finally {
    client.release();
  }
}

async function findOrCreateUser({ id, email, name, profilePicture }) {
  const result = await pool.query(
    `INSERT INTO users (id, email, name, profile_picture) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, profile_picture = EXCLUDED.profile_picture
     RETURNING *`,
    [id, email, name, profilePicture]
  );
  return result.rows[0];
}

async function createAtlas(code, ownerId, ownerName, mapName, options = {}) {
  const result = await pool.query(
    `INSERT INTO atlases
       (code, owner_id, owner_name, map_name, contribution_token_hash, owner_contact, connection_guidance)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [
      code.toUpperCase(), ownerId, ownerName, mapName || null,
      options.contributionTokenHash || null,
      options.ownerContact || null,
      options.connectionGuidance || null,
    ]
  );
  return result.rows[0];
}

async function getAtlasByCode(code) {
  const result = await pool.query('SELECT * FROM atlases WHERE code = $1', [code.toUpperCase()]);
  return result.rows[0];
}

async function deleteAtlas(atlasId, ownerId) {
  const result = await pool.query(
    'DELETE FROM atlases WHERE id = $1 AND owner_id = $2 RETURNING *',
    [atlasId, ownerId]
  );
  return result.rows[0];
}

async function getFriendsByAtlas(atlasId) {
  const result = await pool.query(
    `SELECT f.*, u.profile_picture FROM friends f
     LEFT JOIN users u ON f.user_id = u.id WHERE f.atlas_id = $1
     ORDER BY f.created_at DESC`,
    [atlasId]
  );
  return result.rows;
}

async function removeFriend(friendId, atlasOwnerId) {
  const result = await pool.query(
    `DELETE FROM friends
     WHERE id = $1 AND atlas_id IN (SELECT id FROM atlases WHERE owner_id = $2)
     RETURNING *`,
    [friendId, atlasOwnerId]
  );
  return result.rows[0];
}

async function updateAtlasSettings(atlasId, ownerId, settings) {
  const result = await pool.query(
    `UPDATE atlases SET
       contributions_locked = COALESCE($1, contributions_locked),
       owner_contact = CASE WHEN $2::boolean THEN $3 ELSE owner_contact END,
       connection_guidance = CASE WHEN $4::boolean THEN $5 ELSE connection_guidance END,
       updated_at = NOW()
     WHERE id = $6 AND owner_id = $7
     RETURNING *`,
    [
      typeof settings.contributionsLocked === 'boolean' ? settings.contributionsLocked : null,
      Object.prototype.hasOwnProperty.call(settings, 'ownerContact'),
      settings.ownerContact || null,
      Object.prototype.hasOwnProperty.call(settings, 'connectionGuidance'),
      settings.connectionGuidance || null,
      atlasId,
      ownerId,
    ]
  );
  return result.rows[0];
}

async function rotateContributionToken(atlasId, ownerId, tokenHash) {
  const result = await pool.query(
    `UPDATE atlases SET contribution_token_hash = $1, updated_at = NOW()
     WHERE id = $2 AND owner_id = $3 RETURNING *`,
    [tokenHash, atlasId, ownerId]
  );
  return result.rows[0];
}

async function updateFriendByOwner(friendId, atlasId, ownerId, values) {
  const result = await pool.query(
    `UPDATE friends SET
       name = $1, city = $2, country = $3, lat = $4, lng = $5,
       note = $6, pin_type = $7, color = $8, updated_at = NOW()
     WHERE id = $9 AND atlas_id = $10
       AND EXISTS (SELECT 1 FROM atlases WHERE id = $10 AND owner_id = $11)
     RETURNING *`,
    [
      values.name, values.city, values.country || null, values.lat, values.lng,
      values.note || null, values.pinType, values.color || null,
      friendId, atlasId, ownerId,
    ]
  );
  return result.rows[0];
}

async function removeRecommendationByOwner(recId, atlasId, ownerId) {
  const result = await pool.query(
    `DELETE FROM recommendations
     WHERE id = $1 AND friend_id IN (
       SELECT f.id FROM friends f JOIN atlases a ON a.id = f.atlas_id
       WHERE f.atlas_id = $2 AND a.owner_id = $3
     )
     RETURNING *`,
    [recId, atlasId, ownerId]
  );
  return result.rows[0];
}

async function getAtlasStats(atlasId) {
  const result = await pool.query(
    `SELECT
       COUNT(DISTINCT COALESCE(f.session_id, LOWER(f.name))) as total_friends,
       COUNT(DISTINCT f.id) as total_places,
       COUNT(DISTINCT f.country) as countries,
       COUNT(DISTINCT f.city) as cities,
       COUNT(DISTINCT r.id) as recommendations
     FROM friends f
     LEFT JOIN recommendations r ON r.friend_id = f.id
     WHERE f.atlas_id = $1`,
    [atlasId]
  );
  return result.rows[0];
}

function locationKey(pin) {
  return JSON.stringify([pin.city.trim().toLowerCase(), (pin.country || '').trim().toLowerCase()]);
}

async function addAnonymousFriend(atlasId, sessionId, opts) {
  const { name, city, country, lat, lng, note, color, referredBy, pinType } = opts;
  const type = pinType || 'current';
  // General maps have one current city and hometown. J-Term supports several
  // of each, and the legacy forms don't identify the pin they intend to edit.
  const shouldUpdateExisting = ['current', 'hometown'].includes(type);
  const existing = shouldUpdateExisting
    ? await pool.query(
      `SELECT f.id, f.city, f.country, f.note, f.color, a.code FROM friends f
       JOIN atlases a ON a.id = f.atlas_id
       WHERE f.atlas_id = $1 AND f.session_id = $2 AND f.pin_type = $3 AND f.added_by_owner = false`,
      [atlasId, sessionId, type]
    )
    : { rows: [] };
  const sameCityOnly = existing.rows.length > 1 || existing.rows[0]?.code === JTERM_CODE;
  const matches = sameCityOnly
    ? existing.rows.filter(row => locationKey(row) === locationKey(opts))
    : existing.rows;
  if (matches.length > 1) {
    throw Object.assign(new Error('More than one entry matches. Edit the place on your profile.'), { statusCode: 409 });
  }
  if (matches.length === 1) {
    const old = matches[0];
    const result = await pool.query(
      `UPDATE friends SET name = $1, city = $2, country = $3, lat = $4, lng = $5,
         note = $6, color = $7, updated_at = NOW()
       WHERE atlas_id = $8 AND session_id = $9 AND pin_type = $10
         AND id = $11 AND added_by_owner = false RETURNING *`,
      [name, city, country, lat, lng, note || (sameCityOnly ? old.note : null),
       color || (sameCityOnly ? old.color : null), atlasId, sessionId, type, old.id]
    );
    if (!result.rows.length) {
      throw Object.assign(new Error('That entry has changed. Refresh and try again.'), { statusCode: 409 });
    }
    return result.rows[0];
  }
  const result = await pool.query(
    `INSERT INTO friends (atlas_id, user_id, session_id, name, city, country, lat, lng,
       note, color, referred_by, pin_type)
     VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [atlasId, sessionId, name, city, country, lat, lng, note || null, color || null, referredBy || null, type]
  );
  return result.rows[0];
}

// ---------- Recommendations ----------
async function getRecsForFriend(friendId) {
  const r = await pool.query(
    'SELECT * FROM recommendations WHERE friend_id = $1 ORDER BY category, sort_order, id',
    [friendId]
  );
  return r.rows;
}
async function addRec(friendId, opts) {
  const { category, name, note, url } = opts;
  const r = await pool.query(
    `INSERT INTO recommendations (friend_id, category, name, note, url)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [friendId, category, name, note || null, url || null]
  );
  return r.rows[0];
}
// One query for every entry's recommendations, grouped by friend id.
async function getRecsForFriends(friendIds) {
  const grouped = new Map();
  if (!friendIds.length) return grouped;
  const ids = friendIds.map(Number);
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
  const r = await pool.query(
    `SELECT * FROM recommendations WHERE friend_id IN (${placeholders}) ORDER BY friend_id, sort_order, id`,
    ids
  );
  for (const row of r.rows) {
    if (!grouped.has(row.friend_id)) grouped.set(row.friend_id, []);
    grouped.get(row.friend_id).push(row);
  }
  return grouped;
}
async function replaceRecsForFriend(friendId, recommendations) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM recommendations WHERE friend_id = $1', [friendId]);
    const rows = [];
    for (let i = 0; i < recommendations.length; i++) {
      const { category, name, note, url } = recommendations[i];
      const r = await client.query(
        `INSERT INTO recommendations (friend_id, category, name, note, url, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [friendId, category, name, note || null, url || null, i]
      );
      rows.push(r.rows[0]);
    }
    await client.query('COMMIT');
    return rows;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function getFriendById(friendId) {
  const r = await pool.query('SELECT * FROM friends WHERE id = $1', [friendId]);
  return r.rows[0];
}

async function removeFriendBySession(friendId, sessionId) {
  const result = await pool.query(
    'DELETE FROM friends WHERE id = $1 AND session_id = $2 RETURNING *',
    [friendId, sessionId]
  );
  return result.rows[0];
}

module.exports = {
  JTERM_CODE, locationKey,
  pool, initialize, findOrCreateUser, createAtlas, getAtlasByCode, deleteAtlas,
  getFriendsByAtlas, removeFriend, getAtlasStats, addAnonymousFriend,
  updateAtlasSettings, rotateContributionToken, updateFriendByOwner,
  removeRecommendationByOwner, removeFriendBySession, getFriendById,
  getRecsForFriend, getRecsForFriends, addRec, replaceRecsForFriend,
};
