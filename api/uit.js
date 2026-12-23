// Heldenshop: /api/uit, de uitgang naar bol met een eigen kliklog (kl-1, 28 september 2026; hier uitgerold op 6 oktober 2026 volgens het recept in claude/affiliate-doorlichting-2026-09.md, M7).
//
// WAAROM. bol telt elke aanroep van partner.bol.com als klik, ook onze eigen controles, en
// Vercel Analytics mist bezoekers met een adblocker. Elke productkaart en tekstlink gaat daarom
// via dit adres: /api/uit?naar=<partnerlink>. Deze functie meldt de klik bij de datakraan
// (/klik/log, met een eigen sitetoken, nooit de hoofdsleutel) en stuurt de bezoeker met een
// 302 door naar precies dezelfde partnerlink als voorheen.
// Plan en leesregels: claude/affiliate-doorlichting-2026-09.md (M7) in de kennisbank.
//
// ROBOTKLIKS (rk-1, 23 december 2026, ja van Cars op 22 december 15:33). Een bezoeker klikt altijd
// vanaf een pagina van deze site. Een klik zonder zo'n pagina ervoor, of van een robot die zichzelf
// noemt (ROBOT_UA), gaat naar hetzelfde product bij bol maar ZONDER partnercode: bol telt
// hem dan niet als klik van ons. Het kliklog blijft alles tellen. Aanleiding: op Heldenshop waren
// 2.319 van de 2.391 kliks in 28 dagen van robots, en die gingen allemaal met partnercode naar bol.
// Laat een browser de verwijzer weg (privacyinstelling), dan zegt Sec-Fetch-Site nog dat de klik van
// de eigen site kwam; die telt als bezoeker, met pagina "/onbekend" in het log.
// Een kale bol-url als antwoord op een losse aanroep van dit adres is dus goed, geen kapotte link.
// Toets: gereedschap/robotklik-test.mjs in de kennisbank. Regels: claude/mandaten.md, v166.
//
// Deze site heeft geen package.json met type module: CommonJS, net als api/products.js.
// Omgevingsvariabele in Vercel: KLIK_TOKEN (uit /klik/token?site=heldenshop.nl op de datakraan).
// Ontbreekt hij, dan wordt er niets gelogd en werkt de doorverwijzing gewoon.
//
// Eigen apparaat aanmelden: open éénmalig /api/uit?registreer=<naam> op dat apparaat; de hash
// van het adres gaat naar /klik/eigen en kliks vanaf dat apparaat tellen daarna als eigen.
// Geen IP-adres verlaat deze functie: alleen sha256(ip + token), 16 tekens.

const { createHash } = require('node:crypto');

const SITE_ID = process.env.BOL_SITE_ID || '1528404';
const HOST = 'heldenshop.nl';
const KRAAN = 'https://stocers-datakraan.carsbijlstra.workers.dev';

// Robots die zichzelf noemen. Bewust zonder het kale woord bot: dat zit ook in telefoons (CUBOT).
const ROBOT_UA = /\+https?:|compatible;|headless|spider|crawl|facebookexternalhit|lighthouse|\b(?:python|curl|wget)\b/i;

// Hetzelfde product, zonder partnercode. Alleen naar bol zelf: dit adres mag nooit een open
// doorverwijzer naar een andere site worden.
function zonderPartnercode(naar) {
  try {
    const doel = new URL(new URL(naar).searchParams.get('url'));
    if (doel.origin === 'https://www.bol.com' || doel.origin === 'https://bol.com') return doel.href;
  } catch (e) {}
  return 'https://www.bol.com/';
}

function hashIp(ip, token) {
  return createHash('sha256').update(String(ip || '') + '|' + String(token || '')).digest('hex').slice(0, 16);
}

async function meld(pad, params, token) {
  const u = new URL(KRAAN + pad);
  u.searchParams.set('site', HOST);
  u.searchParams.set('t', token);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, String(v));
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 1500);
  try { return await fetch(u.toString(), { signal: ac.signal, headers: { Accept: 'application/json' } }); }
  finally { clearTimeout(timer); }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const token = process.env.KLIK_TOKEN || '';
  const ipRaw = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || '';
  const ipHash = hashIp(ipRaw, token);

  // Eigen apparaat aanmelden (geen doorverwijzing, geen klik).
  const registreer = req.query && req.query.registreer;
  if (registreer) {
    let uitkomst = 'geen KLIK_TOKEN, niets aangemeld';
    if (token) {
      try { const r = await meld('/klik/eigen', { ip: ipHash, naam: String(registreer).slice(0, 40) }, token); uitkomst = r.ok ? 'aangemeld als ' + String(registreer).slice(0, 40) : 'de kraan gaf ' + r.status; }
      catch (e) { uitkomst = 'de kraan was niet bereikbaar'; }
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Eigen apparaat: ' + uitkomst + '. Kliks vanaf dit apparaat tellen voortaan als eigen, niet als bezoeker.');
    return;
  }

  const naar = String((req.query && req.query.naar) || '');
  const geldig = naar.startsWith('https://partner.bol.com/click/click?') && new RegExp('[?&]s=' + SITE_ID + '(&|$)').test(naar);
  if (!geldig) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Ongeldige link.');
    return;
  }
  let subid = '', product = '';
  try {
    const u = new URL(naar);
    subid = u.searchParams.get('subid') || '';
    const doel = u.searchParams.get('url') || '';
    product = (doel.match(/\/(\d{7,16})\/?(?:[?#]|$)/) || [])[1] || '';
  } catch (e) {}
  // De pagina waar de klik vandaan kwam. Een adres onder /api/ is geen pagina: sommige robots geven
  // dit adres zelf op als verwijzer.
  const ref = String(req.headers['referer'] || '');
  let pad = '';
  if (ref) {
    try { const ru = new URL(ref); if ((ru.hostname === HOST || ru.hostname.endsWith('.' + HOST)) && !ru.pathname.startsWith('/api/')) pad = ru.pathname; } catch (e) {}
  } else if (req.headers['sec-fetch-site'] === 'same-origin') {
    pad = '/onbekend';
  }
  const uaVol = String(req.headers['user-agent'] || '');
  const ua = uaVol.slice(0, 120);
  const robot = !pad || ROBOT_UA.test(uaVol);

  if (token) {
    try { await meld('/klik/log', { subid, p: product, pad, r: pad ? '' : ref.slice(0, 120), ua, ip: ipHash }, token); }
    catch (e) { /* het log mag de bezoeker nooit ophouden */ }
  }
  res.statusCode = 302;
  res.setHeader('Location', robot ? zonderPartnercode(naar) : naar);
  res.end();
};
