// What Human Studios targets: high-end brands (plus consumer tech, outdoor and civic)
// that can be met in person in Sydney.

export const VERTICALS = {
  fashion: {
    label: 'Fashion & accessories',
    hint: 'Designer labels, swim, bridal, handbags, eyewear',
    places: [
      'luxury fashion boutique', 'fashion designer studio', 'designer clothing label showroom',
      'womenswear designer boutique', 'menswear designer boutique', 'swimwear label',
      'bridal couture designer', 'designer handbags leather goods', 'designer eyewear boutique',
    ],
    osm: [['shop', 'clothes'], ['shop', 'boutique'], ['shop', 'fashion'], ['shop', 'fashion_accessories'], ['shop', 'bag'], ['shop', 'leather'], ['craft', 'dressmaker']],
    web: [
      'Sydney fashion label', 'Sydney based fashion designer', 'Sydney womenswear label', 'Sydney menswear label',
      'Sydney swimwear label', 'Sydney designer label studio', 'Sydney handbag label', 'Sydney bridal designer',
    ],
    keywords: ['fashion', 'label', 'collection', 'womenswear', 'menswear', 'ready-to-wear', 'ready to wear', 'designer', 'apparel', 'swimwear', 'swim', 'knitwear', 'denim', 'dresses', 'tailoring', 'bridal', 'handbags', 'leather goods', 'eyewear', 'sunglasses', 'clothing', 'garments', 'wardrobe', 'resort wear', 'lookbook'],
    price: { premium: 180, luxury: 400 },
  },
  beauty: {
    label: 'Beauty & skincare',
    hint: 'Skincare, cosmetics, haircare, body',
    places: ['luxury skincare brand', 'skincare boutique', 'cosmetics brand store', 'beauty brand flagship store', 'clean beauty store', 'apothecary skincare'],
    osm: [['shop', 'cosmetics']],
    web: ['Sydney skincare brand', 'Sydney based beauty brand', 'Sydney clean beauty brand', 'Sydney cosmetics brand', 'Sydney haircare brand', 'Sydney body care brand'],
    keywords: ['skincare', 'skin care', 'serum', 'moisturiser', 'moisturizer', 'cleanser', 'cosmetics', 'makeup', 'make-up', 'beauty', 'haircare', 'hair care', 'spf', 'sunscreen', 'clean beauty', 'body care', 'complexion', 'lip', 'mascara', 'dermal', 'retinol'],
    price: { premium: 60, luxury: 120 },
  },
  fragrance: {
    label: 'Perfume & fragrance',
    hint: 'Perfumers, fragrance houses, candles',
    places: ['perfumery', 'niche perfume boutique', 'fragrance house', 'perfume brand store', 'luxury candle store', 'home fragrance store'],
    osm: [['shop', 'perfumery'], ['shop', 'candles']],
    web: ['Sydney perfume brand', 'Sydney fragrance house', 'Sydney niche perfumer', 'Sydney luxury candle brand', 'Sydney home fragrance brand'],
    keywords: ['perfume', 'fragrance', 'eau de parfum', 'parfum', 'extrait', 'cologne', 'scent', 'candle', 'perfumer', 'olfactory', 'notes of', 'diffuser', 'home fragrance'],
    price: { premium: 120, luxury: 220 },
  },
  luxury: {
    label: 'Jewellery, watches & luxury lifestyle',
    hint: 'Fine jewellery, watches, homewares, interiors',
    places: ['fine jewellery designer', 'jewellery atelier', 'luxury watch boutique', 'luxury homewares store', 'design store interiors', 'luxury lifestyle boutique'],
    osm: [['shop', 'jewelry'], ['shop', 'watches'], ['shop', 'interior_decoration'], ['shop', 'houseware'], ['craft', 'jeweller']],
    web: ['Sydney fine jewellery brand', 'Sydney jewellery designer', 'Sydney luxury homewares brand', 'Sydney luxury lifestyle brand', 'Sydney ceramics studio brand'],
    keywords: ['jewellery', 'jewelry', 'fine jewellery', 'diamond', 'engagement ring', 'gold', 'sterling silver', 'watch', 'timepiece', 'homewares', 'ceramics', 'interiors', 'furniture', 'lighting', 'objects', 'lifestyle', 'bespoke', 'atelier'],
    price: { premium: 200, luxury: 600 },
  },
  consumer_tech: {
    label: 'Consumer tech',
    hint: 'Audio, wearables, devices, D2C hardware',
    places: ['consumer electronics brand', 'audio equipment company', 'premium headphones store', 'electric bike showroom', 'design technology store'],
    osm: [['shop', 'electronics'], ['shop', 'hifi']],
    web: ['Sydney consumer tech brand', 'Sydney hardware startup consumer product', 'Sydney audio brand', 'Sydney wearable technology company', 'Sydney electric bike brand'],
    keywords: ['headphones', 'speaker', 'audio', 'wearable', 'device', 'gadget', 'hardware', 'smart home', 'bluetooth', 'microphone', 'camera', 'electronics', 'charger', 'e-bike', 'ebike', 'battery', 'app', 'technology', 'tech'],
    price: { premium: 150, luxury: 400 },
  },
  outdoor: {
    label: 'Outdoor apparel & footwear',
    hint: 'Technical outerwear, sneakers, surf, activewear',
    places: ['outdoor clothing brand store', 'technical outerwear store', 'premium sneaker boutique', 'footwear brand store', 'surf brand store', 'activewear brand flagship'],
    osm: [['shop', 'outdoor'], ['shop', 'shoes'], ['shop', 'sports']],
    web: ['Sydney outdoor apparel brand', 'Sydney footwear brand', 'Sydney sneaker brand', 'Sydney activewear brand', 'Sydney surf brand', 'Sydney performance apparel brand'],
    keywords: ['outdoor', 'hiking', 'trail', 'technical', 'waterproof', 'merino', 'footwear', 'sneakers', 'shoes', 'boots', 'running', 'surf', 'activewear', 'performance', 'adventure', 'climbing', 'camping', 'outerwear'],
    price: { premium: 150, luxury: 300 },
  },
  gov_civic: {
    label: 'Government & civic',
    hint: 'Councils, NSW agencies, museums, galleries, festivals',
    places: ['city council', 'council chambers', 'museum', 'public art gallery', 'cultural centre', 'performing arts centre', 'state library', 'festival office'],
    osm: [['amenity', 'townhall'], ['amenity', 'arts_centre'], ['amenity', 'library'], ['tourism', 'museum'], ['tourism', 'gallery'], ['office', 'government']],
    web: ['Sydney council marketing team', 'NSW Government agency brand campaign', 'Sydney cultural institution', 'Sydney festival organisation', 'Sydney museum'],
    keywords: ['council', 'government', 'nsw government', 'museum', 'gallery', 'library', 'festival', 'foundation', 'institute', 'theatre', 'the arts', 'community', 'cultural', 'heritage', 'precinct', 'authority', 'agency', 'department', 'public program'],
    price: null,
  },
};

