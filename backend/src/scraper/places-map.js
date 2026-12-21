// Maps Overture Maps place categories onto Human Studios' sectors, and turns a raw place into a
// directory record. Pure functions (no database), so they are easy to test.
import { normalizeWebsite, hostOf, rootDomain, isNonBrandHost, isMassMarket, isLuxuryHouse } from './filters.js';
import { inBbox, postcodeIsSydney } from './sydney.js';
import { placeAllowed, sectorsFromName, categoryFromName } from './sector-rules.js';

// Bump when the category map or the name rules change: the server then rebuilds the directory once
// (directory.js), so places in new sectors are added without waiting for Overture's next release.
export const MAP_VERSION = 3;

// category key -> [sectors, weight (how promising the category is), label, partners]. Partners are the lead types
// 'agency' and 'distributor' (partners.js), not sectors: directory.js offers those places only to a search that picks them.
// Each label names the category with a word the sector classifier knows (see score.js), so the
// directory's category counts as evidence for the sector alongside what the website says.
const C = (verticals, weight, label, partners = []) => ({ verticals, weight, label, partners });
const P = (partners, weight, label) => C([], weight, label, partners);
export const CATEGORY_MAP = {
  // Fashion
  designer_clothing: C(['fashion'], 30, 'Designer clothing label'),
  fashion_boutique: C(['fashion'], 28, 'Fashion boutique'),
  clothing_company: C(['fashion'], 26, 'Clothing label'),
  womens_clothing_store: C(['fashion'], 22, 'Womenswear clothing store'),
  mens_clothing_store: C(['fashion'], 22, 'Menswear clothing store'),
  swimwear_store: C(['fashion', 'outdoor'], 22, 'Swimwear and surf label'),
  bridal_shop: C(['fashion'], 20, 'Bridal fashion boutique'),
  lingerie_store: C(['fashion'], 18, 'Lingerie fashion label'),
  apparel_manufacturer: C(['fashion'], 18, 'Apparel and clothing maker'),
  formal_wear_store: C(['fashion'], 16, 'Formal wear and tailoring'),
  denim_wear_store: C(['fashion'], 16, 'Denim clothing'),
  clothing_store: C(['fashion'], 14, 'Clothing store'),
  shoe_store: C(['fashion', 'outdoor'], 14, 'Shoes and fashion footwear'),
  fashion_and_apparel_store: C(['fashion'], 12, 'Fashion and apparel store'),
  footwear_wholesaler: C(['fashion', 'outdoor'], 12, 'Footwear label', ['distributor']),
  tailor: C(['fashion'], 12, 'Tailoring'),
  custom_clothing_store: C(['fashion'], 12, 'Custom clothing and tailoring'),
  plus_size_clothing_store: C(['fashion'], 10, 'Clothing store'),
  pop_up_store: C(['fashion'], 8, 'Fashion pop-up store'),
  childrens_clothing_store: C(['fashion'], 8, "Children's clothing"),
  maternity_wear: C(['fashion'], 8, 'Maternity clothing'),
  second_hand_clothing_store: C(['fashion'], 6, 'Vintage clothing'),
  clothing_rental: C(['fashion'], 6, 'Designer clothing rental'),
  dancewear_store: C(['fashion'], 6, 'Dancewear clothing'),
  t_shirt_store: C(['fashion'], 6, 'T-shirt clothing label'),
  textile_manufacturer: C(['fashion'], 6, 'Textiles and apparel'),

  // Leather goods & accessories
  handbag_store: C(['leather'], 24, 'Handbags and leather goods'),
  leather_goods_store: C(['leather'], 24, 'Leather goods and handbags'),
  fashion_accessories_store: C(['leather', 'fashion'], 20, 'Fashion accessories'),
  leather_products_manufacturer: C(['leather'], 18, 'Leather goods maker'),
  hat_store: C(['leather', 'fashion'], 16, 'Millinery and fashion accessories'),
  sunglasses_store: C(['leather', 'fashion'], 16, 'Sunglasses, eyewear and fashion accessories'),
  bags_luggage_company: C(['leather'], 14, 'Handbags and luggage label'),
  eyewear_store: C(['leather', 'fashion'], 10, 'Eyewear and fashion accessories store'),
  luggage_store: C(['leather'], 8, 'Luggage and leather goods'),

  // Beauty & skincare
  perfume_store: C(['fragrance', 'beauty'], 28, 'Perfume, fragrance and beauty store'),
  cosmetics_and_fragrance_store: C(['beauty', 'fragrance'], 24, 'Cosmetics and fragrance store'),
  cosmetic_products_manufacturer: C(['beauty'], 22, 'Cosmetics and skincare brand'),
  beauty_product_supplier: C(['beauty'], 14, 'Beauty and skincare products'),
  skin_care_and_makeup: C(['beauty'], 8, 'Skincare and makeup'),
  beauty_supply_store: C(['beauty'], 8, 'Beauty supply store'),
  hair_supply_store: C(['beauty'], 4, 'Haircare products'),

  // Perfume & fragrance
  candle_store: C(['fragrance', 'luxury'], 22, 'Candles, home fragrance and homewares'),

  // Jewellery, watches & luxury lifestyle
  watch_store: C(['luxury'], 24, 'Watch boutique'),
  jewelry_store: C(['luxury'], 22, 'Jewellery store'),
  jewelry_and_watches_manufacturer: C(['luxury'], 22, 'Jewellery and watch maker'),
  diamond_dealer: C(['luxury'], 18, 'Diamond jewellery'),
  home_decor_store: C(['luxury'], 20, 'Homewares and interiors store'),
  home_goods_store: C(['luxury'], 12, 'Homewares store'),
  linen_store: C(['luxury'], 12, 'Linen and homewares'),
  interior_design: C(['luxury'], 10, 'Interiors and design studio'),
  bedding_and_bath_store: C(['luxury'], 10, 'Linen and homewares'),
  product_design: C(['luxury', 'furniture', 'consumer_tech'], 10, 'Product design (furniture, objects and hardware)'),
  wallpaper_store: C(['luxury'], 8, 'Wallpaper and interiors'),
  gift_shop: C(['luxury'], 8, 'Gifts, homewares and lifestyle store'),

  // Designer furniture & lighting
  lighting_store: C(['furniture'], 20, 'Designer lighting store'),
  furniture_manufacturer: C(['furniture'], 18, 'Furniture maker and designer'),
  furniture_store: C(['furniture'], 16, 'Furniture store'),
  lighting_fixture_manufacturer: C(['furniture'], 16, 'Lighting design and manufacture'),
  rug_store: C(['furniture'], 14, 'Designer rugs'),
  furniture_wholesaler: C(['furniture'], 10, 'Furniture importer and wholesaler', ['distributor']),
  furniture_accessory_store: C(['furniture'], 10, 'Furniture and decor'),
  outdoor_furniture_store: C(['furniture'], 10, 'Outdoor furniture'),
  lighting_fixtures_and_equipment: C(['furniture'], 8, 'Lighting'),

  // Art & collectibles (public museums stay in Government & civic; the website decides for galleries)
  art_gallery: C(['art', 'gov_civic'], 22, 'Art gallery'),
  auction_house: C(['art'], 20, 'Auction house'),
  antique_store: C(['art'], 16, 'Antiques and collectibles'),
  art_restoration_service: C(['art'], 8, 'Art restoration and conservation'),
  commissioned_artist: C(['art'], 8, 'Commissioned artist'),
  artist_studio: C(['art'], 8, 'Artist studio'),
  framing_store: C(['art'], 6, 'Art framing'),

  // Wine & spirits: wine bars, wineries, distilleries and merchants (liquor stores only by name; see sector-rules.js)
  winery: C(['wine'], 24, 'Winery and wines'),
  distillery: C(['wine'], 24, 'Distillery and spirits'),
  wine_bar: C(['wine'], 22, 'Wine bar'),
  wine_wholesaler: C(['wine'], 14, 'Wine merchant and importer', ['distributor']),
  beer_wine_spirits_store: C(['wine'], 10, 'Wine and spirits merchant'),
  liquor_store: C(['wine'], 8, 'Wine and spirits merchant'),

  // Hotels & resorts (no budget chains, motels, hostels or pubs; see sector-rules.js)
  hotel: C(['hotels'], 22, 'Hotel'),
  resort: C(['hotels'], 22, 'Resort'),
  inn: C(['hotels'], 12, 'Inn and hotel'),
  bed_and_breakfast: C(['hotels'], 10, 'Bed and breakfast'),
  hotel_bar: C(['hotels'], 10, 'Hotel bar'),
  lodging: C(['hotels'], 8, 'Accommodation'),
  lodge: C(['hotels'], 8, 'Lodge and retreat'),
  guest_house: C(['hotels'], 8, 'Guesthouse'),

  // Private clubs & sport (not licensed gaming or community clubs; see sector-rules.js)
  country_club: C(['clubs'], 24, 'Country club'),
  golf_course: C(['clubs'], 22, 'Golf club'),
  golf_club: C(['clubs'], 22, 'Golf club'),
  professional_sport_team: C(['clubs'], 18, 'Professional sport club'),
  social_club: C(['clubs'], 14, 'Members club'),
  private_association: C(['clubs'], 12, 'Private members club'),
  race_track: C(['clubs'], 12, 'Racing club and racecourse'),
  professional_sport_league: C(['clubs'], 12, 'Professional sport club and league'),
  stadium_arena: C(['clubs'], 10, 'Stadium and sport club'),
  sport_or_recreation_club: C(['clubs'], 8, 'Sports club'),
  equestrian_facility: C(['clubs'], 8, 'Equestrian club'),
  tennis_court: C(['clubs'], 6, 'Tennis club'),

  // Yachting
  yacht_club: C(['yachting', 'clubs'], 24, 'Yacht club'),
  boat_charter: C(['yachting'], 20, 'Yacht charter'),
  marina: C(['yachting'], 18, 'Marina'),
  boat_dealer: C(['yachting'], 14, 'Yacht and boat dealer'),
  boat_and_ship_manufacturer: C(['yachting'], 14, 'Yacht builder'),
  boat_tour: C(['yachting'], 8, 'Harbour cruise and yacht charter'),
  boat_rental_and_training: C(['yachting'], 8, 'Sailing school and yacht charter'),
  boat_service: C(['yachting'], 6, 'Yacht services'),

  // Prestige automotive (prestige marques and classic cars only, by name; see sector-rules.js)
  auto_dealer: C(['auto'], 16, 'Prestige car dealer'),
  auto_restoration_service: C(['auto'], 14, 'Classic car restoration'),
  motorsport_vehicle_dealer: C(['auto'], 14, 'Motorsport and performance cars'),
  used_auto_dealer: C(['auto'], 12, 'Prestige and classic car dealer'),
  motorcycle_dealer: C(['auto'], 12, 'Prestige motorcycle dealer'),
  auto_company: C(['auto'], 12, 'Prestige car company'),
  auto_manufacturer: C(['auto'], 12, 'Prestige car maker'),
  car_auction: C(['auto'], 8, 'Classic car auction'),

  // Consumer tech
  audio_visual_equipment_store: C(['consumer_tech'], 16, 'Audio and AV equipment store'),
  home_theater_systems_stores: C(['consumer_tech'], 14, 'Home theatre audio store'),
  camera_and_photography_store: C(['consumer_tech'], 12, 'Camera store'),
  drone_store: C(['consumer_tech'], 12, 'Drone and camera technology'),
  appliance_manufacturer: C(['consumer_tech'], 10, 'Appliance and hardware brand'),
  electronics_store: C(['consumer_tech'], 8, 'Electronics store'),
  computer_hardware_company: C(['consumer_tech'], 8, 'Computer hardware company'),
  computer_store: C(['consumer_tech'], 6, 'Computer and tech store'),
  appliance_store: C(['consumer_tech'], 6, 'Appliance and electronics store'),
  musical_instrument_store: C(['consumer_tech'], 6, 'Musical instruments and audio'),

  // Outdoor apparel & footwear
  outdoor_store: C(['outdoor'], 24, 'Outdoor apparel and gear store'),
  surf_store: C(['outdoor'], 22, 'Surf store'),
  sportswear_store: C(['outdoor'], 18, 'Sportswear and activewear store'),
  ski_and_snowboard_store: C(['outdoor'], 16, 'Ski and snowboard outdoor store'),
  skate_store: C(['outdoor'], 14, 'Skate shoes and apparel store'),
  bike_store: C(['outdoor'], 10, 'Bike and outdoor store'),
  sporting_goods_store: C(['outdoor'], 8, 'Sporting goods and outdoor store'),
  dive_store: C(['outdoor'], 8, 'Dive and outdoor adventure store'),
  fitness_exercise_store: C(['outdoor'], 4, 'Activewear and fitness store'),

  // Government & civic
  museum: C(['gov_civic'], 26, 'Museum'),
  art_museum: C(['gov_civic'], 26, 'Art museum and gallery'),
  contemporary_art_museum: C(['gov_civic'], 26, 'Contemporary art museum'),
  history_museum: C(['gov_civic'], 24, 'History museum'),
  science_museum: C(['gov_civic'], 22, 'Science museum'),
  decorative_arts_museum: C(['gov_civic'], 22, 'Decorative arts museum'),
  community_museum: C(['gov_civic'], 18, 'Community museum'),
  state_museum: C(['gov_civic'], 24, 'State museum'),
  town_hall: C(['gov_civic'], 24, 'Council town hall'),
  government_department: C(['gov_civic'], 18, 'Government department'),
  cultural_center: C(['gov_civic'], 18, 'Cultural centre'),
  performing_arts_venue: C(['gov_civic'], 18, 'Performing arts theatre'),
  government_office: C(['gov_civic'], 16, 'Government office'),
  theatre_venue: C(['gov_civic'], 16, 'Theatre'),
  festival_venue: C(['gov_civic'], 16, 'Festival venue'),
  library: C(['gov_civic'], 12, 'Library'),
  community_and_government: C(['gov_civic'], 10, 'Community and government'),
  theatrical_production: C(['gov_civic'], 10, 'Theatre company'),
  arts_and_entertainment: C(['gov_civic'], 6, 'Arts and cultural venue'),
  historic_site: C(['gov_civic'], 6, 'Heritage site'),
  civic_organization: C(['gov_civic'], 6, 'Civic and community organisation'),

  // Agencies and Australian distributors: a search reads them only when it asks for agencies or distributors.
  // Their own websites decide which sectors they work in (the luxury brands they name, partners.js).
  public_relations: P(['agency'], 26, 'PR agency'),
  talent_agency: P(['agency'], 24, 'Talent agency'),
  social_media_agency: P(['agency'], 16, 'Social media agency'),
  marketing_agency: P(['agency'], 12, 'Marketing agency'),
  advertising_agency: P(['agency'], 10, 'Advertising agency'),
  media_agency: P(['agency'], 6, 'Media agency'),
  importer: P(['distributor'], 14, 'Importer and distributor'),
  import_export_service: P(['distributor'], 10, 'Importer and distributor'),
  distribution_service: P(['distributor'], 8, 'Distributor'),
  supplier_or_distributor: P(['distributor'], 8, 'Supplier and distributor'),
  wholesaler: P(['distributor'], 6, 'Wholesaler and distributor'),

  // Shops with no finer category: only the website can say what they sell.
  shopping: C(['fashion', 'leather', 'beauty', 'fragrance', 'luxury', 'furniture', 'outdoor', 'consumer_tech'], 3, 'Shop'),
};

