// Sydney geography: everything the scraper needs to decide whether a lead is
// somewhere Human Studios can actually meet in person.

// Greater Sydney metro (excludes Central Coast, Blue Mountains, Wollongong).
export const GREATER_SYDNEY_BBOX = { south: -34.12, west: 150.60, north: -33.55, east: 151.35 };

function bboxAround(lat, lng, km) {
  const dLat = km / 111;
  const dLng = km / (111 * Math.cos((lat * Math.PI) / 180));
  return { south: lat - dLat, north: lat + dLat, west: lng - dLng, east: lng + dLng };
}

// Selectable search areas. Brand studios and HQs cluster in the inner south
// (Alexandria, Rosebery, Waterloo), the eastern suburbs and Surry Hills.
export const AREAS = {
  all: { label: 'All of Greater Sydney', center: [-33.8688, 151.2093], bbox: GREATER_SYDNEY_BBOX, query: 'Sydney' },
  cbd: { label: 'CBD, The Rocks & Barangaroo', center: [-33.8688, 151.2070], km: 1.8, query: 'Sydney CBD' },
  inner_east: { label: 'Surry Hills, Darlinghurst & Potts Point', center: [-33.8800, 151.2160], km: 1.7, query: 'Surry Hills' },
  east: { label: 'Paddington, Woollahra, Double Bay & Bondi', center: [-33.8850, 151.2500], km: 3.6, query: 'Paddington' },
  inner_south: { label: 'Alexandria, Waterloo, Rosebery & Redfern', center: [-33.9030, 151.1990], km: 2.8, query: 'Alexandria' },
  inner_west: { label: 'Newtown, Glebe, Marrickville & Balmain', center: [-33.8850, 151.1650], km: 3.8, query: 'Inner West Sydney' },
  lower_north: { label: 'North Sydney, Mosman & Chatswood', center: [-33.8250, 151.2150], km: 4.2, query: 'North Sydney' },
  northern_beaches: { label: 'Northern Beaches (Manly to Palm Beach)', center: [-33.7200, 151.2850], km: 10, query: 'Northern Beaches Sydney' },
  west: { label: 'Parramatta, Olympic Park & Silverwater', center: [-33.8250, 151.0300], km: 8, query: 'Parramatta' },
  south: { label: 'St George & Sutherland Shire', center: [-33.9900, 151.1100], km: 9, query: 'Sutherland Shire' },
  outer: { label: 'Outer west & south-west', center: [-33.8500, 150.8600], km: 18, query: 'Western Sydney' },
};
for (const a of Object.values(AREAS)) {
  if (!a.bbox) a.bbox = bboxAround(a.center[0], a.center[1], a.km);
}

export function areaKeys(selected) {
  const keys = (selected || []).filter((k) => AREAS[k]);
  if (!keys.length || keys.includes('all')) return ['all'];
  return keys;
}

export function inBbox(lat, lng, b = GREATER_SYDNEY_BBOX) {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east;
}

// Greater Sydney postcode ranges (street + PO Box ranges).
const POSTCODE_RANGES = [[2000, 2249], [2555, 2574], [2740, 2774], [1100, 1299], [1300, 1499], [1630, 1890]];

export function postcodeIsSydney(pc) {
  const n = Number(pc);
  return Number.isInteger(n) && POSTCODE_RANGES.some(([a, b]) => n >= a && n <= b);
}

