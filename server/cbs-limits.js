'use strict';

const { createHmac, randomBytes } = require('node:crypto');
const { isIPv6 } = require('node:net');

// The server already sets Express's proxy policy. Use req.ip, never a raw header.
function network(ip) {
  const address = String(ip || 'unknown').split('%')[0];
  if (!isIPv6(address)) return address;
  if (/^::ffff:\d+\./i.test(address)) return address.slice(7);
  // Canonicalize compressed IPv6 addresses and group temporary addresses by /64.
  const host = new URL('http://[' + address + ']/').hostname.slice(1, -1);
  const [left, right] = host.split('::');
  const words = left ? left.split(':') : [];
  if (right !== undefined) {
    const tail = right ? right.split(':') : [];
    words.push(...Array(8 - words.length - tail.length).fill('0'), ...tail);
  }
  return words.slice(0, 4).join(':');
}

// One short-lived set of counters per Node process. Keys are salted so no
// session cookies or IP addresses are retained here. No database migration.
function createLimits(now = () => performance.now()) {
  const secret = randomBytes(32);
  const refill = new Map();
  let sweepAt = 0;
  return function reserve({ atlasId, ip, session, joining = false, tips = 0 }) {
    const time = now();
    if (time >= sweepAt) {
      for (const [key, fullAt] of refill) if (time >= fullAt) refill.delete(key);
      sweepAt = time + 30000;
    }
    // A bucket stores when it will next be full. Each use pushes that time
    // forward by one interval. Check the entire batch before charging anything.
    const pending = [];
    function fits(kind, identity, capacity, interval, units) {
      const key = createHmac('sha256', secret)
        .update(JSON.stringify([atlasId, kind, identity])).digest('hex');
      const fullAt = Math.max(time, refill.get(key) || 0) + units * interval;
      if (fullAt > time + capacity * interval) return false;
      pending.push([key, fullAt]);
      return true;
    }
    const source = network(ip);
    // A group on campus Wi-Fi can join together. A single profile may include
    // several cities, but only consumes one signup.
    if (joining && !fits('signup', source, 15, 10000, 1)) return false;
    if (tips > 0) {
      // Older forms can bundle more than eight tips in one submission. Treat
      // those as a full personal burst while counting each tip on the network.
      if (!fits('author', session, 8, 5000, Math.min(tips, 8))) return false;
      if (!fits('tips', source, 40, 1500, tips)) return false;
    }
    for (const [key, fullAt] of pending) {
      if (refill.size >= 20000 && !refill.has(key)) refill.delete(refill.keys().next().value);
      refill.set(key, fullAt);
    }
    return true;
  };
}

function slowDown(res) {
  res.set('Retry-After', '60');
  res.set('Cache-Control', 'private, no-store');
  return res.status(429).json({ error: 'Lots of additions just now. Wait a minute, then try saving again.' });
}

module.exports = { createLimits, reserve: createLimits(), slowDown };
