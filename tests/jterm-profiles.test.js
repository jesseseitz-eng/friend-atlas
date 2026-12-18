'use strict';

// Select the isolated database before loading any application modules.
process.env.NODE_ENV = 'test';
process.env.USE_IN_MEMORY_DB = 'true';
process.env.JTERM_ATLAS_CODE = 'TSTJ27';
delete process.env.DATABASE_URL;

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
process.env.JTERM_ADMIN_KEY = randomBytes(32).toString('hex');
const request = require('supertest');
const { app } = require('../server');
const db = require('../server/db');

const directory = '/api/jterm/profiles';
const profile = '/api/jterm/profile';
const recommendation = '/api/jterm/recommendation';
const atlasRoute = `/api/atlas/code/${process.env.JTERM_ATLAS_CODE}`;
const mumbai = {
  city: 'Mumbai', country: 'India', lat: 19.0728, lng: 72.8826,
  pinType: 'home_often', meet: true, tips: false, note: 'Home most Decembers.',
};
const london = {
  city: 'London', country: 'UK', lat: 51.5085, lng: -0.1257,
  pinType: 'often', meet: false, tips: true, note: 'Happy to send food recs.',
};
const person = (places, changes = {}) => ({
  name: 'Alex M.', trip: 'Brazil GIP', places, removedIds: [], ...changes,
});

before(() => db.initialize());
after(() => db.pool.end());
beforeEach(async () => {
  await db.pool.query('DELETE FROM atlases');
  await request(app).get('/api/jterm/config').expect(200);
});

async function read(browser) {
  const { body } = await browser.get(directory).expect(200).expect('Cache-Control', /no-store/);
  assert.equal(body.code, process.env.JTERM_ATLAS_CODE);
  assert.ok(Array.isArray(body.profiles));
  return body;
}

async function mine(browser) {
  const owned = (await read(browser)).profiles.filter(p => p.mine);
  assert.equal(owned.length, 1);
  return owned[0];
}

test('two browsers share the map without merging classmates who have the same name', async () => {
  const first = request.agent(app);
  const second = request.agent(app);
  assert.deepEqual((await read(first)).profiles, []);
  await first.put(profile).send(person([mumbai, london])).expect(200);
  await second.put(profile).send(person([mumbai], { trip: 'Ski Trip' })).expect(200);

  const alex = await mine(first);
  const other = await mine(second);
  assert.notEqual(alex.id, other.id);
  assert.equal(alex.name, other.name);
  assert.equal(alex.trip, 'Brazil GIP');
  assert.equal(other.trip, 'Ski Trip');
  assert.equal(alex.places.length, 2);
  assert.equal(other.places.length, 1);
  for (const source of [mumbai, london]) {
    const saved = alex.places.find(p => p.city === source.city);
    assert.ok(Number.isInteger(saved.id));
    for (const key of ['pinType', 'meet', 'tips', 'note']) assert.equal(saved[key], source[key]);
  }

  const visitor = await read(request(app));
  assert.equal(visitor.profiles.length, 2);
  assert.ok(visitor.profiles.every(p => p.mine === false));
  assert.deepEqual(new Set(visitor.profiles.map(p => p.id)), new Set([alex.id, other.id]));
  const { rows } = await db.pool.query('SELECT session_id FROM friends');
  for (const row of rows) {
    assert.ok(row.session_id);
    assert.ok(!JSON.stringify(visitor).includes(row.session_id));
    assert.ok(!JSON.stringify(alex).includes(row.session_id));
  }
});

