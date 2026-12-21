// What Human Studios targets: high-end brands, venues and showrooms (plus consumer tech, outdoor
// and civic) that can be met in person in Sydney.

// Each sector: label and hint (the Find page), term (added to your keywords in map searches),
// places (Google Maps queries, with a key), osm (OpenStreetMap tags), web (web-search queries),
// keywords (what its websites say; see classifyVertical) and price (median product price for
// "premium" and "luxury", or null where sites don't list prices).
export const VERTICALS = {
  fashion: {
    label: 'Fashion',
    hint: 'Designer labels, swim, bridal, knitwear',
    places: [
      'luxury fashion boutique', 'fashion designer studio', 'designer clothing label showroom',
      'womenswear designer boutique', 'menswear designer boutique', 'swimwear label', 'bridal couture designer',
    ],
    osm: [['shop', 'clothes'], ['shop', 'boutique'], ['shop', 'fashion'], ['craft', 'dressmaker']],
    web: [
      'Sydney fashion label', 'Sydney based fashion designer', 'Sydney womenswear label', 'Sydney menswear label',
      'Sydney swimwear label', 'Sydney designer label studio', 'Sydney bridal designer',
    ],
    keywords: ['fashion', 'label', 'collection', 'womenswear', 'menswear', 'ready-to-wear', 'ready to wear', 'designer', 'apparel', 'swimwear', 'swim', 'knitwear', 'denim', 'dresses', 'tailoring', 'bridal', 'clothing', 'garments', 'wardrobe', 'resort wear', 'lookbook'],
    price: { premium: 180, luxury: 400 },
  },
  leather: {
    label: 'Leather goods & accessories',
    term: 'leather goods',
    hint: 'Handbags, leather goods, luggage, eyewear, millinery',
    places: ['designer handbags leather goods', 'leather goods atelier', 'luxury luggage store', 'designer eyewear boutique', 'milliner hats'],
    osm: [['shop', 'bag'], ['shop', 'leather'], ['shop', 'fashion_accessories']],
    web: ['Sydney handbag label', 'Sydney leather goods brand', 'Sydney leather workshop', 'Sydney eyewear brand', 'Sydney milliner', 'Sydney accessories label'],
    keywords: ['handbags', 'handbag', 'leather goods', 'leather', 'bags', 'tote', 'totes', 'clutch', 'wallets', 'wallet', 'belts', 'luggage', 'travel bags', 'card holder', 'cardholder', 'accessories', 'eyewear', 'sunglasses', 'millinery', 'milliner', 'hats', 'scarves', 'leatherwork', 'saddlery', 'full-grain', 'hand-stitched'],
    price: { premium: 200, luxury: 600 },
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
    term: 'jewellery',
    hint: 'Fine jewellery, watches, homewares',
    places: ['fine jewellery designer', 'jewellery atelier', 'luxury watch boutique', 'luxury homewares store', 'luxury lifestyle boutique'],
    osm: [['shop', 'jewelry'], ['shop', 'watches'], ['shop', 'interior_decoration'], ['shop', 'houseware'], ['craft', 'jeweller']],
    web: ['Sydney fine jewellery brand', 'Sydney jewellery designer', 'Sydney luxury homewares brand', 'Sydney luxury lifestyle brand', 'Sydney ceramics studio brand'],
    keywords: ['jewellery', 'jewelry', 'fine jewellery', 'diamond', 'engagement ring', 'gold', 'sterling silver', 'watch', 'timepiece', 'homewares', 'ceramics', 'interiors', 'objects', 'lifestyle', 'bespoke', 'atelier'],
    price: { premium: 200, luxury: 600 },
  },
  furniture: {
    label: 'Designer furniture & lighting',
    term: 'furniture',
    hint: 'Furniture, lighting and rugs, makers and showrooms',
    places: ['designer furniture showroom', 'luxury furniture store', 'designer lighting showroom', 'contemporary furniture design store', 'furniture designer maker', 'designer rug store'],
    osm: [['shop', 'furniture'], ['shop', 'lighting']],
    web: ['Sydney designer furniture brand', 'Sydney furniture designer maker', 'Sydney lighting design brand', 'Sydney designer furniture showroom', 'Sydney rug designer'],
    keywords: ['furniture', 'designer furniture', 'outdoor furniture', 'sofa', 'sofas', 'armchair', 'armchairs', 'dining table', 'dining chairs', 'chairs', 'sideboard', 'upholstery', 'lighting', 'pendant lights', 'pendant lighting', 'floor lamps', 'table lamps', 'lamps', 'rugs', 'rug', 'design classics', 'collectible design'],
    price: { premium: 1500, luxury: 4000 },
  },
  art: {
    label: 'Art & collectibles',
    term: 'gallery',
    hint: 'Commercial galleries, auction houses, antiques',
    places: ['contemporary art gallery', 'commercial art gallery', 'fine art gallery', 'auction house', 'antiques dealer', 'art advisory'],
    osm: [['shop', 'art'], ['shop', 'antiques'], ['shop', 'collector'], ['tourism', 'gallery']],
    web: ['Sydney contemporary art gallery', 'Sydney commercial gallery represented artists', 'Sydney auction house', 'Sydney antiques dealer', 'Sydney art advisory'],
    keywords: ['art', 'artist', 'artists', 'artwork', 'artworks', 'exhibition', 'exhibitions', 'gallery', 'contemporary art', 'fine art', 'paintings', 'painting', 'sculpture', 'works on paper', 'prints', 'represented artists', 'available works', 'collectors', 'collector', 'collectibles', 'collectables', 'auction', 'auctions', 'antiques', 'antique', 'provenance', 'memorabilia', 'art advisory', 'framing'],
    price: null,
  },
  wine: {
    label: 'Wine & spirits',
    term: 'wine',
    hint: 'Wine bars, wineries, distilleries and merchants',
    places: ['wine bar', 'natural wine bar', 'urban winery cellar door', 'craft distillery', 'gin distillery', 'fine wine merchant', 'independent wine shop'],
    osm: [['shop', 'wine'], ['craft', 'winery'], ['craft', 'distillery']],
    web: ['Sydney wine bar', 'Sydney natural wine bar', 'Sydney distillery', 'Sydney gin distillery', 'Sydney wine merchant', 'Sydney urban winery'],
    keywords: ['wine', 'wines', 'wine bar', 'winery', 'vineyard', 'cellar door', 'cellar', 'sommelier', 'by the glass', 'wine list', 'natural wine', 'winemaker', 'distillery', 'distilled', 'spirits', 'gin', 'whisky', 'whiskey', 'rum', 'vermouth', 'amaro', 'single malt', 'tastings'],
    price: { premium: 45, luxury: 100 },
  },
  hotels: {
    label: 'Hotels & resorts',
    term: 'hotel',
    hint: 'Luxury and boutique hotels, resorts, retreats',
    places: ['luxury hotel', 'boutique hotel', 'five star hotel', 'luxury resort', 'design hotel', 'luxury retreat'],
    osm: [['tourism', 'hotel']],
    web: ['Sydney boutique hotel', 'Sydney luxury hotel', 'Sydney design hotel', 'new hotel opening Sydney', 'Sydney luxury retreat'],
    keywords: ['hotel', 'hotels', 'resort', 'boutique hotel', 'luxury hotel', 'accommodation', 'rooms', 'suites', 'suite', 'guest rooms', 'your stay', 'stay with us', 'book your stay', 'check-in', 'check-out', 'room service', 'concierge', 'retreat', 'villa', 'villas', 'guesthouse', 'bed and breakfast', 'staycation', 'overnight'],
    price: null,
  },
  clubs: {
    label: 'Private clubs & sport',
    term: 'club',
    hint: 'Members, golf and tennis clubs, racing, sport',
    places: ['private members club', 'golf club', 'country club', 'tennis club', 'racecourse', 'polo club'],
    osm: [['leisure', 'golf_course']],
    web: ['Sydney private members club', 'Sydney golf club membership', 'Sydney tennis club membership', 'Sydney country club', 'Sydney polo club'],
    keywords: ['club', 'members', 'membership', 'members club', 'private club', 'golf', 'golf club', 'golf course', 'country club', 'tennis', 'tennis club', 'racing', 'racecourse', 'polo', 'equestrian', 'reciprocal clubs', 'clubhouse', 'pro shop', 'season tickets', 'stadium', 'rowing'],
    price: null,
  },
  yachting: {
    label: 'Yachting',
    term: 'yacht',
    hint: 'Yacht sales and charter, marinas, sailing',
    places: ['yacht charter', 'luxury yacht charter', 'yacht broker', 'yacht sales', 'marina', 'sailing school', 'yacht club'],
    osm: [['leisure', 'marina'], ['shop', 'boat'], ['club', 'sailing']],
    web: ['Sydney yacht charter', 'Sydney luxury yacht charter', 'Sydney yacht broker', 'Sydney yacht sales', 'Sydney superyacht', 'Sydney sailing school'],
    keywords: ['yacht', 'yachts', 'yachting', 'superyacht', 'superyachts', 'sailing', 'sail', 'catamaran', 'catamarans', 'marina', 'berths', 'berth', 'charter', 'charters', 'skipper', 'crewed', 'regatta', 'motor yacht', 'cruiser', 'harbour cruise', 'nautical'],
    price: null,
  },
  auto: {
    label: 'Prestige automotive',
    term: 'cars',
    hint: 'Prestige and classic cars, restorers, motorsport',
    places: ['prestige car dealer', 'luxury car showroom', 'supercar dealer', 'classic car dealer', 'classic car restoration', 'luxury motorcycle dealer'],
    osm: [['shop', 'car'], ['shop', 'motorcycle']],
    web: ['Sydney prestige car dealer', 'Sydney supercar dealer', 'Sydney classic car dealer', 'Sydney classic car restoration', 'Sydney luxury car showroom'],
    keywords: ['prestige', 'supercar', 'supercars', 'classic car', 'classic cars', 'collector cars', 'luxury cars', 'performance cars', 'restoration', 'concours', 'motorsport', 'test drive', 'pre-owned', 'coupe', 'convertible', 'porsche', 'ferrari', 'lamborghini', 'mclaren', 'bentley', 'rolls-royce', 'aston martin', 'maserati', 'mercedes-benz', 'bmw', 'audi', 'lexus', 'range rover', 'jaguar', 'ducati'],
    price: null,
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
    hint: 'Councils, NSW agencies, museums, public galleries, festivals',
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
  venue: { label: 'Venues & showrooms', hint: 'Hotels, clubs, galleries, marinas, car showrooms and wine bars' },
  civic: { label: 'Government & cultural institutions', hint: 'Used with the Government & civic vertical' },
  // Partners: they hire a production studio for someone else. A search looks for them only when it picks them.
  agency: { label: 'Agencies', hint: 'PR, talent, influencer and creative agencies that name luxury clients' },
  distributor: { label: 'Distributors', hint: 'Australian distributors of luxury brands' },
};

// Map and web searches for agencies and distributors (only run when a search picks those lead types).
export const PARTNER_SEARCH = {
  agency: {
    places: ['fashion PR agency', 'luxury PR agency', 'beauty PR agency', 'talent management agency', 'influencer talent agency'],
    web: ['Sydney fashion PR agency', 'Sydney luxury PR agency', 'Sydney beauty and fragrance PR agency', 'Sydney influencer talent management agency', 'Sydney creative agency luxury brands'],
  },
  distributor: {
    places: ['luxury brand distributor', 'fragrance distributor', 'designer furniture distributor', 'fashion brand distributor'],
    web: ['exclusive Australian distributor luxury brands Sydney', 'Australian distributor niche fragrance', 'Australian distributor luxury skincare', 'Australian distributor designer furniture Sydney showroom'],
  },
};

// Luxury and high-end brands an agency names as clients, or a distributor as the brands it carries, by sector.
// A partner is kept only when its own site names at least two (src/scraper/partners.js). Names that are also
// common words or first names (Celine, Kilian, Mulberry, Baxter...) are left out, or kept only in a longer form.
export const PARTNER_BRANDS = {
  fashion: [
    'Louis Vuitton', 'Chanel', 'Hermès', 'Dior', 'Gucci', 'Prada', 'Saint Laurent', 'Bottega Veneta', 'Balenciaga',
    'Burberry', 'Fendi', 'Loewe', 'Valentino', 'Givenchy', 'Versace', 'Miu Miu', 'Zegna', 'Brunello Cucinelli', 'Max Mara',
    'Moncler', 'Loro Piana', 'Ralph Lauren', 'Alexander McQueen', 'Stella McCartney', 'Acne Studios', 'Jacquemus',
    'Isabel Marant', 'Maison Margiela', 'The Row', 'Khaite', 'Toteme', 'Jil Sander', 'Marni', 'Lanvin',
    'Dolce & Gabbana', 'Giorgio Armani', 'Tom Ford',
    'Zimmermann', 'Camilla and Marc', 'Bassike', 'Dion Lee', 'Aje', 'Christopher Esber', 'Romance Was Born',
    'Ginger & Smart', 'Manning Cartell', 'Venroy', 'Ksubi', 'Bec + Bridge', 'Shona Joy', 'Rebecca Vallance', 'Albus Lumen',
    'Bianca Spender', 'Carla Zampatti', 'Scanlan Theodore', 'Alex Perry', 'Lee Mathews', 'Toni Maticevski', 'Alémais',
    'Nagnata', 'Anna Quan', 'Jac + Jack', 'Viktoria & Woods', 'Hansen & Gretel', 'St. Agni', 'Matteau',
  ],
  leather: [
    'Jimmy Choo', 'Ferragamo', "Tod's", 'Goyard', 'Delvaux', 'Manolo Blahnik', 'Christian Louboutin', 'Aquazzura',
    'Valextra', 'Oroton',
  ],
  beauty: [
    'La Mer', 'La Prairie', 'Sisley Paris', 'Guerlain', 'Lancôme', 'Augustinus Bader', 'Dr Barbara Sturm', 'Natura Bissé',
    'Valmont', 'Clé de Peau', 'Chantecaille', 'Tatcha', 'Charlotte Tilbury', 'Aesop', 'Sodashi', 'Grown Alchemist',
  ],
  fragrance: [
    'Jo Malone', 'Le Labo', 'Byredo', 'Diptyque', 'Creed', 'Maison Francis Kurkdjian', 'Frédéric Malle', "Penhaligon's",
    'Acqua di Parma', 'Xerjoff', 'Amouage', 'Serge Lutens', 'Clive Christian', 'Roja Parfums', 'Ormonde Jayne',
    'Parfums de Marly', 'Initio', 'Maison Crivelli', 'Memo Paris', 'Jean Paul Gaultier', 'Carolina Herrera',
    'Viktor & Rolf', 'Narciso Rodriguez', 'Goldfield & Banks', 'Ministry of Scent',
  ],
  luxury: [
    'Cartier', 'Tiffany & Co', 'Bulgari', 'Bvlgari', 'Van Cleef & Arpels', 'Rolex', 'Omega Watches', 'Patek Philippe',
    'Audemars Piguet', 'Vacheron Constantin', 'Jaeger-LeCoultre', 'IWC Schaffhausen', 'Breitling', 'Hublot', 'Panerai',
    'Grand Seiko', 'TAG Heuer', 'Chopard', 'Boucheron', 'Graff', 'Chaumet', 'Pomellato', 'Messika', 'Piaget', 'De Beers',
    'Harry Winston', 'Montblanc', 'Paspaley', 'Autore', 'Hardy Brothers',
  ],
  furniture: [
    'B&B Italia', 'Cassina', 'Minotti', 'Poltrona Frau', 'Molteni&C', 'Flos', 'Vitra', 'Fritz Hansen', 'Knoll', 'Artemide',
    'Louis Poulsen', 'Tom Dixon', 'Gubi', 'Carl Hansen & Søn', 'Moroso', 'Ligne Roset', 'Edra',
    'Living Divani', 'Kettal', 'Tribù', 'Glas Italia', 'Bocci', 'Lasvit', 'Vipp',
  ],
  wine: [
    'Krug', 'Dom Pérignon', 'Louis Roederer', 'Bollinger', 'Ruinart', 'Veuve Clicquot', 'Moët & Chandon', 'Taittinger',
    'Perrier-Jouët', 'Billecart-Salmon', 'Pol Roger', 'Laurent-Perrier', 'Henschke', 'The Macallan', 'Rémy Martin',
    'Château Margaux', 'Sassicaia', 'Opus One',
  ],
  auto: ['Ferrari', 'Lamborghini', 'Rolls-Royce', 'Aston Martin', 'Maserati', 'Porsche', 'Bugatti', 'Bentley Motors', 'McLaren Automotive'],
  yachting: ['Sunseeker', 'Azimut', 'Princess Yachts', 'Ferretti', 'Benetti', 'Feadship', 'Pershing', 'Riva Yachts'],
  consumer_tech: ['Bang & Olufsen', 'Bowers & Wilkins', 'Devialet', 'Leica', 'Hasselblad'],
  hotels: ['Park Hyatt', 'Ritz-Carlton', 'Mandarin Oriental', 'Six Senses', 'Belmond', 'Raffles', 'Capella', 'Rosewood Hotels', 'Aman Resorts', 'Four Seasons Hotel'],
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
  leather: ['https://www.broadsheet.com.au/sydney/fashion'],
  beauty: ['https://www.broadsheet.com.au/sydney/fashion'],
  fragrance: ['https://www.broadsheet.com.au/sydney/fashion'],
  luxury: ['https://www.broadsheet.com.au/sydney/art-and-design'],
  furniture: ['https://www.broadsheet.com.au/sydney/art-and-design'],
  art: ['https://www.broadsheet.com.au/sydney/art-and-design'],
  wine: [],
  hotels: [],
  clubs: [],
  yachting: [],
  auto: [],
  outdoor: ['https://www.broadsheet.com.au/sydney/fashion'],
  consumer_tech: [],
  gov_civic: ['https://www.broadsheet.com.au/sydney/art-and-design'],
};

export const EDITORIAL_WEB_QUERIES = {
  fashion: ['best Sydney fashion labels', 'Sydney fashion designers to know'],
  beauty: ['best Sydney skincare brands', 'Sydney beauty brands to know'],
  fragrance: ['Sydney perfume brands to know'],
  luxury: ['Sydney jewellery designers to know'],
  leather: ['Sydney leather goods brands to know'],
  furniture: ['Sydney furniture designers to know'],
  art: ['best commercial art galleries Sydney'],
  wine: ['best wine bars Sydney', 'best Sydney distilleries'],
  hotels: ['best boutique hotels Sydney'],
  clubs: [],
  yachting: [],
  auto: [],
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
  // The newer sectors: hotels, clubs, yachts, art, wine, cars, furniture and leather.
  'five-star', 'five star', 'boutique hotel', 'luxury hotel', 'luxury resort', 'butler', 'private members', 'members only',
  'members-only', 'superyacht', 'superyachts', 'blue-chip', 'museum quality', 'museum-quality', 'provenance', 'grand cru',
  'premier cru', 'single estate', 'concours', 'coachbuilt', 'hand-built', 'supercar', 'supercars', 'designer furniture',
  'designer lighting', 'design classics', 'full-grain', 'full grain', 'vegetable-tanned', 'vegetable tanned', 'hand-stitched',
  'hand stitched',
];
// Softer "considered / premium indie" signals.
export const PREMIUM_TERMS = [
  'premium', 'considered', 'timeless', 'sustainably made', 'ethically made', 'made in australia', 'australian made',
  'organic cotton', 'small batch', 'small-batch', 'independent', 'designed in sydney', 'designed in australia',
  'stockists', 'editorial', 'collaboration', 'capsule', 'seasonal collection', 'linen', 'merino', 'natural fibres',
  'small producers', 'small producer', 'minimal intervention', 'natural wine', 'biodynamic', 'cellar door', 'private dining',
  'architect-designed', 'contemporary design', 'scandinavian design', 'italian design', 'made to measure', 'collectors',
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
  // Bottle-shop chains (Wine & spirits is wine bars, wineries, distilleries and merchants only).
  'danmurphys.com.au', 'bws.com.au', 'liquorland.com.au', 'firstchoiceliquor.com.au', 'vintagecellars.com.au',
  'thirstycamel.com.au', 'bottlemart.com.au', 'cellarbrations.com.au', 'thebottle-o.com.au', 'portersliquor.com.au',
  'liquorlegends.com.au', 'iga.com.au',
  // Furniture, homewares and lighting chains.
  'fantasticfurniture.com.au', 'amart.com.au', 'snooze.com.au', 'fortywinks.com.au', 'bedshed.com.au', 'adairs.com.au',
  'templeandwebster.com.au', 'beaconlighting.com.au', 'zanui.com.au',
  // Budget and mid-range hotel and apartment chains.
  'travelodge.com.au', 'questapartments.com.au', 'yha.com.au', 'choicehotels.com.au', 'bestwestern.com.au', 'oakshotels.com',
  'meritonsuites.com.au',
  // Bag and eyewear chains.
  'strandbags.com.au', 'sunglasshut.com', 'opsm.com.au',
];
