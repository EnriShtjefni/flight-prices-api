// Flight Prices API — single endpoint POST /flights.
// See README.md for the research write-up behind the data layer.
const express = require('express');
const { getFlights, closeBrowser } = require('./ryanair');
const airports = require('./airports');

const app = express();
app.use(express.json());

const CODE_RE = /^[A-Za-z]{3}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Validate + normalize the request body. Returns cleaned fields and a list of
// human-readable errors (empty when valid).
function validate(body) {
  const errors = [];
  const departure = String(body.departure || '').trim().toUpperCase();
  const arrival = String(body.arrival || '').trim().toUpperCase();
  const departure_date = String(body.departure_date || '').trim();

  if (!CODE_RE.test(departure)) errors.push('`departure` must be a 3-letter IATA airport code');
  if (!CODE_RE.test(arrival)) errors.push('`arrival` must be a 3-letter IATA airport code');
  if (CODE_RE.test(departure) && departure === arrival) {
    errors.push('`departure` and `arrival` must be different airports');
  }

  if (!DATE_RE.test(departure_date)) {
    errors.push("`departure_date` must be a date in 'YYYY-MM-DD' format");
  } else {
    const d = new Date(`${departure_date}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== departure_date) {
      errors.push('`departure_date` is not a real calendar date');
    } else {
      const today = new Date();
      today.setUTCHours(0, 0, 0, 0);
      if (d < today) errors.push('`departure_date` is in the past');
    }
  }

  return { departure, arrival, departure_date, errors };
}

app.post('/flights', async (req, res) => {
  const { departure, arrival, departure_date, errors } = validate(req.body || {});
  if (errors.length) {
    return res.status(400).json({ error: 'invalid_request', details: errors });
  }

  // Cheap sanity check against the active-airport list (fails open on cold cache).
  if (airports.ready()) {
    const unknown = [departure, arrival].filter((c) => !airports.isValidAirport(c));
    if (unknown.length) {
      return res.status(400).json({
        error: 'unknown_airport',
        details: `Not active Ryanair airport code(s): ${unknown.join(', ')}`,
      });
    }
  }

  try {
    const { source, currency, flights, fallback_reason } = await getFlights({
      departure,
      arrival,
      departureDate: departure_date,
    });

    // Chronological order.
    flights.sort((a, b) =>
      String(a.departure_time || '').localeCompare(String(b.departure_time || '')),
    );

    return res.json({
      departure,
      arrival,
      departure_date,
      currency,
      source,
      ...(fallback_reason ? { fallback_reason } : {}),
      flight_count: flights.length,
      flights,
    });
  } catch (err) {
    console.error('[flights] upstream error:', err);
    return res.status(502).json({ error: 'upstream_error', message: err.message });
  }
});

app.get('/health', (_req, res) => res.json({ status: 'ok', airports_loaded: airports.ready() }));

// Right path, wrong verb → 405.
app.all('/flights', (_req, res) =>
  res.status(405).json({ error: 'method_not_allowed', message: 'Use POST /flights' }),
);

// Unknown route.
app.use((_req, res) => res.status(404).json({ error: 'not_found' }));

// JSON parse failures and anything else unhandled.
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'invalid_json', message: 'Request body is not valid JSON' });
  }
  console.error('[server] unhandled error:', err);
  return res.status(500).json({ error: 'internal_error', message: err.message });
});

const PORT = process.env.PORT || 3000;
const server = app.listen(PORT, () => {
  console.log(`Flight Prices API listening on http://localhost:${PORT}`);
  console.log(`Try: curl -X POST localhost:${PORT}/flights -H 'content-type: application/json' \\`);
  console.log(`     -d '{"departure":"DUB","arrival":"STN","departure_date":"2026-08-15"}'`);
  airports.ensure(); // warm the airport cache in the background
});

async function shutdown() {
  console.log('\nshutting down…');
  await closeBrowser();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = app;
