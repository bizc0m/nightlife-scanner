// Integration test against a running local API and its dedicated test database.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');

test('Scout, validation, permanence, révocation et expiration', async () => {
  assert.ok(process.env.SCOUT_TEST_DATABASE_URL, 'Set SCOUT_TEST_DATABASE_URL to the API test database.');
  const db = new Client({ connectionString: process.env.SCOUT_TEST_DATABASE_URL });
  await db.connect();
  const base = process.env.SCOUT_TEST_API || 'http://127.0.0.1:3001/api';
  const suffix = randomUUID().slice(0, 8);
  const userIds = [];
  const city = 'Scout-Test-' + suffix;
  const venue = { name: 'Le Signal ' + suffix, address: '12 rue du Lac', city, country: 'France',
    latitude: 45.9, longitude: 6.13 };
  function api(path, method, token, body) {
    return fetch(base + path, { method, headers: { 'Content-Type':'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  }
  async function account(role) {
    const username = role + suffix;
    const login = { email: username + '@example.invalid', password: randomUUID() };
    const signup = await api('/auth/register', 'POST', null, { ...login, username });
    assert.equal(signup.status, 201);
    const { user } = await signup.json();
    userIds.push(user.id);
    if (role === 'validator') await db.query("UPDATE users SET role='validator' WHERE id=$1", [user.id]);
    const session = await api('/auth/login', 'POST', null, login);
    return { username, token: (await session.json()).token };
  }
  try {
    const scout = await account('scout'), staff = await account('staff'), operator = await account('validator');
    assert.equal((await api('/scout/venues','POST',null,venue)).status,401);
    const scans = await Promise.all([1,2].map(() => api('/scout/venues','POST',scout.token,venue)));
    assert.deepEqual(scans.map(r=>r.status).sort(), [200,201]);
    const [first,second] = await Promise.all(scans.map(r=>r.json()));
    assert.equal(first.id,second.id);
    const id = first.id, prefix = '/scout/' + id;
    const list = async (url, token) => (await api(url,'GET',token)).json();
    const details = () => list(prefix+'/duty');
    const mapped = () => list('/establishments/city/'+city+'?validated_only=true');
    assert.equal((await mapped()).length,0);
    assert.equal((await api('/scout/nearby?lat=x&lon=6','GET')).status,400);
    assert.ok((await list('/scout/nearby?lat=45.90&lon=6.13')).some(row=>row.id===id));
    assert.ok((await list('/scout/pending',operator.token)).some(row=>row.id===id));
    const assign = t => api(prefix+'/assignment','PUT',t,{username: staff.username});
    assert.equal((await assign(scout.token)).status,403);
    assert.equal((await assign(operator.token)).status,204);
    assert.equal((await mapped())[0].help_until,null);
    const shift = (token,minutes) => api(prefix+'/duty','PUT',token,{minutes});
    assert.equal((await shift(scout.token,60)).status,403);
    assert.equal((await shift(staff.token,721)).status,400);
    assert.equal((await shift(staff.token,120)).status,200);
    assert.ok(Date.parse((await details()).until)>Date.now());
    assert.ok((await mapped())[0].help_until);
    assert.equal((await shift(staff.token,0)).status,200);
    assert.equal((await details()).until,null);
    await shift(staff.token,30);
    await db.query("UPDATE venue_duties SET available_until=now()-interval '1 second' WHERE establishment_id=$1",[id]);
    assert.equal((await details()).until,null);
    assert.equal((await mapped())[0].help_until,null);
    await shift(staff.token,120);
    assert.equal((await api(prefix+'/assignment','PUT',operator.token,{username:scout.username})).status,204);
    assert.equal((await details()).until,null);
    assert.equal((await shift(staff.token,120)).status,403);
  } finally {
    await db.query('DELETE FROM establishments WHERE city_id IN (SELECT id FROM cities WHERE name=$1)',[city]);
    await db.query('DELETE FROM cities WHERE name=$1',[city]);
    await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[userIds]);
    await db.end();
  }
});
