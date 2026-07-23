// ---------------------------------------------------------------------------
// Ryanair data layer
//
// Two ways to read prices, tried in order:
//
//   1. availability  (primary, complete)
//      Ryanair's booking frontend calls
//        GET /api/booking/v4/{market}/availability?...
//      which returns EVERY flight on the date with full fares. Hitting it with
//      curl returns `409 {"message":"Availability declined"}` — it's behind
//      bot-protection. The fix that came out of inspecting the site's traffic
//      (Chrome DevTools -> Network): drive a REAL Chrome to the booking page with
//      Playwright and intercept the XHR the page fires itself. Inside a genuine
//      browser session the request passes and we read the JSON straight off the
//      wire.
//
//   2. farfnd  (fallback, no browser)
//      services-api.ryanair.com/farfnd/v4/oneWayFares is a *different* host that
//      is NOT bot-gated. It only returns the cheapest fare per day (one flight),
//      but it needs no browser and always answers — a good degraded mode when
//      Chrome/Playwright is unavailable.
// ---------------------------------------------------------------------------
const { chromium } = require('playwright-core');
const { UA, AVAIL_RE, ENDPOINTS, NAV_TIMEOUT_MS, AVAIL_TIMEOUT_MS } = require('./constants');

// --- shared browser -------------------------------------------------------
// Launch Chrome once and reuse it; each request gets its own context so cookies
// and state never bleed across requests.
let browserPromise = null;

function getBrowser() {
  if (!browserPromise) {
    browserPromise = chromium
      .launch({
        channel: 'chrome', // use the system Google Chrome — no browser download
        headless: true,
        args: ['--disable-blink-features=AutomationControlled'],
      })
      .catch((err) => {
        browserPromise = null; // allow a later retry
        throw err;
      });
  }
  return browserPromise;
}

async function closeBrowser() {
  if (browserPromise) {
    try {
      const b = await browserPromise;
      await b.close();
    } catch {
      /* ignore */
    }
    browserPromise = null;
  }
}

// Build the "select flight" URL exactly like the site does when you search a
// one-way trip. Navigating here makes the SPA fire the availability XHR.
function bookingUrl({ origin, dest, dateOut, adults = 1 }) {
  const q = new URLSearchParams({
    adults: String(adults), teens: '0', children: '0', infants: '0',
    dateOut, dateIn: '', isConnectedFlight: 'false', isReturn: 'false',
    discount: '0', promoCode: '', originIata: origin, destinationIata: dest,
    tpAdults: String(adults), tpTeens: '0', tpChildren: '0', tpInfants: '0',
    tpStartDate: dateOut, tpEndDate: '', tpDiscount: '0', tpPromoCode: '',
    tpOriginIata: origin, tpDestinationIata: dest,
  });
  return `${ENDPOINTS.bookingSelect}?${q.toString()}`;
}

// --- primary: intercept the in-browser availability XHR -------------------
async function fetchAvailability({ origin, dest, dateOut, adults = 1 }) {
  const browser = await getBrowser();
  const ctx = await browser.newContext({
    locale: 'en-GB',
    viewport: { width: 1280, height: 900 },
  });
  try {
    const page = await ctx.newPage();

    // Drop images/media/fonts to speed the page up. Scripts & styles are kept
    // so the anti-bot challenge still runs.
    await page.route('**/*', (route) => {
      const t = route.request().resourceType();
      if (t === 'image' || t === 'media' || t === 'font') return route.abort();
      return route.continue();
    });

    const captured = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('timed out waiting for availability response')),
        AVAIL_TIMEOUT_MS,
      );
      page.on('response', async (res) => {
        if (!AVAIL_RE.test(res.url())) return;
        if (res.status() !== 200) return; // keep waiting through any non-200
        try {
          const json = await res.json();
          clearTimeout(timer);
          resolve(json);
        } catch {
          /* body not ready / not json — keep waiting */
        }
      });
    });

    await page.goto(bookingUrl({ origin, dest, dateOut, adults }), {
      waitUntil: 'commit',
      timeout: NAV_TIMEOUT_MS,
    });

    return await captured;
  } finally {
    await ctx.close(); // close context+page, keep the browser warm
  }
}