export const LEAD_TYPES = {
  indie_brand: { label: 'Indie & emerging brands', hint: 'Independent labels and founder-led brands' },
  luxury_house: { label: 'Established luxury houses', hint: 'Heritage houses and big-name brands with Sydney presence' },
  concept_store: { label: 'Concept stores & stockists', hint: 'Curated multi-brand boutiques' },
  civic: { label: 'Government & cultural institutions', hint: 'Used with the Government & civic vertical' },
};

export const CONCEPT_STORE_PLACES = ['concept store', 'multi-brand designer boutique', 'curated lifestyle store', 'designer fashion stockist'];
export const CONCEPT_STORE_WEB = ['Sydney concept store', 'Sydney designer boutique stockist', 'Sydney multi-brand boutique'];

// Listicles from these publishers are mined for the brands they link to.
export const EDITORIAL_DOMAINS = [
  'broadsheet.com.au', 'timeout.com', 'concreteplayground.com', 'theurbanlist.com', 'vogue.com.au',
  'harpersbazaar.com.au', 'marieclaire.com.au', 'elle.com.au', 'russh.com', 'fashionjournal.com.au',
  'ragtrader.com.au', 'gq.com.au', 'buro247.com.au', 'smh.com.au', 'goodfood.com.au', 'qantas.com',
  'beautycrew.com.au', 'popsugar.com.au', 'womensagenda.com.au', 'insideretail.com.au', 'theinteriorseditor.com',
];

