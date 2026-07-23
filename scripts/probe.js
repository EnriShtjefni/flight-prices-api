// Probe: can a real Chrome session reach the anti-bot-gated availability XHR?
const { chromium } = require('playwright-core');

function bookingUrl({ origin, dest, dateOut }) {
  const p = new URLSearchParams({
    adults: '1', teens: '0', children: '0', infants: '0',
    dateOut, dateIn: '', isConnectedFlight: 'false', isReturn: 'false',
    discount: '0', promoCode: '', originIata: origin, destinationIata: dest,
    tpAdults: '1', tpTeens: '0', tpChildren: '0', tpInfants: '0',
    tpStartDate: dateOut, tpEndDate: '', tpDiscount: '0', tpPromoCode: '',
    tpOriginIata: origin, tpDestinationIata: dest,
  });
  return `https://www.ryanair.com/gb/en/trip/flights/select?${p.toString()}`;
}

(async () => {
  const origin = 'DUB', dest = 'STN', dateOut = '2026-08-15';
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const ctx = await browser.newContext({
    locale: 'en-GB',
    viewport: { width: 1280, height: 900 },
  });
  const page = await ctx.newPage();

  let captured = null;
  const gotIt = new Promise((resolve) => {
    page.on('response', async (res) => {
      const u = res.url();
      if (/\/api\/booking\/v\d+\/[\w-]+\/availability/.test(u)) {
        console.log('  [seen availability XHR]', res.status(), u.slice(0, 90));
        if (res.status() === 200) {
          try { captured = await res.json(); resolve(true); } catch (e) { console.log('  json err', e.message); }
        }
      }
    });
  });

  console.log('navigating to booking page...');
  await page.goto(bookingUrl({ origin, dest, dateOut }), { waitUntil: 'commit', timeout: 45000 });

  const ok = await Promise.race([
    gotIt,
    new Promise((r) => setTimeout(() => r(false), 40000)),
  ]);

  if (ok && captured) {
    const trip = captured.trips?.[0];
    const dates = trip?.dates || [];
    const day = dates.find(d => (d.dateOut||'').startsWith(dateOut)) || dates[0];
    const flights = day?.flights || [];
    console.log(`\n✅ CAPTURED availability. currency=${captured.currency} flights on ${dateOut}: ${flights.length}`);
    flights.slice(0, 8).forEach(f => {
      const fare = f.regularFare?.fares?.[0]?.amount ?? f.faresLeft;
      console.log(`   ${f.flightNumber}  ${f.time?.[0]} -> ${f.time?.[1]}  ${fare} ${captured.currency}  seatsLeft=${f.faresLeft}`);
    });
  } else {
    console.log('\n❌ did not capture a 200 availability response in time');
  }
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