test('editing a preexisting pin keeps its ID and recommendations, without inferring opt-ins', async () => {
  const browser = request.agent(app);
  const joined = await browser.post('/api/jterm/join').send({
    name: 'Alex M.', location: 'Mumbai', relationship: 'hometown', place: mumbai,
  }).expect(200);
  const id = joined.body.friend.id;
  await browser.post('/api/jterm/recommendation').send({
    friendId: id, category: 'do', name: 'Marine Drive', note: 'Go at sunset.',
  }).expect(200);

  const old = await mine(browser);
  assert.equal(old.places[0].id, id);
  assert.equal(old.places[0].meet, null);
  assert.equal(old.places[0].tips, null);
  await browser.put(profile).send(person([{ ...mumbai, id }, london])).expect(200);

  const edited = await mine(browser);
  assert.equal(edited.id, old.id);
  assert.equal(edited.places.length, 2);
  const updated = edited.places.find(p => p.id === id);
  assert.equal(updated.pinType, 'home_often');
  assert.equal(updated.note, mumbai.note);
  assert.equal(updated.recommendations.length, 1);
  assert.equal(updated.recommendations[0].name, 'Marine Drive');
  assert.equal(updated.recommendations[0].note, 'Go at sunset.');
  assert.equal(updated.recommendations[0].category, 'do');

  // An edit from a stale tab should never remove an unmentioned city.
  await browser.put(profile).send({
    name: 'Alex M.', places: [{ ...mumbai, id, note: 'Back next month.' }],
  }).expect(200);
  const partial = await mine(browser);
  assert.equal(partial.trip, 'Brazil GIP');
  assert.equal(partial.places.length, 2);
  assert.deepEqual(partial.places.find(p => p.city === 'London'),
    edited.places.find(p => p.city === 'London'));
});

for (const pinType of ['hometown', 'current']) {
  test(`legacy joins keep both existing ${pinType} cities and the trip when adding a third`, async () => {
    const browser = request.agent(app);
    await browser.put(profile).send(person([{ ...mumbai, pinType }, { ...london, pinType }])).expect(200);
    const original = await mine(browser);
    // Make the legacy row unambiguously newest, even with a coarse database clock.
    await db.pool.query('UPDATE friends SET created_at = $1', ['2020-01-01T00:00:00Z']);
    const place = { city: 'Lisbon', country: 'Portugal', lat: 38.7223, lng: -9.1393 };
    if (pinType === 'hometown') {
      await browser.post('/api/jterm/join').send({
        name: original.name, location: place.city, relationship: pinType, place,
      }).expect(200);
    } else {
      await browser.post(`${atlasRoute}/join-anon`).send({
        name: original.name, pinType, ...place,
      }).expect(200);
    }
    const saved = await mine(browser);
    assert.equal(saved.id, original.id);
    assert.equal(saved.trip, original.trip);
    assert.equal(saved.places.length, 3);
    for (const old of original.places) {
      assert.deepEqual(saved.places.find(p => p.id === old.id), old);
    }
    const added = saved.places.find(p => p.city === place.city);
    assert.equal(added.pinType, pinType);
    assert.equal(added.meet, null);
    assert.equal(added.tips, null);
  });
}

test('legacy forms keep a recommendation when resubmitting a city without recommendations', async () => {
  const browser = request.agent(app);
  const home = { ...mumbai, pinType: 'hometown' };
  await browser.put(profile).send(person([home])).expect(200);
  const { name, places: [{ id }] } = await mine(browser);
  await browser.post('/api/jterm/recommendation').send({
    friendId: id, category: 'do', name: 'Marine Drive',
  }).expect(200);
  const old = (await mine(browser)).places[0];
  assert.equal(old.recommendations[0].name, 'Marine Drive');
  const submissions = [
    ['/api/jterm/join', { name, location: home.city, relationship: home.pinType, place: home }],
    [`${atlasRoute}/join-anon`, { name, ...home }],
  ];
  for (const [path, body] of submissions) {
    await browser.post(path).send(body).expect(200);
    assert.deepEqual((await mine(browser)).places, [old]);
  }
});

async function withTip() {
  const browser = request.agent(app);
  await browser.put(profile).send(person([mumbai, london], {
    courses: ['Negotiations'], groups: ['Brazil GIP', 'Hiking club'],
  })).expect(200);
  const [home, other] = (await mine(browser)).places;
  const tip = await db.addRec(home.id, {
    category: 'do', name: 'Sunset walk', note: 'Start before dusk.', url: 'https://example.com/walk',
  });
  return { browser, friendId: home.id, otherId: other.id, tip, path: recommendation + '/' + tip.id };
}