// The availability payload carries a flex window of dates around the one we
// asked for, so pick the exact requested day and map its flights.
function normalizeAvailability(raw, dateOut) {
  const currency = raw.currency || 'EUR';
  const trip = (raw.trips && raw.trips[0]) || {};
  const dates = trip.dates || [];
  const day = dates.find((d) => String(d.dateOut).slice(0, 10) === dateOut);

  const flights = (day?.flights || []).map((f) => {
    const fare = f.regularFare && f.regularFare.fares && f.regularFare.fares[0];
    const seats = typeof f.faresLeft === 'number' && f.faresLeft >= 0 ? f.faresLeft : null;
    return {
      flight_number: String(f.flightNumber || '').replace(/\s+/g, ''),
      departure_airport: trip.origin,
      arrival_airport: trip.destination,
      departure_time: (f.time && f.time[0]) || null,
      arrival_time: (f.time && f.time[1]) || null,
      departure_time_utc: (f.timeUTC && f.timeUTC[0]) || null,
      arrival_time_utc: (f.timeUTC && f.timeUTC[1]) || null,
      duration: f.duration || null,
      price: fare ? fare.amount : null,
      currency,
      seats_left: seats, // Ryanair sends -1 when it won't disclose the count
      sold_out: !fare,
      flight_key: (f.flightKey && f.flightKey.trim()) || null,
    };
  });

  return { currency, flights };
}

// --- fallback: plain HTTP to the un-gated farfnd host ---------------------
async function fetchFareFinder({ origin, dest, dateOut, currency = 'EUR' }) {
  const q = new URLSearchParams({
    departureAirportIataCode: origin,
    arrivalAirportIataCode: dest,
    outboundDepartureDateFrom: dateOut,
    outboundDepartureDateTo: dateOut,
    currency,
  });
  const res = await fetch(`${ENDPOINTS.farfnd}?${q.toString()}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`farfnd HTTP ${res.status}`);
  const data = await res.json();

  const flights = (data.fares || []).map((x) => {
    const o = x.outbound || {};
    return {
      flight_number: String(o.flightNumber || '').replace(/\s+/g, ''),
      departure_airport: o.departureAirport && o.departureAirport.iataCode,
      arrival_airport: o.arrivalAirport && o.arrivalAirport.iataCode,
      departure_time: o.departureDate || null,
      arrival_time: o.arrivalDate || null,
      departure_time_utc: null,
      arrival_time_utc: null,
      duration: null,
      price: o.price ? o.price.value : null,
      currency: (o.price && o.price.currencyCode) || currency,
      seats_left: null,
      sold_out: !!o.soldOut,
      flight_key: (o.flightKey && o.flightKey.trim()) || null,
    };
  });

  return { currency: (flights[0] && flights[0].currency) || currency, flights };
}

// --- public entry point ---------------------------------------------------
async function getFlights({ departure, arrival, departureDate, adults = 1 }) {
  try {
    const raw = await fetchAvailability({
      origin: departure,
      dest: arrival,
      dateOut: departureDate,
      adults,
    });
    const { currency, flights } = normalizeAvailability(raw, departureDate);
    return { source: 'ryanair-availability', currency, flights };
  } catch (err) {
    console.warn(`[ryanair] availability failed (${err.message}); falling back to farfnd`);
    const { currency, flights } = await fetchFareFinder({
      origin: departure,
      dest: arrival,
      dateOut: departureDate,
    });
    return {
      source: 'ryanair-farfnd-fallback',
      currency,
      flights,
      fallback_reason: err.message,
    };
  }
}

module.exports = {
  getFlights,
  fetchAvailability,
  fetchFareFinder,
  normalizeAvailability,
  closeBrowser,
};