export const EDITORIAL_SECTIONS = {
  fashion: ['https://www.broadsheet.com.au/sydney/fashion'],
  beauty: ['https://www.broadsheet.com.au/sydney/fashion'],
  fragrance: ['https://www.broadsheet.com.au/sydney/fashion'],
  luxury: ['https://www.broadsheet.com.au/sydney/art-and-design'],
  outdoor: ['https://www.broadsheet.com.au/sydney/fashion'],
  consumer_tech: [],
  gov_civic: ['https://www.broadsheet.com.au/sydney/art-and-design'],
};

export const EDITORIAL_WEB_QUERIES = {
  fashion: ['best Sydney fashion labels', 'Sydney fashion designers to know'],
  beauty: ['best Sydney skincare brands', 'Sydney beauty brands to know'],
  fragrance: ['Sydney perfume brands to know'],
  luxury: ['Sydney jewellery designers to know'],
  consumer_tech: ['Sydney consumer tech startups to watch'],
  outdoor: ['Sydney activewear brands to know'],
  gov_civic: [],
};

// Strong signals that a site is genuinely high-end.
export const LUXURY_TERMS = [
  'luxury', 'luxurious', 'atelier', 'couture', 'haute', 'bespoke', 'handcrafted', 'hand-crafted', 'handmade',
  'made to order', 'made-to-order', 'limited edition', 'artisan', 'artisanal', 'heritage', 'maison', 'fine jewellery',
  'fine jewelry', '18k', '18ct', 'solid gold', 'cashmere', 'silk', 'italian leather', 'made in italy', 'made in france',
  'made in japan', 'eau de parfum', 'extrait', 'niche fragrance', 'perfumer', 'by appointment', 'private appointment',
  'flagship', 'showroom', 'runway', 'fashion week', 'tailoring', 'savoir-faire', 'craftsmanship',
];
// Softer "considered / premium indie" signals.
export const PREMIUM_TERMS = [
  'premium', 'considered', 'timeless', 'sustainably made', 'ethically made', 'made in australia', 'australian made',
  'organic cotton', 'small batch', 'small-batch', 'independent', 'designed in sydney', 'designed in australia',
  'stockists', 'editorial', 'collaboration', 'capsule', 'seasonal collection', 'linen', 'merino', 'natural fibres',
];
export const MASS_TERMS = ['cheap', 'budget', 'bargain', 'clearance', 'lowest price', 'wholesale prices', 'dropship', 'up to 70% off', 'up to 80% off', 'mega sale', 'everything must go'];