test('a contributor can edit or remove one tip without replacing other tips, links, cities or classes', async () => {
  const { browser, friendId, otherId, tip, path } = await withTip();
  for (const id of [friendId, otherId]) {
    await browser.post(recommendation).send({ friendId: id, name: 'Coffee shop', category: 'coffee' }).expect(200);
  }
  const original = await mine(browser);
  const tips = original.places.find(p => p.id === friendId).recommendations;
  assert.equal(tips[0].id, tip.id);
  const visitor = (await read(request(app))).profiles[0];
  assert.ok(visitor.places.flatMap(p => p.recommendations).every(r => !Object.hasOwn(r, 'id')));
  const changes = { name: 'A walk after dinner', category: 'tip', note: 'Bring a friend.' };
  await browser.patch(path).send({
    friendId, ...changes, name: ' ' + changes.name + ' ', url: 'https://example.com/ignored',
  }).expect(200);
  Object.assign(tips[0], changes);
  assert.deepEqual(await mine(browser), original);
  await browser.patch(path).send({ friendId, note: '' }).expect(200);
  tips[0].note = '';
  assert.deepEqual(await mine(browser), original);
  await browser.delete(path).send({ friendId }).expect(200);
  tips.shift();
  assert.deepEqual(await mine(browser), original);
  await browser.delete(path).send({ friendId }).expect(404);
  await browser.patch(path).send({ friendId, ...changes }).expect(404);
  assert.deepEqual(await mine(browser), original);
});

test('tip changes are bound to the correct browser, atlas, city and contributor-added pin', async () => {
  const { browser, friendId, otherId, path } = await withTip();
  const original = await mine(browser);
  const second = request.agent(app);
  await second.put(profile).send(person([mumbai])).expect(200);
  const { session_id } = await db.getFriendById(friendId);
  const cohort = await db.getAtlasByCode(process.env.JTERM_ATLAS_CODE);
  const separate = await db.createAtlas('OTHERT', cohort.owner_id, 'Other group', 'Another atlas');
  const foreign = await db.addAnonymousFriend(separate.id, session_id, { ...london, name: 'Alex M.' });
  const elsewhere = await db.addRec(foreign.id, { category: 'tip', name: 'Lunch' });
  for (const method of ['patch', 'delete']) {
    const body = { friendId, name: 'Changed' };
    await request(app)[method](path).send(body).expect(401);
    await second[method](path).send(body).expect(403);
    await browser[method](path).send({ ...body, friendId: otherId }).expect(404);
    await browser[method](recommendation + '/' + elsewhere.id).send({ ...body, friendId: foreign.id }).expect(403);
  }
  assert.deepEqual(await mine(browser), original);
  assert.deepEqual(await db.getRecsForFriend(foreign.id), [elsewhere]);
  await db.pool.query('UPDATE friends SET added_by_owner = true WHERE id = $1', [friendId]);
  const before = await read(browser);
  const seeded = before.profiles.flatMap(p => p.places).find(p => p.id === friendId);
  assert.equal(seeded.recommendations[0].id, undefined);
  await browser.post(recommendation).send({ friendId, name: 'New' }).expect(403);
  await browser.patch(path).send({ friendId, name: 'Changed' }).expect(403);
  await browser.delete(path).send({ friendId }).expect(403);
  assert.deepEqual(await read(browser), before);
});

test('malformed recommendation edits and missing or invalid IDs leave the profile intact', async () => {
  const { browser, friendId, path } = await withTip();
  const original = await mine(browser);
  for (const invalid of [
    {}, { name: ' ' }, { name: 'x'.repeat(161) }, { name: {} }, { category: 'unknown' },
    { note: 'x'.repeat(501) }, { note: ['oops'] }, { note: 'bad\0input' }, { url: 'https://example.com' },
  ]) {
    await browser.patch(path).send({ friendId, ...invalid }).expect(400);
  }
  for (const method of ['patch', 'delete']) {
    await browser[method](path).send({ name: 'Changed' }).expect(400);
    await browser[method](path).send({ friendId: -1, name: 'Changed' }).expect(400);
    for (const id of ['0', '1x', '1e0', '2147483648']) {
      await browser[method](recommendation + '/' + id).send({ friendId, name: 'Changed' }).expect(400);
    }
  }
  assert.deepEqual(await mine(browser), original);
});

