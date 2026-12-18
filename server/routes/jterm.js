const express = require('express');
const crypto = require('crypto');
const { body, validationResult } = require('express-validator');
const db = require('../db');
const places = require('../places');
const cbsLimits = require('../cbs-limits');
const { directory, saveProfile, changeRecommendation, REC_CATEGORIES, contributionError, ProfileError } = require('../jterm-profile');

const router = express.Router();

const { JTERM_CODE } = db;
const OWNER_ID = 'jterm_owner';
const OWNER_NAME = 'CBS';
const MAP_NAME = 'Friend Atlas · CBS';
const PIN_TYPES = new Set(['current', 'hometown', 'know']);
const PIN_COLORS = { current: '#2563eb', hometown: '#e85d4f', know: '#177a5c' };
const SESSION_COOKIE = {
  maxAge: 365 * 24 * 60 * 60 * 1000,
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
};

const FALLBACK_GEO = [
  ['miami', 'Miami', 'USA', 25.7617, -80.1918],
  ['miami fl', 'Miami', 'USA', 25.7617, -80.1918],
  ['new york', 'New York City', 'USA', 40.7128, -74.006],
  ['nyc', 'New York City', 'USA', 40.7128, -74.006],
  ['lima', 'Lima', 'Peru', -12.0464, -77.0428],
  ['lisbon', 'Lisbon', 'Portugal', 38.7223, -9.1393],
  ['madrid', 'Madrid', 'Spain', 40.4168, -3.7038],
  ['tokyo', 'Tokyo', 'Japan', 35.6762, 139.6503],
  ['mexico city', 'Mexico City', 'Mexico', 19.4326, -99.1332],
  ['cdmx', 'Mexico City', 'Mexico', 19.4326, -99.1332],
  ['sao paulo', 'Sao Paulo', 'Brazil', -23.5505, -46.6333],
  ['london', 'London', 'UK', 51.5074, -0.1278],
  ['paris', 'Paris', 'France', 48.8566, 2.3522],
  ['singapore', 'Singapore', 'Singapore', 1.3521, 103.8198],
  ['hong kong', 'Hong Kong', 'China', 22.3193, 114.1694],
  ['seoul', 'Seoul', 'South Korea', 37.5665, 126.978],
  ['dubai', 'Dubai', 'UAE', 25.2048, 55.2708],
  ['buenos aires', 'Buenos Aires', 'Argentina', -34.6037, -58.3816],
  ['bogota', 'Bogota', 'Colombia', 4.711, -74.0721],
  ['toronto', 'Toronto', 'Canada', 43.6532, -79.3832],
];

function validate(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
  next();
}

function adminKeyMatches(value) {
  const expected = process.env.JTERM_ADMIN_KEY || '';
  if (!expected || !value) return false;
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  const actualHash = crypto.createHash('sha256').update(String(value)).digest();
  return crypto.timingSafeEqual(expectedHash, actualHash);
}

function normalizeLocation(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\bflorida\b/g, 'fl')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function splitPlaces(value) {
  return String(value || '')
    .split(/[;\n]/)
    .flatMap((part) => {
      const trimmed = part.trim();
      if (/,\s*[A-Za-z]{2,3}$/.test(trimmed)) return [trimmed];
      return trimmed.split(',');
    })
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 4);
}

function cleanNote(value, max = 500) {
  return String(value || '').trim().slice(0, max);
}

async function ensureJtermAtlas() {
  const existing = await db.getAtlasByCode(JTERM_CODE);
  if (existing) return existing;

  await db.findOrCreateUser({
    id: OWNER_ID,
    email: 'jterm@friendatlas.local',
    name: OWNER_NAME,
    profilePicture: null,
  });

  try {
    return await db.createAtlas(JTERM_CODE, OWNER_ID, OWNER_NAME, MAP_NAME, {
      ownerContact: process.env.OWNER_CONTACT || null,
      connectionGuidance: process.env.JTERM_CONNECTION_GUIDANCE || 'Find them in a shared CBS group.',
    });
  } catch (error) {
    const createdByAnotherRequest = await db.getAtlasByCode(JTERM_CODE);
    if (createdByAnotherRequest) return createdByAnotherRequest;
    throw error;
  }
}

