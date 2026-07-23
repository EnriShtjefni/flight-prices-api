# Flight Prices API

A small HTTP API that reads live **Ryanair** flight prices for a route and date.

```
POST /flights
{ "departure": "DUB", "arrival": "STN", "departure_date": "2026-08-15" }
```

→ a JSON list of every flight on that day with its price, times and seats left.

---

## TL;DR — how it works

Ryanair's website has no public "give me the flights" API, but the site itself
obviously fetches that data from *somewhere*. The task is to find that
"somewhere" and call it. Inspecting the site's network traffic in **Chrome
DevTools → Network** shows the page calls one XHR while you pick a flight:

```
GET https://www.ryanair.com/api/booking/v4/en-gb/availability?Origin=DUB&Destination=STN&DateOut=2026-08-15&...
```

That endpoint returns **exactly** what we need. The catch: call it yourself and
you get

```
HTTP 409  {"message":"Availability declined"}
```

— it's behind bot-protection. This project handles that with a **two-tier**
strategy, and both tiers are working and tested:

| Tier | Source | Gets | How it beats the bot-wall |
|------|--------|------|---------------------------|
| **1 — primary** | `…/availability` | **all** flights on the date, full fares | drive a **real Chrome** (Playwright) to the booking page and intercept the XHR the page fires itself |
| **2 — fallback** | `services-api.ryanair.com/farfnd/…` | cheapest flight per day | a **different host that is _not_ bot-gated** — plain HTTPS, no browser |

The research write-up (how I got there, dead-ends included) is in
[The research](#the-research-what-the-task-is-really-testing) below.

---

## Quick start

Requires **Node ≥ 18** and **Google Chrome** installed (Playwright drives the
system Chrome — no browser download).

```bash
npm install
npm start                       # → http://localhost:3000
```

In another terminal:

```bash
curl -X POST localhost:3000/flights \
  -H 'content-type: application/json' \
  -d '{"departure":"DUB","arrival":"STN","departure_date":"2026-08-15"}'
```

There's also a smoke-test script covering the happy path + every error case:

```bash
bash scripts/test.sh
```

---

## API reference

### `POST /flights`

**Request body** (JSON)

| field | type | description |
|-------|------|-------------|
| `departure` | string | 3-letter IATA code of the departure airport (e.g. `DUB`) |
| `arrival` | string | 3-letter IATA code of the arrival airport (e.g. `STN`) |
| `departure_date` | string | departure date, `YYYY-MM-DD` |

**200 response**

```jsonc
{
  "departure": "DUB",
  "arrival": "STN",
  "departure_date": "2026-08-15",
  "currency": "EUR",
  "source": "ryanair-availability",   // or "ryanair-farfnd-fallback"
  "flight_count": 8,
  "flights": [
    {
      "flight_number": "FR292",
      "departure_airport": "DUB",
      "arrival_airport": "STN",
      "departure_time": "2026-08-15T22:00:00.000",
      "arrival_time": "2026-08-15T23:20:00.000",
      "departure_time_utc": "2026-08-15T21:00:00.000Z",
      "arrival_time_utc": "2026-08-15T22:20:00.000Z",
      "duration": "01:20",
      "price": 18.99,
      "currency": "EUR",
      "seats_left": null,          // null = Ryanair won't disclose the exact count
      "sold_out": false,
      "flight_key": "FR~ 292~ ~~DUB~08/15/2026 22:00~STN~08/15/2026 23:20~~"
    }
    // …
  ]
}
```

`currency` follows Ryanair's market for the route (EUR from Dublin, GBP from the
UK, …). `source` tells you which tier answered; when the fallback is used a
`fallback_reason` field is added too.

### Errors

| status | body | when |
|--------|------|------|
| `400` | `{"error":"invalid_request","details":[…]}` | bad/missing code, bad date format, past date, same origin & destination |
| `400` | `{"error":"unknown_airport","details":"…"}` | code isn't an active Ryanair airport |
| `400` | `{"error":"invalid_json"}` | body isn't valid JSON |
| `405` | `{"error":"method_not_allowed"}` | `/flights` with a verb other than POST |
| `502` | `{"error":"upstream_error"}` | both tiers failed (e.g. Ryanair down) |

### `GET /health`

`{"status":"ok","airports_loaded":true}`

---

## The research (what the task is really testing)

The brief says the goal is to **assess research skills**, and points at the usual
toolbox — Puppeteer/Playwright, a traffic-inspection tool, proxies — as hints.
Here's the actual path I took (I used **Chrome DevTools → Network** for the
inspection).

1. **There's no documented API.** Ryanair exposes no public flights API, so the
   data has to come from the same endpoints the website uses. So: watch the
   website's own traffic.