test('tip edits honor the current invitation and pause, but the contributor can always withdraw a tip', async () => {
  const { browser, friendId, path } = await withTip();
  const token = randomBytes(32).toString('base64url');
  const atlas = await db.getAtlasByCode(process.env.JTERM_ATLAS_CODE);
  await db.rotateContributionToken(atlas.id, atlas.owner_id, createHash('sha256').update(token).digest('hex'));
  const body = { friendId, name: 'Updated' };
  await browser.patch(path).send(body).expect(403);
  await browser.patch(path).send({ ...body, contributionToken: 'expired' }).expect(403);
  await browser.patch(path).send({ ...body, contributionToken: token }).expect(200);
  await db.pool.query('UPDATE atlases SET contributions_locked = true WHERE id = $1', [atlas.id]);
  await browser.patch(path).send({ friendId, name: 'Ignored', contributionToken: token }).expect(423);
  const before = await mine(browser);
  const tips = before.places.find(p => p.id === friendId).recommendations;
  assert.equal(tips[0].name, body.name);
  await browser.delete(path).send({ friendId }).expect(200);
  tips.pop();
  assert.deepEqual(await mine(browser), before);
});

test('the atlas owner can correct both frequent-visit types without changing contact preferences', async () => {
  const browser = request.agent(app);
  const owner = request.agent(app);
  await browser.put(profile).send(person([mumbai, london])).expect(200);
  await owner.post('/api/jterm/claim-owner').send({ key: process.env.JTERM_ADMIN_KEY }).expect(200);
  const { name, places } = await mine(browser);
  for (const place of places) {
    const { city, country, lat, lng, pinType } = place;
    await owner.patch(`${atlasRoute}/friend/${place.id}`).send({
      name, city, country, lat, lng, pinType, note: 'Corrected.',
    }).expect(200);
  }
  const edited = await mine(browser);
  for (const place of places) {
    assert.deepEqual(edited.places.find(p => p.id === place.id), { ...place, note: 'Corrected.' });
  }
});

test('neither a contributor nor an owner can transfer consent and recommendations to another city', async () => {
  const browser = request.agent(app);
  const owner = request.agent(app);
  await browser.put(profile).send(person([mumbai])).expect(200);
  const { name, places: [{ id }] } = await mine(browser);
  await browser.post('/api/jterm/recommendation').send({
    friendId: id, category: 'do', name: 'Marine Drive',
  }).expect(200);
  const original = await mine(browser);
  await browser.put(profile).send(person([{ ...london, id }])).expect(400);
  await owner.post('/api/jterm/claim-owner').send({ key: process.env.JTERM_ADMIN_KEY }).expect(200);
  await owner.patch(`${atlasRoute}/friend/${id}`).send({ name, ...london }).expect(409);
  assert.deepEqual(await mine(browser), original);
});

test('legacy forms refuse ambiguous same-city pins without changing either entry', async () => {
  const browser = request.agent(app);
  const pinType = 'hometown';
  await browser.put(profile).send(person([{ ...mumbai, pinType }, { ...london, pinType }])).expect(200);
  // Simulate two legacy rows for the same place with different preferences.
  await db.pool.query('UPDATE friends SET city = $1, country = $2, lat = $3, lng = $4',
    [mumbai.city, mumbai.country, mumbai.lat, mumbai.lng]);
  const original = await mine(browser);
  assert.equal(original.places.length, 2);
  await browser.post('/api/jterm/join').send({
    name: original.name, location: mumbai.city, relationship: pinType, place: mumbai,
  }).expect(409);
  await browser.post(`${atlasRoute}/join-anon`).send({
    name: original.name, ...mumbai, pinType,
  }).expect(409);
  assert.deepEqual(await mine(browser), original);
});

test('foreign IDs cannot be edited or removed, including in a mixed batch', async () => {
  const first = request.agent(app);
  const second = request.agent(app);
  await first.put(profile).send(person([mumbai])).expect(200);
  await second.put(profile).send(person([london])).expect(200);
  const a = await mine(first);
  const b = await mine(second);
  const own = { ...mumbai, id: a.places[0].id, note: 'Should not persist' };
  const foreignId = b.places[0].id;
  await first.put(profile).send(person([own, { ...london, id: foreignId }])).expect(403);
  await first.put(profile).send(person([own], { removedIds: [foreignId] })).expect(403);
  assert.deepEqual(await mine(first), a);
  assert.deepEqual(await mine(second), b);
});