export const SUBURBS = [
  'Sydney', 'Sydney CBD', 'Haymarket', 'The Rocks', 'Millers Point', 'Dawes Point', 'Barangaroo', 'Ultimo',
  'Pyrmont', 'Darling Harbour', 'Chippendale', 'Darlington', 'Redfern', 'Waterloo', 'Zetland', 'Rosebery',
  'Alexandria', 'Beaconsfield', 'Erskineville', 'Eveleigh', 'Newtown', 'Camperdown', 'Glebe', 'Forest Lodge',
  'Annandale', 'Surry Hills', 'Darlinghurst', 'Woolloomooloo', 'Potts Point', 'Elizabeth Bay', 'Rushcutters Bay',
  'Kings Cross', 'Paddington', 'Moore Park', 'Centennial Park', 'Edgecliff', 'Darling Point', 'Double Bay',
  'Point Piper', 'Woollahra', 'Bellevue Hill', 'Rose Bay', 'Vaucluse', 'Watsons Bay', 'Dover Heights',
  'North Bondi', 'Bondi', 'Bondi Beach', 'Bondi Junction', 'Bronte', 'Tamarama', 'Waverley', 'Queens Park',
  'Clovelly', 'Coogee', 'Randwick', 'Kensington', 'Kingsford', 'Maroubra', 'Matraville', 'Malabar', 'Little Bay',
  'La Perouse', 'Daceyville', 'Pagewood', 'Eastgardens', 'Hillsdale', 'Banksmeadow', 'Botany', 'Mascot',
  'Eastlakes', 'Leichhardt', 'Lilyfield', 'Rozelle', 'Balmain', 'Balmain East', 'Birchgrove', 'Drummoyne',
  'Five Dock', 'Haberfield', 'Ashfield', 'Summer Hill', 'Lewisham', 'Petersham', 'Stanmore', 'Enmore',
  'Marrickville', 'Dulwich Hill', 'Sydenham', 'Tempe', 'St Peters', 'Croydon', 'Burwood', 'Strathfield',
  'Concord', 'Rhodes', 'Abbotsford', 'Chiswick', 'Russell Lea', 'Homebush', 'Flemington', 'North Sydney',
  'Milsons Point', 'Kirribilli', 'Lavender Bay', 'McMahons Point', 'Waverton', 'Wollstonecraft', 'Crows Nest',
  'St Leonards', 'Greenwich', 'Naremburn', 'Cammeray', 'Neutral Bay', 'Cremorne', 'Cremorne Point', 'Mosman',
  'Clifton Gardens', 'Balmoral', 'Northbridge', 'Castlecrag', 'Willoughby', 'Artarmon', 'Chatswood', 'Lane Cove',
  'Longueville', 'Riverview', 'Hunters Hill', 'Gladesville', 'Ryde', 'Putney', 'Meadowbank', 'West Ryde',
  'Eastwood', 'Epping', 'Macquarie Park', 'North Ryde', 'Lindfield', 'Killara', 'Gordon', 'Pymble', 'Turramurra',
  'Wahroonga', 'Roseville', 'St Ives', 'Hornsby', 'Waitara', 'Asquith', 'Berowra', 'Cherrybrook', 'Pennant Hills',
  'Beecroft', 'Thornleigh', 'Normanhurst', 'West Pymble', 'Manly', 'Fairlight', 'Balgowlah', 'Seaforth',
  'Clontarf', 'Freshwater', 'Queenscliff', 'Curl Curl', 'North Curl Curl', 'Dee Why', 'Brookvale', 'Collaroy',
  'Narrabeen', 'North Narrabeen', 'Warriewood', 'Mona Vale', 'Newport', 'Bilgola', 'Avalon', 'Avalon Beach',
  'Whale Beach', 'Palm Beach', 'Bayview', 'Church Point', 'Frenchs Forest', 'Belrose', 'Forestville',
  'Terrey Hills', 'Allambie Heights', 'Beacon Hill', 'Cromer', 'Elanora Heights', 'Ingleside', 'Parramatta',
  'North Parramatta', 'Harris Park', 'Westmead', 'Granville', 'Auburn', 'Lidcombe', 'Silverwater',
  'Sydney Olympic Park', 'Wentworth Point', 'Newington', 'Rydalmere', 'Ermington', 'Dundas', 'Carlingford',
  'Baulkham Hills', 'Castle Hill', 'Bella Vista', 'Norwest', 'Kellyville', 'Rouse Hill', 'Blacktown',
  'Seven Hills', 'Toongabbie', 'Wetherill Park', 'Smithfield', 'Fairfield', 'Cabramatta', 'Liverpool', 'Penrith',
  'St Marys', 'Mount Druitt', 'Campbelltown', 'Camden', 'Narellan', 'Bankstown', 'Greenacre', 'Lakemba',
  'Punchbowl', 'Canterbury', 'Campsie', 'Earlwood', 'Bexley', 'Rockdale', 'Arncliffe', 'Wolli Creek', 'Kogarah',
  'Hurstville', 'Brighton-Le-Sands', 'Sans Souci', 'Ramsgate', 'Sylvania', 'Miranda', 'Caringbah', 'Cronulla',
  'Sutherland', 'Engadine', 'Menai', 'Gymea', 'Kirrawee', 'Jannali', 'Como', 'Oatley', 'Mortdale', 'Penshurst',
  'Beverly Hills', 'Riverwood', 'Padstow', 'Revesby', 'Panania', 'Milperra', 'Chester Hill', 'Regents Park',
  'Berala', 'Moorebank', 'Prestons', 'Ingleburn', 'Minto', 'Leumeah', 'Mortlake', 'Cabarita', 'Breakfast Point',
  'Zetland', 'Green Square', 'Moore Park', 'Lane Cove North', 'Lane Cove West', 'Hunters Hill',
];