// Global houses and big established names: classified as "luxury_house".
// Matched exactly against the domain's main label (e.g. "louisvuitton" in au.louisvuitton.com).
export const LUXURY_HOUSE_DOMAINS = [
  'louisvuitton', 'chanel', 'hermes', 'dior', 'gucci', 'prada', 'ysl', 'bottegaveneta', 'balenciaga', 'burberry',
  'fendi', 'celine', 'loewe', 'valentino', 'givenchy', 'versace', 'miumiu', 'cartier', 'tiffany', 'bulgari',
  'vancleefarpels', 'rolex', 'omegawatches', 'patek', 'chopard', 'boucheron', 'graff', 'jomalone', 'lelabofragrances',
  'byredo', 'diptyqueparis', 'creedboutique', 'creedfragrances', 'fredericmalle', 'franciscurkdjian', 'tomford',
  'tomfordbeauty', 'aesop', 'cremedelamer', 'sisley-paris', 'guerlain', 'zegna', 'brunellocucinelli', 'maxmara',
  'moncler', 'loropiana', 'ralphlauren', 'montblanc', 'tagheuer', 'jimmychoo', 'ferragamo', 'tods',
  'alexandermcqueen', 'stellamccartney', 'acnestudios', 'jacquemus', 'isabelmarant', 'chloe', 'maisonmargiela',
  'zimmermann', 'scanlantheodore', 'dionlee', 'alexperry', 'carlazampatti', 'leemathews', 'ajeworld', 'christopheresber',
];
// Matched as whole phrases against the business name.
export const LUXURY_HOUSE_NAMES = [
  'louis vuitton', 'chanel', 'hermès', 'hermes', 'dior', 'gucci', 'prada', 'saint laurent', 'bottega veneta',
  'balenciaga', 'burberry', 'fendi', 'celine', 'loewe', 'valentino', 'givenchy', 'versace', 'miu miu', 'cartier',
  'tiffany & co', 'bulgari', 'bvlgari', 'van cleef & arpels', 'rolex', 'omega boutique', 'patek philippe', 'chopard',
  'boucheron', 'graff', 'jo malone', 'le labo', 'byredo', 'diptyque', 'creed', 'maison francis kurkdjian', 'tom ford',
  'aesop', 'la mer', 'sisley paris', 'guerlain', 'zegna', 'brunello cucinelli', 'max mara', 'moncler', 'loro piana',
  'ralph lauren', 'montblanc', 'tag heuer', 'jimmy choo', 'ferragamo', "tod's", 'alexander mcqueen', 'stella mccartney',
  'acne studios', 'jacquemus', 'isabel marant', 'chloé', 'maison margiela', 'zimmermann', 'scanlan theodore', 'dion lee',
  'alex perry', 'carla zampatti', 'lee mathews', 'christopher esber',
];

// Mass-market chains and marketplaces: never leads for a luxury creative studio.
export const MASS_MARKET_DOMAINS = [
  'zara.com', 'hm.com', 'uniqlo.com', 'cottonon.com', 'kmart.com.au', 'target.com.au', 'bigw.com.au', 'myer.com.au',
  'theiconic.com.au', 'asos.com', 'shein.com', 'temu.com', 'amazon.com.au', 'amazon.com', 'ebay.com.au', 'catch.com.au',
  'jbhifi.com.au', 'harveynorman.com.au', 'officeworks.com.au', 'rebelsport.com.au', 'bcf.com.au', 'priceline.com.au',
  'chemistwarehouse.com.au', 'sephora.com.au', 'sephora.com', 'sportsgirl.com.au', 'portmans.com.au', 'jayjays.com.au',
  'glassons.com', 'supre.com.au', 'factorie.com.au', 'lornajane.com', 'lululemon.com.au', 'nike.com', 'adidas.com.au',
  'puma.com', 'newbalance.com.au', 'converse.com.au', 'vans.com.au', 'platypusshoes.com.au', 'footlocker.com.au',
  'theathletesfoot.com.au', 'hypedc.com', 'skechers.com.au', 'crocs.com.au', 'apple.com', 'samsung.com', 'telstra.com.au',
  'optus.com.au', 'aldi.com.au', 'woolworths.com.au', 'coles.com.au', 'bunnings.com.au', 'ikea.com', 'freedom.com.au',
  'adorebeauty.com.au', 'boohoo.com', 'prettylittlething.com.au', 'mecca.com', 'mecca.com.au', 'bonds.com.au',
  'peteralexander.com.au', 'countryroad.com.au', 'witchery.com.au', 'seedheritage.com', 'katies.com.au', 'millers.com.au',
  'rockmans.com.au', 'bigw.com', 'harrisscarfe.com.au', 'specsavers.com.au', 'oporto.com.au',
];