async function geocodeLocation(query) {
  const raw = String(query || '').trim();
  const local = places.resolve(raw);
  if (local) {
    return { city: [local.name, local.region].filter(Boolean).join(', '), country: local.country, lat: local.lat, lng: local.lng };
  }
  const normalized = normalizeLocation(raw);
  const fallback = FALLBACK_GEO.find(([key]) => normalized === key || normalized.startsWith(`${key} `));
  if (fallback) {
    const [, city, country, lat, lng] = fallback;
    return { city, country, lat, lng };
  }

  if (typeof fetch === 'function') {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const url = new URL('https://nominatim.openstreetmap.org/search');
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('addressdetails', '1');
      url.searchParams.set('limit', '1');
      url.searchParams.set('q', raw);
      const response = await fetch(url, {
        headers: {
          'User-Agent': 'FriendAtlas/1.0 (https://friendatlas.com)',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (response.ok) {
        const results = await response.json();
        const match = results && results[0];
        if (match) {
          const address = match.address || {};
          const city = address.city || address.town || address.village || address.municipality || address.county || raw.split(',')[0].trim();
          const country = address.country || raw.split(',').slice(1).join(',').trim() || null;
          return {
            city,
            country,
            lat: parseFloat(match.lat),
            lng: parseFloat(match.lon),
          };
        }
      }
    } catch (error) {
      console.warn('J-Term geocode failed:', error.message);
    }
  }

  return null;
}

function linesFromNote(text) {
  const cleaned = cleanNote(text, 1200);
  if (!cleaned) return [];
  return cleaned
    .split(/\n|;/)
    .map((line) => line.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter(Boolean)
    .slice(0, 5);
}

function recommendationsFromNote(text, placeName) {
  const escapedPlace = String(placeName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return linesFromNote(text).map((line) => {
    const withoutPlacePrefix = line.replace(new RegExp(`^${escapedPlace}\\s*[-:–—]\\s*`, 'i'), '').trim();
    const split = withoutPlacePrefix.match(/^(.{3,80}?)(?:\s[-:–—]\s|\s+-\s+)(.+)$/);
    const name = (split ? split[1] : withoutPlacePrefix).slice(0, 120);
    const note = (split ? split[2] : withoutPlacePrefix).slice(0, 500);
    return { category: 'tip', name, note };
  });
}

function noteForPlace(text, placeName) {
  const lines = linesFromNote(text);
  if (!lines.length) return '';
  const key = normalizeLocation(placeName).split(' ')[0];
  const matching = lines.filter((line) => normalizeLocation(line).includes(key));
  return (matching.length ? matching : lines).join('\n').slice(0, 500);
}

function structuredPlace(value) {
  if (!value || typeof value !== 'object') return null;
  const lat = Number(value.lat);
  const lng = Number(value.lng);
  const city = String(value.city || '').trim().slice(0, 200);
  const country = String(value.country || '').trim().slice(0, 100);
  if (!city || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { city, country: country || null, lat, lng };
}

async function savePlace({ atlasId, sessionId, name, place, picked, note, pinType, color, publishRecommendations = true }) {
  const geo = structuredPlace(picked) || await geocodeLocation(place);
  if (!geo || Number.isNaN(geo.lat) || Number.isNaN(geo.lng)) {
    const error = new Error(`I could not find "${place}". Try "City, Country" or a nearby major city.`);
    error.statusCode = 400;
    throw error;
  }

  const friend = await db.addAnonymousFriend(atlasId, sessionId, {
    name,
    city: geo.city,
    country: geo.country,
    lat: geo.lat,
    lng: geo.lng,
    note: cleanNote(note),
    color,
    referredBy: 'jterm',
    pinType,
  });

  const savedRecommendations = publishRecommendations
    ? await db.replaceRecsForFriend(friend.id, recommendationsFromNote(note, geo.city))
    : await db.getRecsForFriend(friend.id);
  return { ...friend, recommendations: savedRecommendations };
}

router.get('/profiles', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const atlas = await ensureJtermAtlas();
    res.json(await directory(atlas, req.cookies?.anon_session));
  } catch (error) {
    console.error('J-Term directory error:', error.message);
    res.status(500).json({ error: 'Could not load the class map. Please try again.' });
  }
});

router.put('/profile', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const atlas = await ensureJtermAtlas();
    const existing = req.cookies?.anon_session;
    const session = typeof existing === 'string' && existing.length > 0 && existing.length <= 64
      ? existing : crypto.randomBytes(32).toString('hex');
    await saveProfile(atlas.id, session, req.body, () => {
      if (!cbsLimits.reserve({ atlasId: atlas.id, ip: req.ip, joining: true })) {
        throw new ProfileError(429, 'Too many new profiles.');
      }
    });
    res.cookie('anon_session', session, SESSION_COOKIE);
    res.json({ success: true });
  } catch (error) {
    if (error instanceof ProfileError && error.status === 429) return cbsLimits.slowDown(res);
    if (error instanceof ProfileError) return res.status(error.status).json({ error: error.message });
    console.error('J-Term profile save error:', error.message);
    res.status(500).json({ error: 'Could not save your profile. Please try again.' });
  }
});

router.post('/join',
  body('name').isString().trim().isLength({ min: 1, max: 100 }).withMessage('Name is required'),
  body('location').isString().trim().isLength({ min: 1, max: 255 }).withMessage('One location is required'),
  body('relationship').optional({ values: 'falsy' }).isString().custom(value => PIN_TYPES.has(value)).withMessage('Choose how you know this place'),
  body('current').optional({ values: 'falsy' }).isString().trim().isLength({ max: 255 }).withMessage('Current city is too long'),
  body('known').optional({ values: 'falsy' }).isString().trim().isLength({ max: 500 }).withMessage('Other places is too long'),
  body('notes').optional({ values: 'falsy' }).isString().trim().isLength({ max: 1200 }).withMessage('Recommendation is too long'),
  body('otherNotes').optional({ values: 'falsy' }).isString().trim().isLength({ max: 1200 }).withMessage('Other recs are too long'),
  body('shareScope').optional({ values: 'falsy' }).isString().trim().isLength({ max: 50 }).withMessage('Invalid sharing choice'),
  body('place').optional({ values: 'falsy' }).isObject().withMessage('Invalid place'),
  validate,
  async (req, res) => {
    try {
      const atlas = await ensureJtermAtlas();
      const denied = contributionError(atlas, req.cookies?.anon_session, req.body);
      if (denied) return res.status(denied.status).json({ error: denied.message });
      let sessionId = req.cookies?.anon_session;
      if (!sessionId) sessionId = crypto.randomBytes(32).toString('hex');

      const name = req.body.name.trim();
      const primaryLocation = req.body.location.trim();
      const relationship = PIN_TYPES.has(req.body.relationship) ? req.body.relationship : 'hometown';
      const current = String(req.body.current || '').trim();
      const knownPlaces = splitPlaces(req.body.known);
      const notes = cleanNote(req.body.notes, 1200);
      const otherNotes = cleanNote(req.body.otherNotes, 1200);
      const shareScope = 'everyone';
      const savedPlaces = [];

      // Count the recommendations from this legacy form before saving any city.
      const seen = new Set([normalizeLocation(primaryLocation)]);
      const addCurrent = current && !seen.has(normalizeLocation(current));
      if (addCurrent) seen.add(normalizeLocation(current));
      const extra = [];
      let tips = linesFromNote(notes).length;
      for (const place of knownPlaces) {
        const normalized = normalizeLocation(place);
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        const placeNote = noteForPlace(otherNotes, place);
        extra.push({ place, placeNote });
        tips += linesFromNote(placeNote).length;
      }
      if (!cbsLimits.reserve({ atlasId: atlas.id, ip: req.ip, session: sessionId, joining: true, tips })) {
        return cbsLimits.slowDown(res);
      }

      savedPlaces.push(await savePlace({
        atlasId: atlas.id,
        sessionId,
        name,
        place: primaryLocation,
        picked: req.body.place,
        note: notes,
        pinType: relationship,
        color: PIN_COLORS[relationship],
        publishRecommendations: !!notes,
      }));

      if (addCurrent) {
        savedPlaces.push(await savePlace({
          atlasId: atlas.id,
          sessionId,
          name,
          place: current,
          note: '',
          pinType: 'current',
          color: '#2563eb',
          publishRecommendations: false,
        }));
      }

      for (const { place, placeNote } of extra) {
        savedPlaces.push(await savePlace({
          atlasId: atlas.id,
          sessionId,
          name,
          place,
          note: placeNote,
          pinType: 'know',
          color: '#177a5c',
          publishRecommendations: true,
        }));
      }

      res.cookie('anon_session', sessionId, SESSION_COOKIE);

      res.json({
        success: true,
        atlas: { id: atlas.id, code: atlas.code, mapName: atlas.map_name || MAP_NAME },
        friend: { id: savedPlaces[0].id, name: savedPlaces[0].name },
        friends: savedPlaces.map((place) => ({ id: place.id, name: place.name })),
        shareScope,
        redirectUrl: `/join/${atlas.code}`,
      });
    } catch (error) {
      if ([400, 409].includes(error.statusCode)) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('J-Term join error:', error.message);
      res.status(500).json({ error: 'Failed to join the CBS map' });
    }
  }
);

router.post('/recommendation',
  body('friendId').isInt({ min: 1 }).withMessage('Invalid place'),
  body('category').optional({ values: 'falsy' }).custom(value => REC_CATEGORIES.has(value)).withMessage('Invalid category'),
  body('name').isString().trim().isLength({ min: 1, max: 160 }).withMessage('Recommendation is required'),
  body('note').optional({ values: 'falsy' }).isString().trim().isLength({ max: 500 }).withMessage('Recommendation note is too long'),
  validate,
  async (req, res) => {
    try {
      const sessionId = req.cookies?.anon_session;
      if (!sessionId) return res.status(401).json({ error: 'This browser cannot edit that entry' });
      const atlas = await ensureJtermAtlas();
      const denied = contributionError(atlas, sessionId, req.body);
      if (denied) return res.status(denied.status).json({ error: denied.message });
      const friend = await db.getFriendById(req.body.friendId);
      if (!friend || friend.atlas_id !== atlas.id || friend.session_id !== sessionId || friend.added_by_owner) {
        return res.status(403).json({ error: 'You can only add recommendations to your own entry' });
      }
      if (!cbsLimits.reserve({ atlasId: atlas.id, ip: req.ip, session: sessionId, tips: 1 })) {
        return cbsLimits.slowDown(res);
      }
      const recommendation = await db.addRec(friend.id, {
        category: req.body.category || 'tip',
        name: req.body.name.trim(),
        note: cleanNote(req.body.note, 500),
        url: null,
      });
      res.json({ success: true, recommendation });
    } catch (error) {
      console.error('J-Term recommendation error:', error);
      res.status(500).json({ error: 'Failed to save the recommendation' });
    }
  }
);

function recommendationHandler(remove) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const session = req.cookies?.anon_session;
      if (typeof session !== 'string' || !session || session.length > 64) {
        return res.status(401).json({ error: 'This browser cannot edit that entry.' });
      }
      const atlas = await ensureJtermAtlas();
      await changeRecommendation(atlas.id, session, req.params.id, req.body, remove);
      res.json({ success: true });
    } catch (error) {
      if (error instanceof ProfileError) return res.status(error.status).json({ error: error.message });
      console.error('J-Term recommendation change error:', error.message);
      res.status(500).json({ error: 'Could not change your recommendation. Please try again.' });
    }
  };
}

