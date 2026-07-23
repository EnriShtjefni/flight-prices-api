// Active-airport lookup, used to validate inbound IATA codes before we spend a
// browser launch on a route that cannot exist. Ryanair publishes the full list
// of active airports as a static JSON document, so we cache it in-process.
const { UA, ENDPOINTS } = require('./constants');

const TTL_MS = 24 * 60 * 60 * 1000; // refresh once a day
let codes = null; // Set<string>
let loadedAt = 0;
let loading = null;

async function load() {
  const res = await fetch(ENDPOINTS.airports, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`airports HTTP ${res.status}`);
  const list = await res.json();
  const nextCodes = new Set();
  for (const a of list) {
    if (a && a.code) nextCodes.add(a.code);
  }
  codes = nextCodes;
  loadedAt = Date.now();
  return codes;
}

// Kick off a load (deduped) and swallow failures so the API keeps working even
// if this side-lookup is temporarily unavailable — validation then fails open.
function ensure() {
  if (codes && Date.now() - loadedAt < TTL_MS) return Promise.resolve();
  if (!loading) {
    loading = load()
      .catch((err) => {
        console.error('[airports] load failed, validation will fail open:', err.message);
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

// True once we have a cached list. When false, isValidAirport() fails open.
function ready() {
  return !!codes;
}

function isValidAirport(code) {
  if (!codes) return true; // fail open — don't block requests on a cold cache
  return codes.has(code);
}

module.exports = { ensure, ready, isValidAirport };
