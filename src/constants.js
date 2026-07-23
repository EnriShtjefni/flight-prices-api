// Shared constants for the Ryanair data layer.
module.exports = {
  // A normal desktop-Chrome UA. The farfnd host and the airports endpoint are
  // happy with this; the availability endpoint is driven by a *real* Chrome
  // (Playwright) so this UA is only used for the plain-HTTP calls.
  UA:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
    'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',

  // Ryanair's own frontend calls this XHR while you sit on the "select flight"
  // page. Matches e.g. /api/booking/v4/en-gb/availability?...
  AVAIL_RE: /\/api\/booking\/v\d+\/[\w-]+\/availability/,

  ENDPOINTS: {
    airports: 'https://www.ryanair.com/api/views/locate/5/airports/en/active',
    farfnd: 'https://services-api.ryanair.com/farfnd/v4/oneWayFares',
    bookingSelect: 'https://www.ryanair.com/gb/en/trip/flights/select',
  },

  // How long we wait for the in-browser availability XHR before giving up and
  // falling back to the plain-HTTP farfnd endpoint.
  NAV_TIMEOUT_MS: 45000,
  AVAIL_TIMEOUT_MS: 35000,
};
