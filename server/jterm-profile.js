'use strict';

const crypto = require('crypto');
const db = require('./db');
const { locationKey } = db;

const TYPES = new Set(['current', 'hometown', 'often', 'home_often', 'know', 'lived']);
const REC_CATEGORIES = new Set(['eat', 'drink', 'coffee', 'do', 'stay', 'tip']);
const MAX_PLACES = 32;
const FOR_UPDATE = process.env.USE_IN_MEMORY_DB === 'true' ? '' : ' FOR UPDATE';

class ProfileError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isOwner(atlas, session) {
  return !!session && [`anon_${session}`, `anon_${session.slice(0, 16)}`].includes(atlas.owner_id);
}

// Apply the same link rotation and pause rules to both J-Term entry points.
function contributionError(atlas, session, body) {
  if (atlas.contributions_locked) {
    return new ProfileError(423, 'The CBS map is currently closed to contributions.');
  }
  if (!atlas.contribution_token_hash || isOwner(atlas, session)) return null;
  const token = body.contributionToken || body.inviteToken;
  if (typeof token === 'string' && token.length > 0 && token.length <= 256) {
    const hash = crypto.createHash('sha256').update(token).digest();
    const expected = Buffer.from(atlas.contribution_token_hash, 'hex');
    if (expected.length === hash.length && crypto.timingSafeEqual(hash, expected)) return null;
  }
  return new ProfileError(403, 'Open the latest contribution link from the organizer to make changes.');
}

function profileId(atlas, row) {
  // Separate people who happen to have the same name. The public identifier
  // is atlas-specific and never doubles as a cookie or an edit credential.
  const key = row.added_by_owner ? ['pin', row.id] :
    row.session_id ? ['browser', row.session_id] :
    row.user_id ? ['account', row.user_id] : ['pin', row.id];
  return crypto.createHash('sha256').update(JSON.stringify([atlas.id, ...key])).digest('hex').slice(0, 32);
}

// Read structured labels once per person. Older profiles may have only a
// single trip field or a middle-dot list. Commas can be part of a place name.
function legacyGroups(trip) {
  return [...new Set(trip.split(' · ').map(s => s.trim()).filter(Boolean))];
}

function readLabels(raw) {
  if (!raw) return undefined;
  try {
    const list = JSON.parse(raw);
    if (Array.isArray(list) && list.every(s => typeof s === 'string')) return list;
  } catch {
    // One invalid legacy value must not break the whole directory.
  }
  return undefined;
}

async function directory(atlas, session) {
  const rows = await db.getFriendsByAtlas(atlas.id);
  const recs = await db.getRecsForFriends(rows.map(r => r.id));
  const grouped = new Map();
  for (const row of rows) {
    const id = profileId(atlas, row);
    if (!grouped.has(id)) {
      grouped.set(id, {
        id, name: row.name, trip: '',
        mine: !!session && row.session_id === session && !row.added_by_owner,
        places: [],
      });
    }
    const profile = grouped.get(id);
    if (!profile.trip && row.jterm_trip) profile.trip = row.jterm_trip;
    profile.courses ??= readLabels(row.jterm_courses);
    profile.groups ??= readLabels(row.jterm_groups);
    profile.places.push({
      id: row.id, city: row.city, country: row.country || '',
      lat: Number(row.lat), lng: Number(row.lng), pinType: row.pin_type || 'current',
      meet: row.jterm_meet ?? null, tips: row.jterm_tips ?? null, note: row.note || '',
      recommendations: (recs.get(row.id) || []).map(({ id, name, note, category, url }) => ({
        ...(profile.mine ? { id } : {}),
        name, note: note || '', category, url: /^https?:\/\//i.test(url || '') ? url : null,
      })),
    });
  }
  for (const profile of grouped.values()) {
    profile.courses ??= [];
    profile.groups ??= legacyGroups(profile.trip);
  }
  return {
    profiles: Array.from(grouped.values()),
    code: atlas.code,
    contributionsLocked: !!atlas.contributions_locked,
    contributionTokenRequired: !!atlas.contribution_token_hash,
    isOwner: isOwner(atlas, session),
    connectionGuidance: atlas.connection_guidance || process.env.JTERM_CONNECTION_GUIDANCE || 'Find them in a shared CBS group.',
    ownerContact: atlas.owner_contact || process.env.OWNER_CONTACT || null,
  };
}

function check(condition, message) {
  if (!condition) throw new ProfileError(400, message);
}

function text(value, max, field, required = false) {
  if (value == null && !required) return '';
  check(typeof value === 'string' && !value.includes('\0') && value.trim().length <= max,
    `Enter a valid ${field} up to ${max} characters.`);
  value = value.trim();
  check(!required || value, `Enter a ${field}.`);
  return value;
}