router.patch('/recommendation/:id', recommendationHandler(false));
router.delete('/recommendation/:id', recommendationHandler(true));

router.post('/claim-owner',
  body('key').isString().isLength({ min: 32, max: 256 }).withMessage('Invalid administrator key'),
  validate,
  async (req, res) => {
    try {
      if (!process.env.JTERM_ADMIN_KEY) {
        return res.status(503).json({ error: 'CBS map owner recovery is not configured' });
      }
      if (!adminKeyMatches(req.body.key)) return res.status(403).json({ error: 'Invalid administrator key' });
      const atlas = await ensureJtermAtlas();
      let sessionId = req.cookies?.anon_session;
      if (!sessionId) sessionId = crypto.randomBytes(32).toString('hex');
      const ownerId = `anon_${sessionId}`;
      await db.findOrCreateUser({
        id: ownerId,
        email: `${ownerId}@anon.local`,
        name: 'CBS organizer',
        profilePicture: null,
      });
      await db.pool.query(
        `UPDATE atlases SET owner_id = $1, owner_contact = COALESCE(owner_contact, $2), updated_at = NOW()
         WHERE id = $3`,
        [ownerId, process.env.OWNER_CONTACT || null, atlas.id]
      );
      res.cookie('anon_session', sessionId, SESSION_COOKIE);
      res.json({ success: true, manageUrl: `/join/${atlas.code}` });
    } catch (error) {
      console.error('J-Term owner claim error:', error);
      res.status(500).json({ error: 'Failed to claim CBS map owner controls' });
    }
  }
);

router.get('/config', async (req, res) => {
  try {
    const atlas = await ensureJtermAtlas();
    res.json({
      ownerContact: atlas.owner_contact || process.env.OWNER_CONTACT || null,
      connectionGuidance: atlas.connection_guidance || process.env.JTERM_CONNECTION_GUIDANCE || 'Find them in a shared CBS group.',
      contributionsLocked: !!atlas.contributions_locked,
    });
  } catch (error) {
    res.status(500).json({ error: 'Could not load atlas settings' });
  }
});

module.exports = router;