2. **Find the endpoint (the network-inspection step).** Loading the booking flow
   and watching XHR in **Chrome DevTools → Network** shows the price grid is
   populated by one call:
   `GET /api/booking/v4/{market}/availability?Origin=…&Destination=…&DateOut=…`.
   Its JSON response contains every flight for the date with a full fare
   breakdown — the ideal source.

3. **Reproducing it fails — and the failure is the interesting part.** Replaying
   that request with `curl` (even with browser-like headers, referer, origin and
   a warmed cookie jar) returns `409 {"message":"Availability declined"}`. So
   the endpoint is protected by server-side bot-detection, not by anything in
   the query string.

4. **The key insight — Ryanair runs two hosts with different protection.** While
   poking around I found the fare-finder service on a **separate host**,
   `services-api.ryanair.com/farfnd/v4/oneWayFares`, which answers plain `curl`
   with **no** bot-wall. It only returns the cheapest fare per day, but it's a
   reliable, dependency-free data source. That host split is the single most
   useful thing the research turned up.

5. **Getting the _complete_ data anyway — Playwright.** To get *all* flights I
   let a real browser do the work: Playwright launches the **system Chrome**,
   navigates to the booking URL, and I attach a `page.on('response')` listener
   that grabs the `availability` JSON the page fetches itself. Inside a genuine
   browser session the request passes the bot-check, and I read the parsed body
   straight off the wire — no HTML scraping, no brittle DOM selectors.

6. **Combine into graceful degradation.** Tier 1 (Playwright/availability) is
   tried first for complete data; if Chrome isn't available or the intercept
   times out, Tier 2 (farfnd) still returns a sensible answer. Verified by
   stubbing the browser launch to throw — the API transparently returns the
   farfnd result with a `fallback_reason`.

### Why intercept the XHR instead of scraping the DOM?

Scraping rendered HTML means fighting a React SPA, changing class names and
lazy-rendered rows. Intercepting the network response gives the **same
structured JSON the site's own code consumes** — stable field names, exact
prices, seat counts, UTC + local times — and it's an order of magnitude faster
and less brittle.

---

## Architecture

```
src/
  server.js      Express app · POST /flights · validation · error handling
  ryanair.js     data layer · availability (Playwright) + farfnd (fallback)
  airports.js    active-airport list (cached) for code validation
  constants.js   endpoints, UA, regexes, timeouts
scripts/
  probe.js       standalone: prove the Playwright intercept end-to-end
  test.sh        smoke test (happy path + all error cases)
```

- **Warm browser.** Chrome launches once and is reused; each request gets its
  own isolated `BrowserContext`. Warm requests return in ~2 s; only the first
  pays the launch cost.
- **Faster pages.** Images/media/fonts are aborted during navigation (scripts &
  styles kept so the anti-bot challenge still runs).
- **Input validation.** 3-letter codes, real calendar date, not in the past,
  origin ≠ destination, and a check against Ryanair's live active-airport list
  (fails open if that list can't be fetched, so it never blocks a good request).

---

## Limitations & further ideas

Things I'd do next, roughly in priority order — included per the brief's
invitation to note ideas even if not fully built:

- **Caching.** Prices for a `(route, date)` are stable for minutes. A short-TTL
  in-memory/Redis cache would cut latency and Ryanair load dramatically.
- **Replay the request in-context instead of intercepting.** Once a browser
  context has passed the bot-check, its cookies can be reused to call
  `availability` directly via `context.request.get(...)` for other dates —
  fewer full page loads. The natural evolution of Tier 1.
- **Concurrency & pooling.** A pool of warm contexts (or several browsers)
  behind a small queue to bound memory under load.
- **Proxies / rotation (the "Free Proxies" hint).** At volume Ryanair will rate-
  limit by IP. Routing browser traffic through rotating residential proxies, and
  randomising viewport/UA per context, is the standard mitigation. Left out here
  because it's an anti-abuse arms race, not core to the prototype.
- **Return legs & pax mix.** The availability call already supports `DateIn`,
  adults/teens/children/infants — trivial to expose as optional params.
- **Currency/market selection** via the locale in the booking URL.
- **Robustness.** Retry with backoff on a missed intercept; a headful fallback
  if headless ever starts getting challenged.

### A note on ethics/legality

This calls Ryanair's own endpoints for a small, on-demand lookup — the same
requests a normal user's browser makes. Anything production-scale should respect
their Terms of Use and rate limits, and ideally use an authorised fare
aggregator/GDS. Treat this as a research prototype.

---

## Tech

Node.js · Express · `playwright-core` (drives system Chrome, no bundled browser
download). Runtime dependencies kept to two.
