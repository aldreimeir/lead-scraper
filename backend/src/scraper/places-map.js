// Maps Overture Maps place categories onto Human Studios' sectors, and turns a raw place into a
// directory record. Pure functions (no database), so they are easy to test.
import { normalizeWebsite, hostOf, rootDomain, isNonBrandHost, isMassMarket, isLuxuryHouse } from './filters.js';
import { inBbox, postcodeIsSydney } from './sydney.js';

// category key -> [sectors, weight (how promising the category is), label].
// Each label names the category with a word the sector classifier knows (see score.js), so the
// directory's category counts as evidence for the sector alongside what the website says.
const C = (verticals, weight, label) => ({ verticals, weight, label });
export const CATEGORY_MAP = {
  // Fashion & accessories
  designer_clothing: C(['fashion'], 30, 'Designer clothing label'),
  fashion_boutique: C(['fashion'], 28, 'Fashion boutique'),
  clothing_company: C(['fashion'], 26, 'Clothing label'),
  handbag_store: C(['fashion'], 24, 'Handbags and leather goods'),
  leather_goods_store: C(['fashion'], 24, 'Leather goods and handbags'),
  womens_clothing_store: C(['fashion'], 22, 'Womenswear clothing store'),
  mens_clothing_store: C(['fashion'], 22, 'Menswear clothing store'),
  swimwear_store: C(['fashion', 'outdoor'], 22, 'Swimwear and surf label'),
  fashion_accessories_store: C(['fashion'], 20, 'Fashion accessories'),
  bridal_shop: C(['fashion'], 20, 'Bridal fashion boutique'),
  lingerie_store: C(['fashion'], 18, 'Lingerie fashion label'),
  apparel_manufacturer: C(['fashion'], 18, 'Apparel and clothing maker'),
  leather_products_manufacturer: C(['fashion'], 18, 'Leather goods maker'),
  formal_wear_store: C(['fashion'], 16, 'Formal wear and tailoring'),
  hat_store: C(['fashion'], 16, 'Millinery and fashion accessories'),
  denim_wear_store: C(['fashion'], 16, 'Denim clothing'),
  sunglasses_store: C(['fashion'], 16, 'Sunglasses and eyewear'),
  bags_luggage_company: C(['fashion'], 14, 'Handbags and luggage label'),
  clothing_store: C(['fashion'], 14, 'Clothing store'),
  shoe_store: C(['fashion', 'outdoor'], 14, 'Shoes and fashion footwear'),
  fashion_and_apparel_store: C(['fashion'], 12, 'Fashion and apparel store'),
  footwear_wholesaler: C(['fashion', 'outdoor'], 12, 'Footwear label'),
  tailor: C(['fashion'], 12, 'Tailoring'),
  custom_clothing_store: C(['fashion'], 12, 'Custom clothing and tailoring'),
  eyewear_store: C(['fashion'], 10, 'Eyewear store'),
  plus_size_clothing_store: C(['fashion'], 10, 'Clothing store'),
  pop_up_store: C(['fashion'], 8, 'Fashion pop-up store'),
  luggage_store: C(['fashion'], 8, 'Luggage and leather goods'),
  childrens_clothing_store: C(['fashion'], 8, "Children's clothing"),
  maternity_wear: C(['fashion'], 8, 'Maternity clothing'),
  second_hand_clothing_store: C(['fashion'], 6, 'Vintage clothing'),
  clothing_rental: C(['fashion'], 6, 'Designer clothing rental'),
  dancewear_store: C(['fashion'], 6, 'Dancewear clothing'),
  t_shirt_store: C(['fashion'], 6, 'T-shirt clothing label'),
  textile_manufacturer: C(['fashion'], 6, 'Textiles and apparel'),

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
  lighting_store: C(['luxury'], 14, 'Lighting and interiors store'),
  rug_store: C(['luxury'], 14, 'Rugs and interiors'),
  furniture_store: C(['luxury'], 12, 'Furniture and homewares store'),
  furniture_manufacturer: C(['luxury'], 12, 'Furniture maker'),
  home_goods_store: C(['luxury'], 12, 'Homewares store'),
  linen_store: C(['luxury'], 12, 'Linen and homewares'),
  interior_design: C(['luxury'], 10, 'Interiors and design studio'),
  furniture_accessory_store: C(['luxury'], 10, 'Furniture and homewares'),
  bedding_and_bath_store: C(['luxury'], 10, 'Linen and homewares'),
  lighting_fixture_manufacturer: C(['luxury'], 10, 'Lighting design'),
  antique_store: C(['luxury'], 10, 'Antiques and objects'),
  product_design: C(['luxury', 'consumer_tech'], 10, 'Product design (furniture, objects and hardware)'),
  outdoor_furniture_store: C(['luxury'], 8, 'Outdoor furniture'),
  wallpaper_store: C(['luxury'], 8, 'Wallpaper and interiors'),
  lighting_fixtures_and_equipment: C(['luxury'], 8, 'Lighting'),
  gift_shop: C(['luxury'], 8, 'Gifts, homewares and lifestyle store'),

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
  art_gallery: C(['gov_civic'], 14, 'Art gallery'),
  library: C(['gov_civic'], 12, 'Library'),
  community_and_government: C(['gov_civic'], 10, 'Community and government'),
  theatrical_production: C(['gov_civic'], 10, 'Theatre company'),
  arts_and_entertainment: C(['gov_civic'], 6, 'Arts and cultural venue'),
  historic_site: C(['gov_civic'], 6, 'Heritage site'),
  civic_organization: C(['gov_civic'], 6, 'Civic and community organisation'),

  // Shops with no finer category: only the website can say what they sell.
  shopping: C(['fashion', 'beauty', 'fragrance', 'luxury', 'outdoor', 'consumer_tech'], 3, 'Shop'),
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
      hit = { verticals: p.verticals, weight: p.weight - 4, label: `${humanize(primary || parent)} (${p.label.toLowerCase()})`, category: primary || parent };
    }
  }
  if (!hit) return null;
  const verticals = new Set(hit.verticals);
  let { weight } = hit;
  for (const alt of alternates || []) {
    const a = CATEGORY_MAP[alt];
    if (!a || a.weight < 12) continue;
    a.verticals.forEach((v) => verticals.add(v));
    weight = Math.max(weight, a.weight - 4);
  }
  return { category: hit.category, label: hit.label, verticals: [...verticals], weight };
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
  const mapped = mapCategory({
    primary: tax.primary || o.categories?.primary || o.basic_category,
    hierarchy: tax.hierarchy,
    alternates: tax.alternates || o.categories?.alternate,
    basic: o.basic_category,
  });
  if (!mapped) return null;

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
    verticals: mapped.verticals,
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