test('even the same contributor cannot move an entry from a different atlas', async () => {
  const browser = request.agent(app);
  await browser.put(profile).send(person([mumbai])).expect(200);
  const a = await mine(browser);
  const { session_id: session } = await db.getFriendById(a.places[0].id);
  const cohort = await db.getAtlasByCode(process.env.JTERM_ATLAS_CODE);
  const separate = await db.createAtlas('OTHER1', cohort.owner_id, 'Other group', 'Other atlas');
  const foreign = await db.addAnonymousFriend(separate.id, session, { ...london, name: 'Alex M.' });
  await browser.put(profile).send(person([{ ...london, id: foreign.id }])).expect(403);
  await browser.put(profile).send(person([], { removedIds: [foreign.id] })).expect(403);
  assert.deepEqual(await mine(browser), a);
  assert.equal((await db.getFriendById(foreign.id)).atlas_id, separate.id);
});

test('an invalid city or duplicate in a batch leaves the map untouched', async () => {
  const browser = request.agent(app);
  for (const invalid of [{ ...london, lat: 91 }, { ...london, pinType: 'unknown' }, mumbai]) {
    await browser.put(profile).send(person([mumbai, invalid])).expect(400);
  }
  assert.deepEqual((await read(browser)).profiles, []);
});

test('a contribution link permits a new profile but its secret stays out of the directory', async () => {
  const atlas = await db.getAtlasByCode(process.env.JTERM_ATLAS_CODE);
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('hex');
  await db.rotateContributionToken(atlas.id, atlas.owner_id, hash);
  const browser = request.agent(app);
  await browser.put(profile).send(person([mumbai])).expect(403);
  await browser.put(profile).send(person([mumbai], { contributionToken: 'incorrect' })).expect(403);
  await browser.post('/api/jterm/join').send({
    name: 'Alex M.', location: 'Mumbai', relationship: 'hometown', place: mumbai,
  }).expect(403);
  await browser.put(profile).send(person([mumbai], { contributionToken: token })).expect(200);
  const view = await read(browser);
  assert.equal(view.contributionTokenRequired, true);
  assert.equal(view.profiles.length, 1);
  assert.ok(!JSON.stringify(view).includes(token));
  assert.ok(!JSON.stringify(view).includes(hash));
});

test('a locked map rejects contributions, but permits withdrawing only your own listed entries', async () => {
  const browser = request.agent(app);
  await browser.put(profile).send(person([mumbai, london])).expect(200);
  const { id: originalId, places } = await mine(browser);
  const firstId = places.find(p => p.city === 'Mumbai').id;
  const secondId = places.find(p => p.city === 'London').id;
  await db.pool.query('UPDATE atlases SET contributions_locked = true WHERE code = $1',
    [process.env.JTERM_ATLAS_CODE]);
  assert.equal((await read(browser)).contributionsLocked, true);
  await request(app).put(profile).send(person([mumbai])).expect(423);
  await browser.put(profile).send(person([{ ...mumbai, id: firstId }])).expect(423);
  await browser.post('/api/jterm/recommendation').send({
    friendId: firstId, name: 'Marine Drive', category: 'do',
  }).expect(423);
  await browser.put(profile).send(person([], { removedIds: [firstId] })).expect(200);
  const remaining = await mine(browser);
  assert.equal(remaining.id, originalId);
  assert.deepEqual(remaining.places.map(p => p.id), [secondId]);
  await browser.put(profile).send(person([], { removedIds: [secondId] })).expect(200);
  assert.deepEqual((await read(browser)).profiles, []);
});

test('a name and city are enough to join without sharing any courses or groups', async () => {
  const browser = request.agent(app);
  await browser.put(profile).send({ name: 'Jordan', places: [london] }).expect(200);
  const saved = await mine(browser);
  assert.deepEqual(saved.courses, []);
  assert.deepEqual(saved.groups, []);
  assert.equal(saved.trip, '');
});

