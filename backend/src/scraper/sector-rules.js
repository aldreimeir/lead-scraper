// Rules that keep the newer sectors high-end. Map categories are broad ("liquor store", "car dealer",
// "hotel", "social club"), so the business name decides which places go into the directory at all
// (placeAllowed), and the website decides whether a crawled site really fits (sectorMismatch).
// Pure functions, so they are easy to test.

const has = (re, s) => re.test(String(s || ''));

// ---- Wine & spirits: wine bars, wineries, distilleries and merchants only, never a general bottle shop.
const BOTTLE_SHOP_CHAINS = /\b(dan murphy'?s?|bws|liquorland|liquor land|first choice liquor|first choice|vintage cellars|thirsty camel|bottlemart|bottle mart|cellarbrations|iga liquor|the bottle-?o|bottle-?o|porters liquor|liquor legends|super cellars|local liquor|liquor stax|liquor barons|duty free)\b/i;
const MERCHANT_NAME = /\b(wines?|wine bar|cellars?|vintners?|merchants?|caves?|enoteca|vinoteca|vino|vinotheque|sommeliers?|vineyards?|winery|distill(ery|eries|ers|ing)|spirits|whisk(e)?y|gin|sake|cuv[ée]e)\b/i;
// Words a general bottle shop uses, and words a wine bar, winery or merchant uses.
const BOTTLE_SHOP_WORDS = /\b(bottle ?shop|bottle-?o|drive[ -]?(thru|through)|pre-?mix(es)?|rtds?|slabs?|casks?|cartons?|kegs?|cold beer|beer cave|ice|cigarettes|tobacco)\b/gi;
const WINE_WORDS = /\b(wine merchants?|sommeliers?|cellar door|tastings?|vintages?|winemak(er|ers|ing)|vineyards?|natural wines?|minimal intervention|producers?|by the glass|wine list|wine bar|distill(ery|ed|ers|ing)|single malt|en primeur|allocations?|wine club|cuv[ée]es?|growers?|small batch|aged in)\b/gi;
const BEER_WORDS = /\b(brew(ery|ed|ing|ers?)|beers?|ales?|lagers?|ipas?|stouts?|taproom|tap room|on tap|craft beer)\b/gi;

// ---- Prestige automotive: prestige and exotic marques, classic and collector cars.
const PRESTIGE_MARQUES = /\b(porsche|ferrari|lamborghini|mclaren|bentley|rolls[- ]royce|aston martin|maserati|lotus|bugatti|pagani|koenigsegg|maybach|mercedes[- ]benz|mercedes|amg|bmw|alpina|audi|lexus|land rover|range rover|jaguar|genesis|polestar|alfa romeo|cadillac|ducati|mv agusta|triumph|harley[- ]davidson|indian motorcycles?)\b/i;
const COLLECTOR_WORDS = /\b(prestige|exotic|classic|collector'?s?|collectible|restorations?|concours|supercars?|hypercars?|vintage cars?|heritage cars?|luxury cars?|performance cars?|motorsport|historic racing)\b/i;
const MASS_MARQUES = /\b(toyota|hyundai|kia|mazda|honda|nissan|mitsubishi|ford|holden|suzuki|subaru|isuzu|mg|gwm|haval|chery|byd|ldv|skoda|škoda|volkswagen|vw|renault|peugeot|citro[eë]n|jeep|ram|chrysler|fiat|dodge|ssangyong|kgm|great wall|mahindra|proton|geely|leapmotor|zeekr|xpeng|omoda|jaecoo|deepal|gac|tesla)\b/i;
const NOT_A_SHOWROOM = /\b(smash|panel ?beat(ers?|ing)?|towing|tow truck|tyres?|tires?|batter(y|ies)|wreckers?|dismantlers?|car wash|detailing|mechanics?|auto ?electric(al|ians?)?|windscreens?|rentals?|car hire|driving school|spare parts|parts|finance|leasing|insurance|scooters?|e-?bikes?)\b/i;

// ---- Hotels & resorts: no budget chains, motels, hostels, pubs or anything that isn't a hotel.
const HOTEL_CHAINS = /\b(ibis|travelodge|quest|holiday inn|best western|oaks|yha|mantra|nightcap|atura|comfort (inn|hotel)|quality (inn|hotel|suites)|econo ?lodge|formule 1|hotel f1|meriton|metro hotels?|rydges|novotel|mercure|vibe hotel|hilton garden inn|hampton by hilton|ramada|days inn|travel ?lodge|aerotel|love hotel|toga|medina|adina|breakfree|value suites)\b/i;
const NOT_A_HOTEL = /\b(motels?|motor inn|hostels?|backpackers?|caravan|holiday park|tourist park|camping|campground|masonic|freemasons?|lodge no\.?|pubs?|tavern|bottle ?shop|keno|tab|aged care|nursing|retirement|student (accommodation|living)|boarding (house|kennels?)|share house|pets?|paws|dogs?|cats?|kennels?|cattery|cattle|equine|horse)\b/i;
const ROOMS = /\b(accommodation|guest ?rooms?|hotel rooms?|our rooms|the rooms|rooms (and|&) suites|suites?|your stay|book (a|your) (room|stay)|stay with us|check-?in|check-?out|nightly|per night|room service|bed (and|&) breakfast|villas?|cabins?|glamping|staycation)\b/i;

// ---- Private clubs & sport: members' clubs, golf, tennis, racing and sport; not licensed gaming clubs.
const NOT_A_PRIVATE_CLUB = /\b(rsl|leagues|workers|bowling|bowls|bowlo|diggers|ex-?services|services club|returned services|memorial club|community club|citizens|pcyc|ymca|ywca|scouts?|guides|masonic|toastmasters|church|bingo|keno|juniors?|little (kickers|boomers|athletics)|futsal|softball|netball|go-?karts?|karting|paintball|laser ?tag|trampoline|mini golf|putt[- ]?putt|holey moley|indoor sports|crossfit|gym|fitness|pilates|yoga|martial|karate|taekwondo|jiu[- ]?jitsu|boxing|dance|swim school|learn to swim|aged care|day ?time care|healthcare|clinic|horseland|towing|catholic club|car club|social club)\b/i;
const GAMING_CLUB_WORDS = /\b(gaming (room|lounge|floor)|pokies|poker machines|keno|tab|meat raffles?|members'? draws?|courtesy bus|bingo|bistro specials?|bottle ?shop)\b/gi;
const YACHT_CLUB_NAME = /\b(yacht|sailing|squadron|cruising club|motor boat club)\b/i;

// ---- Yachting: yachts, sailing and marinas, not tinnies, jet skis, fishing or party boats.
const YACHT_NAME = /\b(yachts?|yachting|superyachts?|sail(s|ing)?|charters?|catamarans?|luxury|private|marinas?)\b/i;
const SMALL_BOATS = /\b(whale|jet ?boats?|fishing|party boats?|ferr(y|ies)|kayaks?|paddle|water ?taxis?|tinnies|tinnie|houseboats?|barges?|dinghy|dinghies|jet ?skis?|parasail(ing)?|wake ?board|ski boats?|bike hire)\b/i;

// ---- Art & collectibles vs Government & civic: commercial galleries and dealers vs public institutions.
const PUBLIC_INSTITUTION = /\b(museum|public gallery|regional (art )?gallery|state (art )?gallery|national (art )?gallery|free (entry|admission)|(entry|admission) is free|city council|shire council|nsw government|government of new south wales|public programs?)\b/i;
const COMMERCIAL_ART = /\b(represented artists|our artists|available works|available artworks|prices? on request|enquire about this (work|artwork|piece)|stockroom|art advisory|art consult(ancy|ing|ants?)|buy art|shop art|upcoming auctions?|auction results|bid now|antiques? dealers?|dealers? in)\b/i;
const institutionDomain = (domain) => /\.(gov|edu)\.au$|\.museum$/.test(String(domain || ''));

const count = (re, s) => (String(s || '').match(re) || []).length;

/**
 * May a place with this name and map category go into the directory under `vertical`?
 * `category` is the Overture category key, or null (OpenStreetMap places and others).
 */
export function placeAllowed(vertical, { name, category = null } = {}) {
  const n = String(name || '');
  switch (vertical) {
    case 'wine':
      if (has(BOTTLE_SHOP_CHAINS, n)) return false;
      // A liquor store is only a merchant when its name says so ("Wine", "Cellars", "Merchants").
      if (['liquor_store', 'beer_wine_spirits_store'].includes(category)) return has(MERCHANT_NAME, n);
      return true;
    case 'auto':
      if (has(MASS_MARQUES, n) || has(NOT_A_SHOWROOM, n)) return false;
      return has(PRESTIGE_MARQUES, n) || has(COLLECTOR_WORDS, n);
    case 'hotels':
      return !has(HOTEL_CHAINS, n) && !has(NOT_A_HOTEL, n);
    case 'clubs':
      if (has(NOT_A_PRIVATE_CLUB, n) && !has(YACHT_CLUB_NAME, n)) return false;
      // Court-hire businesses are not clubs; tennis clubs say so.
      if (category === 'tennis_court') return /\bclub\b/i.test(n);
      return true;
    case 'yachting':
      if (has(SMALL_BOATS, n)) return false;
      if (['boat_tour', 'boat_rental_and_training'].includes(category)) return has(YACHT_NAME, n);
      if (category === 'boat_service') return /\b(yachts?|superyachts?)\b/i.test(n);
      return true;
    default:
      return true;
  }
}

/** Sectors a place's name adds (a yacht club filed as a social club is also Yachting). */
export function sectorsFromName(name, verticals) {
  if (verticals.includes('clubs') && !verticals.includes('yachting') && has(YACHT_CLUB_NAME, name)) return ['yachting'];
  return [];
}

// Categories a business's name implies when the map's own category isn't one we use,
// e.g. a wine bar filed under "restaurant".
const NAME_CATEGORIES = [
  [/\b(wine bar|enoteca|vinoteca|wine room|wine library|bar à vin)\b/i, 'wine_bar'],
  [/\b(distillery|distilling co|distillers)\b/i, 'distillery'],
  [/\b(yacht club|yacht squadron|sailing club|cruising yacht club)\b/i, 'yacht_club'],
  [/\b(golf club|country club|tennis club|polo club|jockey club|turf club|racing club)\b/i, 'private_association'],
];
export function categoryFromName(name) {
  const n = String(name || '');
  for (const [re, category] of NAME_CATEGORIES) if (re.test(n)) return category;
  return null;
}

/**
 * Why a crawled site doesn't fit `vertical` after all, or null when it does. The sector
 * classifier has already matched the site's words; these rules catch the look-alikes.
 * `text` is the site's text (lower or mixed case), `name` the business name, `domain` its host.
 */
export function sectorMismatch(vertical, { name, domain, text } = {}) {
  const t = String(text || '');
  const n = String(name || '');
  switch (vertical) {
    case 'wine': {
      if (has(BOTTLE_SHOP_CHAINS, n)) return 'a bottle-shop chain';
      const shop = count(BOTTLE_SHOP_WORDS, t);
      const wine = count(WINE_WORDS, t);
      if (shop >= 2 && shop > wine) return 'a general bottle shop, not a wine bar, winery, distillery or merchant';
      if (count(BEER_WORDS, t) >= 4 && wine === 0 && !/\b(wines?|spirits|gin|whisk(e)?y)\b/i.test(n)) return 'a brewery or beer shop';
      return null;
    }
    case 'hotels':
      if (has(HOTEL_CHAINS, n)) return 'a budget or mid-range hotel chain';
      if (/\b(motels?|motor inn|hostels?|backpackers?)\b/i.test(n)) return 'a motel or hostel';
      if (!has(ROOMS, t)) return 'no rooms or accommodation on the site (a pub or restaurant?)';
      return null;
    case 'auto':
      if (has(MASS_MARQUES, n) && !has(PRESTIGE_MARQUES, n)) return 'a mainstream car dealer';
      if (!has(PRESTIGE_MARQUES, `${n} ${t}`) && !has(COLLECTOR_WORDS, `${n} ${t}`)) return 'not a prestige or classic car business';
      return null;
    case 'clubs':
      if (has(NOT_A_PRIVATE_CLUB, n) && !has(YACHT_CLUB_NAME, n)) return 'a licensed or community club, not a private club';
      if (count(GAMING_CLUB_WORDS, t) >= 2) return 'a licensed club with gaming, not a private club';
      return null;
    case 'yachting':
      if (has(SMALL_BOATS, n)) return 'small boats, fishing or tours rather than yachting';
      return null;
    case 'art':
      // Public museums and galleries stay in Government & civic.
      if ((institutionDomain(domain) || has(PUBLIC_INSTITUTION, t)) && !has(COMMERCIAL_ART, t)) return 'a public gallery or museum (Government & civic)';
      return null;
    case 'gov_civic':
      // Commercial galleries, dealers and auction houses belong in Art & collectibles.
      if (!institutionDomain(domain) && has(COMMERCIAL_ART, t) && !has(PUBLIC_INSTITUTION, t)) return 'a commercial gallery or dealer (Art & collectibles)';
      return null;
    default:
      return null;
  }
}

// Sectors whose leads are places you visit (a hotel, club, gallery, marina or showroom) rather than
// a product brand. Wine bars are venues too; wineries, distilleries and merchants are brands.
export const VENUE_SECTORS = new Set(['hotels', 'clubs', 'yachting', 'auto', 'art']);
export const isWineBar = (s) => /\bwine bar|enoteca|vinoteca|wine room\b/i.test(String(s || ''));