const SUBURB_SET = new Map(SUBURBS.map((s) => [s.toLowerCase(), s]));
const SUBURB_RE = new RegExp(
  `\\b(${[...new Set(SUBURBS)].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`,
  'i',
);

export function canonicalSuburb(name) {
  if (!name) return null;
  const k = String(name).trim().toLowerCase().replace(/\s+nsw$/, '').replace(/,.*$/, '').trim();
  return SUBURB_SET.get(k) || null;
}

export function findSuburb(text) {
  const m = String(text || '').match(SUBURB_RE);
  return m ? SUBURB_SET.get(m[1].toLowerCase()) : null;
}

const STATE_ALIASES = {
  nsw: 'NSW', 'n.s.w.': 'NSW', 'new south wales': 'NSW',
  vic: 'VIC', victoria: 'VIC', qld: 'QLD', queensland: 'QLD', wa: 'WA', 'western australia': 'WA',
  sa: 'SA', 'south australia': 'SA', tas: 'TAS', tasmania: 'TAS', act: 'ACT', 'australian capital territory': 'ACT',
  nt: 'NT', 'northern territory': 'NT',
};

export function normState(s) {
  return STATE_ALIASES[String(s || '').trim().toLowerCase()] || null;
}

// "12 Foo St, Alexandria NSW 2015" / "Surry Hills, New South Wales 2010" / "Melbourne VIC 3000"
const ADDRESS_RE = /([A-Z][A-Za-z'’.-]+(?:[ -][A-Z][A-Za-z'’.-]+){0,3})[,\s]+(NSW|N\.S\.W\.|New South Wales|VIC|Victoria|QLD|Queensland|WA|Western Australia|SA|South Australia|TAS|Tasmania|ACT|NT)[,.\s]+(\d{4})\b/g;

export function parseAuAddresses(text) {
  const out = [];
  const s = String(text || '').replace(/\s+/g, ' ');
  let m;
  ADDRESS_RE.lastIndex = 0;
  // eslint-disable-next-line no-cond-assign
  while ((m = ADDRESS_RE.exec(s)) && out.length < 12) {
    const state = normState(m[2]);
    const words = m[1].trim().split(/\s+/);
    // The captured run can include the street ("Foo St Alexandria"): keep the longest known suburb tail.
    let suburb = null;
    for (let i = 0; i < words.length; i += 1) {
      const cand = canonicalSuburb(words.slice(i).join(' '));
      if (cand) { suburb = cand; break; }
    }
    out.push({ suburb: suburb || words.slice(-2).join(' '), knownSuburb: Boolean(suburb), state, postcode: m[3], raw: m[0].trim() });
  }
  return out;
}

// Sydney metro landlines start 02 7xxx / 8xxx / 9xxx. (02 4/6 are regional NSW and the ACT.)
export function isSydneyLandline(phone) {
  const d = String(phone || '').replace(/[^\d+]/g, '').replace(/^\+61/, '0').replace(/^61(?=2)/, '0');
  return /^02[789]\d{7}$/.test(d);
}

const SYD_PLACES = String.raw`(sydney|bondi|surry hills|paddington|alexandria|redfern|marrickville|newtown|darlinghurst|waterloo|rosebery|manly|woollahra|double bay|chippendale|zetland|potts point|mosman|balmain|glebe|leichhardt|bronte|avalon|the northern beaches|the eastern suburbs|the inner west)`;
const STATEMENT_RE = new RegExp(
  String.raw`\b(based|located|headquartered|hq|made|designed|crafted|born|founded|started|launched|established|began|created|studio|atelier|showroom|workshop|home|proudly|operating)\b[^.]{0,40}?\b(in|out of|from)\s+(sunny\s+|beautiful\s+)?${SYD_PLACES}\b|\b${SYD_PLACES}[- ]based\b|\bhome-?grown in ${SYD_PLACES}\b`,
  'i',
);
const OTHER_CITIES = '(melbourne|brisbane|perth|adelaide|byron bay|the gold coast|gold coast|noosa|hobart|canberra|newcastle|auckland|london|new york|los angeles|paris|milan|copenhagen)';
const OTHER_CITY_STATEMENT_RE = new RegExp(
  String.raw`\b(based|located|headquartered|studio|founded|hq)\b[^.]{0,30}?\b(in|out of)\s+${OTHER_CITIES}\b|\b${OTHER_CITIES}[- ]based\b`,
  'i',
);

export function sydneyStatement(text) {
  const m = String(text || '').match(STATEMENT_RE);
  return m ? m[0].trim().slice(0, 140) : null;
}