test('the directory returns trimmed, deduplicated labels only for the right profile', async () => {
  const browser = request.agent(app);
  const other = request.agent(app);
  const groups = ['Hiking club', 'Spring trip, Spain'];
  const courses = ['Design Studio', 'Music & Culture'];
  await browser.put(profile).send(person([london, mumbai], {
    groups: [' Hiking club ', 'Spring trip, Spain', 'HIKING CLUB'],
    courses: ['Design Studio', ' Music & Culture ', 'design studio'],
  })).expect(200);
  await other.put(profile).send(person([london], { trip: '' })).expect(200);
  const saved = await mine(browser);
  const visitor = await read(request(app));
  const listed = visitor.profiles.find(p => p.id === saved.id);
  assert.equal(listed.trip, groups[0]);
  assert.deepEqual(listed.groups, groups);
  assert.deepEqual(listed.courses, courses);
  const unrelated = visitor.profiles.find(p => p.id !== saved.id);
  assert.deepEqual(unrelated.groups, []);
  assert.deepEqual(unrelated.courses, []);
});

test('legacy trip labels survive a course-only edit and location changes', async () => {
  const browser = request.agent(app);
  await browser.put(profile).send(person([mumbai], { trip: 'Club A · Field trip, Canada' })).expect(200);
  // Simulate the on-disk format of a profile created before multi-label support.
  await db.pool.query('UPDATE friends SET jterm_groups = NULL, jterm_courses = NULL, jterm_trip = $1',
    ['Club A · Field trip, Canada']);
  const old = await mine(browser);
  assert.deepEqual(old.groups, ['Club A', 'Field trip, Canada']);
  assert.deepEqual(old.courses, []);
  const courses = ['Design Studio', 'Music & Culture'];
  await browser.put(profile).send({ name: old.name, places: [...old.places, london], courses }).expect(200);
  const edited = await mine(browser);
  assert.deepEqual(edited.groups, old.groups);
  assert.deepEqual(edited.courses, courses);
  const keep = edited.places.find(p => p.city === london.city);
  await browser.put(profile).send({
    name: old.name, places: [keep], removedIds: [old.places[0].id],
  }).expect(200);
  const remaining = await mine(browser);
  assert.deepEqual(remaining.places, [keep]);
  assert.deepEqual(remaining.groups, old.groups);
  assert.deepEqual(remaining.courses, courses);
});

test('an older client only changes the first group, and explicit empty lists clear all labels', async () => {
  const browser = request.agent(app);
  const groups = ['Club A', 'Club B'];
  const courses = ['Design Studio'];
  await browser.put(profile).send(person([london, mumbai], { groups, courses })).expect(200);
  const old = await mine(browser);
  const [place] = old.places;
  await browser.put(profile).send(person([place], { trip: old.trip })).expect(200);
  assert.deepEqual((await mine(browser)).groups, groups);
  await browser.put(profile).send(person([place], { trip: 'Club C' })).expect(200);
  const edited = await mine(browser);
  assert.deepEqual(edited.groups, ['Club C', 'Club B']);
  assert.equal(edited.trip, 'Club C');
  assert.deepEqual(edited.courses, courses);
  await browser.put(profile).send(person([place], { groups: [], courses: [] })).expect(200);
  const cleared = await mine(browser);
  assert.equal(cleared.trip, '');
  assert.deepEqual(cleared.groups, []);
  assert.deepEqual(cleared.courses, []);
  const byId = (a, b) => a.id - b.id;
  assert.deepEqual([...cleared.places].sort(byId), [...old.places].sort(byId));
});