function labels(values, max, field) {
  if (values === undefined) return undefined;
  check(Array.isArray(values), 'Provide ' + field + ' as a list.');
  const unique = new Map();
  for (const value of values) {
    check(typeof value === 'string' && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u.test(value),
      'Each entry in ' + field + ' must be a single line of text.');
    const label = text(value, 100, 'label', true).replace(/\s+/gu, ' ');
    const key = label.normalize('NFC').toLowerCase();
    if (!unique.has(key)) unique.set(key, label);
    check(unique.size <= max, 'You can add up to ' + max + ' ' + field + '.');
  }
  return [...unique.values()];
}

function validId(id) {
  return Number.isInteger(id) && id > 0 && id <= 2147483647;
}

function validate(body) {
  const { places, removedIds = [] } = body || {};
  check(Array.isArray(places) && Array.isArray(removedIds), 'Provide places and removed IDs as lists.');
  check(places.length <= MAX_PLACES && removedIds.length <= MAX_PLACES,
    `You can save up to ${MAX_PLACES} cities at a time.`);
  check(places.length || removedIds.length, 'Choose at least one city.');
  check(removedIds.every(validId), 'Invalid entry to remove.');
  const name = text(body.name, 100, 'name', places.length > 0);
  const trip = body.trip === undefined ? undefined : text(body.trip, 100, 'trip or group');
  const courses = labels(body.courses, 40, 'classes');
  const groups = labels(body.groups, 20, 'trips and groups');
  const ids = new Set(removedIds);
  check(ids.size === removedIds.length, 'Duplicate removal.');
  const pins = places.map(p => {
    check(p && typeof p === 'object' && !Array.isArray(p), 'Invalid city.');
    if (p.id != null) {
      check(validId(p.id) && !ids.has(p.id), 'Invalid or repeated entry.');
      ids.add(p.id);
    }
    check(TYPES.has(p.pinType), 'Choose how you know this city.');
    check(Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 &&
      Number.isFinite(p.lng) && Math.abs(p.lng) <= 180, 'Choose a city from the list.');
    for (const item of [p.meet, p.tips]) {
      check(item == null || typeof item === 'boolean', 'Invalid contact preference.');
    }
    return {
      id: p.id, pinType: p.pinType, lat: p.lat, lng: p.lng,
      city: text(p.city, 255, 'city', true), country: text(p.country, 100, 'country'),
      meet: p.meet, tips: p.tips, note: p.note === undefined ? undefined : text(p.note, 500, 'note'),
    };
  });
  return { name, trip, courses, groups, pins, ids, removedIds };
}

async function withAtlasWrite(atlasId, write) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize short saves against invitation changes and other profile saves.
    const atlas = (await client.query('SELECT * FROM atlases WHERE id = $1' + FOR_UPDATE, [atlasId])).rows[0];
    if (!atlas) throw new ProfileError(404, 'The class map no longer exists.');
    await write(client, atlas);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function changeRecommendation(atlasId, session, recId, body, remove) {
  const { friendId, category, name, note } = body || {};
  check(/^[1-9]\d*$/.test(recId) && validId(Number(recId)) && validId(friendId), 'Invalid recommendation or city.');
  // Only these three columns can change. Never replace other tips, URLs or ordering.
  const edits = {};
  if (!remove) {
    if (category !== undefined) {
      check(REC_CATEGORIES.has(category), 'Invalid category.');
      edits.category = category;
    }
    if (name !== undefined) edits.name = text(name, 160, 'recommendation', true);
    if (note !== undefined) edits.note = text(note, 500, 'note') || null;
    check(Object.keys(edits).length, 'Provide a recommendation to edit.');
  }
  await withAtlasWrite(atlasId, async (client, atlas) => {
    // Withdrawing a tip is always permitted for the contributor who owns the pin.
    const denied = !remove && contributionError(atlas, session, body);
    if (denied) throw denied;
    const owned = await client.query(
      'SELECT id FROM friends WHERE id = $1 AND atlas_id = $2 AND session_id = $3 AND added_by_owner = false' + FOR_UPDATE,
      [friendId, atlasId, session]
    );
    if (!owned.rows.length) throw new ProfileError(403, 'This browser cannot edit that entry.');
    const fields = Object.keys(edits).map((key, i) => key + ' = $' + (i + 3));
    const action = remove ? 'DELETE FROM recommendations' : 'UPDATE recommendations SET ' + fields.join(', ');
    const result = await client.query(
      action + ' WHERE id = $1 AND friend_id = $2 RETURNING id',
      [Number(recId), friendId, ...Object.values(edits)]
    );
    if (!result.rows.length) throw new ProfileError(404, 'Recommendation no longer available. Refresh and try again.');
  });
}