const humanize = (key) => {
  const s = String(key || '').replace(/_/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
};

/**
 * Sectors, weight and label for a place's categories. Unknown categories fall back to their
 * nearest known parent in Overture's hierarchy (only specific parents, not "shopping").
 */
export function mapCategory({ primary, hierarchy = [], alternates = [], basic = null }) {
  let hit = CATEGORY_MAP[primary] ? { ...CATEGORY_MAP[primary], category: primary } : null;
  if (!hit) {
    const parents = [...(hierarchy || [])].reverse().filter((k) => k !== primary);
    const parent = [...parents, basic].find((k) => CATEGORY_MAP[k]?.weight >= 10);
    if (parent) {
      const p = CATEGORY_MAP[parent];
      hit = { verticals: p.verticals, partners: p.partners, weight: p.weight - 4, label: `${humanize(primary || parent)} (${p.label.toLowerCase()})`, category: primary || parent };
    }
  }
  if (!hit) return null;
  const verticals = new Set(hit.verticals);
  const partners = new Set(hit.partners || []);
  let { weight } = hit;
  for (const alt of alternates || []) {
    const a = CATEGORY_MAP[alt];
    if (!a || a.weight < 12) continue;
    a.verticals.forEach((v) => verticals.add(v));
    a.partners.forEach((p) => partners.add(p));
    // A partner category as an alternate doesn't make a brand's place more promising as a brand.
    if (a.verticals.length || !hit.verticals.length) weight = Math.max(weight, a.weight - 4);
  }
  const out = { category: hit.category, label: hit.label, verticals: [...verticals], weight };
  if (partners.size) out.partners = [...partners];
  return out;
}

// Hosts that aren't a business's own site: page builders' free subdomains, malls, booking pages.
const SKIP_HOSTS = [
  'business.site', 'square.site', 'godaddysites.com', 'weebly.com', 'ueniweb.com', 'mystrikingly.com',
  'jimdosite.com', 'webnode.page', 'site123.me', 'carrd.co', 'wixstudio.io', 'fresha.com', 'gettimely.com',
  'bookings.gettimely.com', 'setmore.com', 'square.com', 'squareup.com', 'mindbodyonline.com', 'booksy.com',
  'westfield.com.au', 'stockland.com.au', 'vicinity.com.au', 'mirvac.com', 'scentregroup.com', 'gpt.com.au',
  'qvb.com.au', 'stores.sunglasshut.com', 'local.google.com', 'revolutionise.com.au',
];
const skipHost = (host) => SKIP_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));