test('label limits reject invalid edits atomically without losing places or recommendations', async () => {
  const browser = request.agent(app);
  const courses = Array.from({ length: 40 }, (_, i) => 'Course ' + i);
  const groups = Array.from({ length: 20 }, (_, i) => 'Group ' + i);
  courses[0] = 'a'.repeat(100);
  await browser.put(profile).send(person([london], { groups, courses })).expect(200);
  const { places: [place] } = await mine(browser);
  await browser.post('/api/jterm/recommendation').send({
    friendId: place.id, category: 'do', name: 'Museum',
  }).expect(200);
  const old = await mine(browser);
  assert.deepEqual(old.courses, courses);
  assert.deepEqual(old.groups, groups);
  assert.equal(old.places[0].recommendations.length, 1);
  for (const [field, labels] of Object.entries({ groups, courses })) {
    for (const invalid of ['single', {}, [false], [' '], ['a\nb'], ['a'.repeat(101)], [...labels, 'extra']]) {
      await browser.put(profile).send(person([place, mumbai], { [field]: invalid })).expect(400);
    }
  }
  assert.deepEqual(await mine(browser), old);
  await browser.put(profile).send(person([place], { groups: ['Club A'], courses: ['Studio'] })).expect(200);
  assert.deepEqual((await mine(browser)).places, old.places);
});

test('withdrawing a city on a paused map keeps the saved labels on any remaining legacy pin', async () => {
  const browser = request.agent(app);
  await browser.put(profile).send(person([london], {
    groups: ['Club A', 'Club B'], courses: ['Studio'],
  })).expect(200);
  const original = await mine(browser);
  await browser.post('/api/jterm/join').send({
    name: original.name, location: mumbai.city, relationship: 'hometown', place: mumbai,
  }).expect(200);
  const remaining = (await mine(browser)).places.find(p => p.city === mumbai.city);
  assert.ok(remaining);
  await db.pool.query('UPDATE atlases SET contributions_locked = true WHERE code = $1',
    [process.env.JTERM_ATLAS_CODE]);

  await browser.put(profile).send({
    name: 'Changed', trip: 'Changed', groups: ['Changed'], courses: ['Changed'],
    places: [], removedIds: [original.places[0].id],
  }).expect(200);
  const saved = await mine(browser);
  assert.deepEqual(saved, { ...original, places: [remaining] });
});

test('saving from an older tab preserves untouched tags, preferences, IDs and recommendations', async () => {
  const browser = request.agent(app);
  await browser.put(profile).send(person([mumbai])).expect(200);
  const stale = await mine(browser);
  const { id, city, country, lat, lng, pinType } = stale.places[0];
  await browser.put(profile).send({
    name: stale.name, places: [{ ...mumbai, id, meet: false, tips: true }],
    groups: ['Chile Trek', 'Cluster Y', 'J-Term'], courses: ['Negotiations'],
  }).expect(200);
  await browser.post(recommendation).send({
    friendId: id, category: 'do', name: 'Marine Drive', note: 'Go at sunset.',
  }).expect(200);
  const latest = await mine(browser);
  await browser.put(profile).send({
    name: stale.name, places: [{ id, city, country, lat, lng, pinType, note: 'Back in January.' }],
  }).expect(200);
  assert.deepEqual(await mine(browser), {
    ...latest, places: [{ ...latest.places[0], note: 'Back in January.' }],
  });
});

test('the CBS map and legacy links serve the same unindexed directory and preserve ownership', async () => {
  const browser = request.agent(app);
  await browser.put(profile).send(person([mumbai], { groups: ['Brazil GIP'], courses: ['Negotiations'] })).expect(200);
  const before = await mine(browser);
  for (const url of ['/cbs', '/cbs/', '/jterm?trip=Chile%20Trek', '/cbsj27/']) {
    const { text } = await browser.get(url).expect(200).expect('X-Robots-Tag', /noindex/);
    assert.match(text, /<title>Friend Atlas \| CBS<\/title>/);
    assert.match(text, /property="og:title" content="Friend Atlas for CBS · Made by Jesse Seitz ’27"/);
    const header = text.match(/<header>([\s\S]+?)<\/header>/)[1];
    assert.match(header, /id="creatorCredit" data-action="creator"/);
    assert.match(header, /by <b>Jesse Seitz<\/b> · CBS ’27/);
    assert.match(text, /property="og:url" content="[^"]+\/cbs"/);
    assert.match(text, /id="filterMenu" data-action="openFilters"/);
    assert.match(text, /id="activeTags"/);
    assert.doesNotMatch(text, /data-scope=|id="jtermTopic"|J-Term/);
    assert.deepEqual(await mine(browser), before);
  }
});