async function saveProfile(atlasId, session, body, beforeCreate) {
  const { name, trip, courses, groups, pins, ids, removedIds } = validate(body);
  await withAtlasWrite(atlasId, async (client, atlas) => {
    // A contributor can still withdraw their own data when the map is paused.
    const denied = pins.length && contributionError(atlas, session, body);
    if (denied) throw denied;

    const { rows } = await client.query(
      'SELECT * FROM friends WHERE atlas_id = $1 AND session_id = $2 AND added_by_owner = false' + FOR_UPDATE,
      [atlasId, session]
    );
    const owned = new Map(rows.map(row => [row.id, row]));
    for (const id of ids) {
      if (!owned.has(id)) {
        throw new ProfileError(403, 'This browser cannot edit that entry. Refresh the page and try again.');
      }
    }

    // A missing ID does not imply removal. Retain even older maps that had
    // multiple pins in one city, but don't introduce a new duplicate.
    const kept = rows.filter(row => !ids.has(row.id));
    const removed = new Set(removedIds);
    const keys = new Set(rows.filter(row => !removed.has(row.id)).map(locationKey));
    let additions = 0;
    for (const pin of pins) {
      if (pin.id) {
        check(locationKey(pin) === locationKey(owned.get(pin.id)),
          'Add a new city separately so your preferences and tips stay with the right city.');
        continue;
      }
      additions++;
      check(!keys.has(locationKey(pin)), 'You already added that city.');
      keys.add(locationKey(pin));
    }
    check(!additions || rows.length + additions - removedIds.length <= MAX_PLACES,
      `Keep your list to ${MAX_PLACES} cities or fewer.`);
    // Count a new contributor only after checking the saved rows. Existing
    // contributors can edit, replace cities and withdraw even during a burst.
    if (!rows.length && additions) beforeCreate?.();

    // Use the whole owned profile, including pins about to be removed, so a
    // city replacement or a partial save from an older client keeps its lists.
    const savedTrip = rows.find(r => r.jterm_trip)?.jterm_trip || null;
    const savedCourses = rows.find(r => r.jterm_courses)?.jterm_courses ?? null;
    const savedGroups = rows.find(r => r.jterm_groups)?.jterm_groups ?? null;
    const courseData = courses === undefined ? savedCourses : JSON.stringify(courses);
    let groupData = savedGroups;
    let group = trip === undefined ? savedTrip : trip || null;
    if (groups !== undefined) {
      groupData = JSON.stringify(groups);
      group = groups[0] || null;
    } else if (groupData && group !== savedTrip) {
      // Legacy editors can change only the first visible label.
      const tail = (readLabels(groupData) || []).slice(1);
      const updated = labels(group ? [group, ...tail] : tail, 20, 'trips and groups');
      groupData = JSON.stringify(updated);
      group = updated[0] || null;
    }

    // Keep the original friends.id and its recommendations on every edit.
    if (pins.length && kept.length) {
      await client.query(
        `UPDATE friends SET name = $1, jterm_trip = $2, jterm_courses = $3, jterm_groups = $4, updated_at = NOW()
         WHERE atlas_id = $5 AND session_id = $6 AND added_by_owner = false`,
        [name, group, courseData, groupData, atlasId, session]
      );
    } else if (kept.length && kept.some(r => r.jterm_trip !== savedTrip ||
        r.jterm_courses !== savedCourses || r.jterm_groups !== savedGroups)) {
      // Withdrawal only. If the remaining cities came from the legacy form,
      // keep existing labels, never new values from a deletion request.
      await client.query(
        `UPDATE friends SET jterm_trip = $1, jterm_courses = $2, jterm_groups = $3
         WHERE atlas_id = $4 AND session_id = $5 AND added_by_owner = false`,
        [savedTrip, savedCourses, savedGroups, atlasId, session]
      );
    }
    for (const pin of pins) {
      const old = owned.get(pin.id);
      const note = pin.note === undefined ? old?.note : pin.note;
      const meet = pin.meet === undefined ? old?.jterm_meet : pin.meet;
      const tips = pin.tips === undefined ? old?.jterm_tips : pin.tips;
      const params = [atlasId, session, name, group, pin.city, pin.country || null, pin.lat,
        pin.lng, pin.pinType, note || null, meet ?? null, tips ?? null, courseData, groupData];
      if (old) {
        await client.query(
          `UPDATE friends SET name = $3, jterm_trip = $4, city = $5, country = $6,
             lat = $7, lng = $8, pin_type = $9, note = $10, jterm_meet = $11,
             jterm_tips = $12, jterm_courses = $13, jterm_groups = $14, updated_at = NOW()
           WHERE atlas_id = $1 AND session_id = $2 AND id = $15 AND added_by_owner = false`,
          [...params, pin.id]
        );
      } else {
        await client.query(
          `INSERT INTO friends (atlas_id, session_id, name, jterm_trip, city, country,
             lat, lng, pin_type, note, jterm_meet, jterm_tips, jterm_courses, jterm_groups, referred_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'jterm')`,
          params
        );
      }
    }
    for (const id of removedIds) {
      await client.query(
        'DELETE FROM friends WHERE atlas_id = $1 AND session_id = $2 AND id = $3 AND added_by_owner = false',
        [atlasId, session, id]
      );
    }
  });
}

module.exports = { directory, saveProfile, changeRecommendation, REC_CATEGORIES, contributionError, ProfileError };