const PREMIUM_POSTCODES = new Set([
  '2000', '2008', '2009', '2010', '2011', '2015', '2016', '2017', '2018', '2021', '2024', '2025', '2026', '2027',
  '2028', '2030', '2037', '2041', '2042', '2050', '2060', '2061', '2088', '2089', '2095',
]);
const CBD = [-33.8688, 151.2093];

export function kmFromCbd(lat, lng) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat - CBD[0]);
  const dLng = rad(lng - CBD[1]);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(CBD[0])) * Math.cos(rad(lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

/**
 * One raw Overture place -> a directory record, or null when it can't be a lead
 * (no usable website, closed, outside Sydney, or not in a sector we look for).
 */
export function placeToRecord(o) {
  if (!o || o.operating_status === 'permanently_closed') return null;
  const name = String(o.names?.primary || '').trim();
  if (!name) return null;
  const tax = o.taxonomy || {};
  const primary = tax.primary || o.categories?.primary || o.basic_category;
  let mapped = mapCategory({
    primary,
    hierarchy: tax.hierarchy,
    alternates: tax.alternates || o.categories?.alternate,
    basic: o.basic_category,
  });
  // A wine bar filed as a restaurant, a golf club filed as a bar: the name says what it is.
  const named = !mapped && categoryFromName(name);
  if (named) mapped = { ...mapCategory({ primary: named }), category: primary || named };
  if (!mapped) return null;
  // Broad categories (liquor stores, car dealers, hotels, clubs) keep only the high-end names.
  const verticals = mapped.verticals.filter((v) => placeAllowed(v, { name, category: mapped.category }));
  // An agency's or a distributor's name doesn't make it a brand: only brand categories read sectors from the name.
  if (mapped.verticals.length) verticals.push(...sectorsFromName(name, verticals));
  // Agencies and distributors keep their lead type here; directory.js offers them only to searches that pick it.
  verticals.push(...(mapped.partners || []));
  if (!verticals.length) return null;

  let website = null;
  let host = null;
  for (const w of o.websites || []) {
    const n = normalizeWebsite(w);
    const h = n && hostOf(n);
    if (!h || isNonBrandHost(h) || isMassMarket(h) || skipHost(h)) continue;
    website = n;
    host = h;
    break;
  }
  if (!website) return null;

  const lat = (Number(o.bbox?.ymin) + Number(o.bbox?.ymax)) / 2;
  const lng = (Number(o.bbox?.xmin) + Number(o.bbox?.xmax)) / 2;
  if (!inBbox(lat, lng)) return null;
  const addr = (o.addresses || [])[0] || {};
  const postcode = /^\d{4}$/.test(String(addr.postcode || '').trim()) ? String(addr.postcode).trim() : null;
  if (postcode && !postcodeIsSydney(postcode)) return null;
  const suburb = addr.locality ? String(addr.locality).trim() : null;
  const street = addr.freeform ? String(addr.freeform).trim() : null;
  const address = [street, suburb, 'NSW', postcode].filter(Boolean).join(', ') || null;
  const domain = rootDomain(host);
  const brandName = o.brand?.names?.primary || null;
  const chain = Boolean(o.brand?.wikidata || brandName) && !isLuxuryHouse({ domain, name: brandName || name });
  const confidence = Number.isFinite(Number(o.confidence)) ? Number(o.confidence) : null;

  let weight = mapped.weight;
  weight += 12 * Math.max(0, 1 - kmFromCbd(lat, lng) / 35);
  if (postcode && PREMIUM_POSTCODES.has(postcode)) weight += 5;
  if (confidence != null) weight += confidence * 6;
  if (isLuxuryHouse({ domain, name })) weight += 10;

  return {
    domain,
    place_id: o.id || null,
    name: name.slice(0, 200),
    website,
    category: mapped.category,
    label: mapped.label,
    verticals,
    weight: Math.round(weight * 10) / 10,
    chain,
    locations: 1,
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    address: address ? address.slice(0, 300) : null,
    suburb,
    postcode,
    confidence,
  };
}

/** Keeps one record per website domain (the most promising location) and marks chains. */
export function mergeRecord(byDomain, rec) {
  const prev = byDomain.get(rec.domain);
  if (!prev) { byDomain.set(rec.domain, rec); return; }
  const best = rec.weight > prev.weight ? { ...rec } : prev;
  best.locations = prev.locations + 1;
  best.chain = prev.chain || rec.chain;
  best.verticals = [...new Set([...prev.verticals, ...rec.verticals])];
  byDomain.set(rec.domain, best);
}

/**
 * Final pass: many Sydney locations on one website means a chain. Chains are tried last; brands
 * with a few stores (tagged as a brand in the map data) just a little later.
 */
export function finishRecords(byDomain) {
  const out = [];
  for (const r of byDomain.values()) {
    const house = isLuxuryHouse({ domain: r.domain, name: r.name });
    const many = r.locations > 5;
    const chain = !house && (r.chain || many);
    const penalty = house ? 0 : (many ? 25 : (r.chain ? 10 : 0));
    out.push({ ...r, chain, weight: Math.round((r.weight - penalty) * 10) / 10 });
  }
  return out;
}