export function otherCityStatement(text) {
  const m = String(text || '').match(OTHER_CITY_STATEMENT_RE);
  return m ? m[0].trim().slice(0, 140) : null;
}

/**
 * Combine every location signal into a verdict.
 *  high   = HQ / studio / registered-office evidence in Sydney
 *  medium = a physical Sydney store or office, or softer Sydney signals, with nothing pointing elsewhere
 *  low    = no Sydney evidence, or the business is clearly run from somewhere else
 *
 * sig.structuredAddresses / sig.textAddresses come from the homepage footer, contact, about and
 * policy pages (where head offices are listed); sig.storeAddresses from store-locator pages.
 */
export function assessSydney(sig) {
  const evidence = [];
  let strong = 0;
  let presence = 0;
  let soft = 0;
  let against = 0;
  let suburb = null;
  let postcode = null;

  const classify = (a) => {
    const st = normState(a.state);
    const pcSyd = a.postcode && postcodeIsSydney(a.postcode);
    const subSyd = canonicalSuburb(a.suburb) || (String(a.suburb || '').toLowerCase().includes('sydney') ? 'Sydney' : null);
    if ((st === 'NSW' || !st) && (pcSyd || (subSyd && st === 'NSW') || (subSyd && !st && !a.postcode))) return { where: 'sydney', st, pcSyd, subSyd };
    if (st && st !== 'NSW') return { where: 'elsewhere', st };
    if (st === 'NSW' && a.postcode && !pcSyd) return { where: 'regional', st };
    return { where: 'unknown', st };
  };
  const label = (a, st) => [a.suburb, st, a.postcode].filter(Boolean).join(' ');

  const noteHq = (a, what) => {
    if (!a) return;
    const c = classify(a);
    if (c.where === 'sydney') {
      strong += 1;
      suburb = suburb || c.subSyd || a.suburb;
      postcode = postcode || (c.pcSyd ? a.postcode : null);
      evidence.push(`${what}: ${label(a, c.st)}`);
    } else if (c.where === 'elsewhere' || c.where === 'regional') {
      against += 1;
      evidence.push(`${what} outside Sydney: ${label(a, c.st)}`);
    }
  };

  if (sig.shopifyMeta && (sig.shopifyMeta.city || sig.shopifyMeta.province)) {
    noteHq({ suburb: sig.shopifyMeta.city, state: sig.shopifyMeta.province, postcode: null }, 'Store registered in');
  }
  for (const a of (sig.structuredAddresses || []).slice(0, 4)) noteHq(a, 'Business address');
  for (const a of (sig.textAddresses || []).slice(0, 4)) noteHq(a, 'Address on site');

  let storesInSydney = 0;
  for (const a of (sig.storeAddresses || []).slice(0, 20)) {
    if (classify(a).where === 'sydney') {
      storesInSydney += 1;
      if (!suburb) suburb = canonicalSuburb(a.suburb) || null;
    }
  }
  if (storesInSydney) { presence += 1; evidence.push(`${storesInSydney} Sydney store/stockist address${storesInSydney > 1 ? 'es' : ''}`); }

  if (sig.statement) { strong += 1; evidence.push(`Says: "${sig.statement}"`); }
  if (sig.otherCity && !sig.statement && !sig.ignoreOtherCity) { against += 1; evidence.push(`Says: "${sig.otherCity}"`); }

  if (sig.mapsInSydney) {
    presence += 1;
    evidence.push(`Location in Sydney${sig.mapsAddress ? `: ${sig.mapsAddress}` : ''}`);
    if (!suburb && sig.mapsSuburb) suburb = sig.mapsSuburb;
    if (!postcode && sig.mapsPostcode) postcode = sig.mapsPostcode;
  }
  if (sig.sydneyPhone) { soft += 0.5; evidence.push('Sydney (02) phone number'); }
  if (sig.sydneyMentions > 0) { soft += sig.sydneyMentions >= 3 ? 0.5 : 0.25; evidence.push(`Mentions Sydney ${sig.sydneyMentions}×`); }
  if (sig.seededSydney) { strong += 1; evidence.push('Curated Sydney organisation'); }

  let confidence = 'low';
  if (strong > 0 && strong > against) confidence = 'high';
  else if (strong > 0 && strong === against) confidence = 'medium'; // e.g. Sydney office + interstate HQ
  else if (against === 0 && (presence > 0 || soft >= 0.75)) confidence = 'medium';
  else if (presence > 0 && sig.ignoreOtherCity) confidence = 'medium'; // global house with a Sydney boutique

  return { confidence, evidence: evidence.slice(0, 6), suburb, postcode };
}
