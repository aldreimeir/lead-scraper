// A curated starting list of Sydney organisations. Civic entries are known to be in Sydney;
// brand entries are still crawled and must pass the normal Sydney + quality checks.

const civic = (category, list) => list.map(([name, website]) => ({ name, website, category, vertical: 'gov_civic', seededSydney: true }));

export const STARTER_CIVIC = [
  ...civic('Local council', [
    ['City of Sydney', 'cityofsydney.nsw.gov.au'], ['Waverley Council', 'waverley.nsw.gov.au'],
    ['Woollahra Municipal Council', 'woollahra.nsw.gov.au'], ['Inner West Council', 'innerwest.nsw.gov.au'],
    ['North Sydney Council', 'northsydney.nsw.gov.au'], ['Randwick City Council', 'randwick.nsw.gov.au'],
    ['Northern Beaches Council', 'northernbeaches.nsw.gov.au'], ['City of Parramatta', 'cityofparramatta.nsw.gov.au'],
    ['Mosman Council', 'mosman.nsw.gov.au'], ['Willoughby City Council', 'willoughby.nsw.gov.au'],
    ['Lane Cove Council', 'lanecove.nsw.gov.au'], ['City of Ryde', 'ryde.nsw.gov.au'],
    ['Bayside Council', 'bayside.nsw.gov.au'], ['Georges River Council', 'georgesriver.nsw.gov.au'],
    ['Sutherland Shire Council', 'sutherlandshire.nsw.gov.au'], ['City of Canterbury Bankstown', 'cbcity.nsw.gov.au'],
    ['Ku-ring-gai Council', 'krg.nsw.gov.au'], ['Hornsby Shire Council', 'hornsby.nsw.gov.au'],
    ['The Hills Shire Council', 'thehills.nsw.gov.au'], ['Blacktown City Council', 'blacktown.nsw.gov.au'],
    ['Cumberland City Council', 'cumberland.nsw.gov.au'], ['Strathfield Council', 'strathfield.nsw.gov.au'],
    ['Burwood Council', 'burwood.nsw.gov.au'], ['City of Canada Bay', 'canadabay.nsw.gov.au'],
    ["Hunter's Hill Council", 'huntershill.nsw.gov.au'], ['Liverpool City Council', 'liverpool.nsw.gov.au'],
    ['Penrith City Council', 'penrithcity.nsw.gov.au'], ['Campbelltown City Council', 'campbelltown.nsw.gov.au'],
    ['Fairfield City Council', 'fairfieldcity.nsw.gov.au'], ['Camden Council', 'camden.nsw.gov.au'],
  ]),
  ...civic('Cultural institution', [
    ['Sydney Opera House', 'sydneyoperahouse.com'], ['Art Gallery of NSW', 'artgallery.nsw.gov.au'],
    ['Museum of Contemporary Art Australia', 'mca.com.au'], ['Powerhouse', 'powerhouse.com.au'],
    ['Australian Museum', 'australian.museum'], ['State Library of NSW', 'sl.nsw.gov.au'],
    ['Museums of History NSW', 'mhnsw.au'], ['Australian National Maritime Museum', 'sea.museum'],
    ['White Rabbit Gallery', 'whiterabbitcollection.org'], ['Carriageworks', 'carriageworks.com.au'],
    ['Australian Design Centre', 'australiandesigncentre.com'], ['National Art School', 'nas.edu.au'],
    ['4A Centre for Contemporary Asian Art', '4a.com.au'], ['Artspace', 'artspace.org.au'],
    ['Sydney Jewish Museum', 'sydneyjewishmuseum.com.au'], ['Australian Centre for Photography', 'acp.org.au'],
    ['Royal Botanic Garden Sydney', 'botanicgardens.org.au'], ['Taronga Zoo', 'taronga.org.au'],
  ]),
  ...civic('Performing arts', [
    ['Sydney Theatre Company', 'sydneytheatre.com.au'], ['Sydney Dance Company', 'sydneydancecompany.com'],
    ['Opera Australia', 'opera.org.au'], ['Sydney Symphony Orchestra', 'sydneysymphony.com'],
    ['Australian Chamber Orchestra', 'aco.com.au'], ['Bangarra Dance Theatre', 'bangarra.com.au'],
    ['Belvoir', 'belvoir.com.au'], ['Griffin Theatre Company', 'griffintheatre.com.au'],
    ['City Recital Hall', 'cityrecitalhall.com'], ['Seymour Centre', 'seymourcentre.com'],
  ]),
  ...civic('Festival & event', [
    ['Sydney Festival', 'sydneyfestival.org.au'], ['Vivid Sydney', 'vividsydney.com'],
    ['Biennale of Sydney', 'biennaleofsydney.art'], ['Sydney Film Festival', 'sff.org.au'],
    ["Sydney Writers' Festival", 'swf.org.au'], ['Sydney Gay and Lesbian Mardi Gras', 'mardigras.org.au'],
    ['Sydney Fringe', 'sydneyfringe.com'], ['Sculpture by the Sea', 'sculpturebythesea.com'],
    ['Sydney Contemporary', 'sydneycontemporary.com.au'], ['Royal Agricultural Society of NSW', 'rasnsw.com.au'],
  ]),
  ...civic('Government agency & precinct', [
    ['Destination NSW', 'destinationnsw.com.au'], ['Create NSW', 'create.nsw.gov.au'],
    ['Sydney Olympic Park', 'sydneyolympicpark.com.au'], ['The Rocks', 'therocks.com'],
    ['Darling Harbour', 'darlingharbour.com'], ['Sydney Harbour Federation Trust', 'harbourtrust.gov.au'],
    ['Committee for Sydney', 'sydney.org.au'], ['ICC Sydney', 'iccsydney.com.au'],
  ]),
];

const brand = (vertical, list, leadTypeHint = null) => list.map(([name, website]) => ({ name, website, vertical, leadTypeHint, seededSydney: false }));

export const STARTER_BRANDS = [
  ...brand('fashion', [
    ['Zimmermann', 'zimmermann.com'], ['Camilla and Marc', 'camillaandmarc.com'], ['Bassike', 'bassike.com'],
    ['Dion Lee', 'dionlee.com'], ['Aje', 'ajeworld.com.au'], ['Christopher Esber', 'christopheresber.com'],
    ['Romance Was Born', 'romancewasborn.com'], ['Ginger & Smart', 'gingerandsmart.com'],
    ['Manning Cartell', 'manningcartell.com.au'], ['Sir the Label', 'sirthelabel.com'], ['Venroy', 'venroy.com.au'],
    ['Ksubi', 'ksubi.com'], ['Bec + Bridge', 'becandbridge.com.au'], ['Shona Joy', 'shonajoy.com.au'],
    ['Rebecca Vallance', 'rebeccavallance.com'], ['Albus Lumen', 'albuslumen.com'], ['Camilla', 'camilla.com'],
    ['Bianca Spender', 'biancaspender.com'], ['Carla Zampatti', 'carlazampatti.com.au'], ['Oroton', 'oroton.com'],
  ]),
  ...brand('outdoor', [['Zanerobe', 'zanerobe.com'], ['P.E Nation', 'penation.com']]),
  ...brand('beauty', [['Go-To Skincare', 'gotoskincare.com']]),
  ...brand('fragrance', [['Goldfield & Banks', 'goldfieldandbanks.com'], ['Ministry of Scent', 'ministryofscent.com']]),
  ...brand('luxury', [['Natalie Marie Jewellery', 'nataliemariejewellery.com'], ['Sarah & Sebastian', 'sarahandsebastian.com'], ['By Charlotte', 'bycharlotte.com.au']]),
  ...brand('consumer_tech', [['RØDE', 'rode.com']]),
  ...brand('fashion', [['Incu', 'incu.com']], 'concept_store'),
];

export function starterCandidates(verticals) {
  const want = new Set(verticals);
  return [...STARTER_CIVIC, ...STARTER_BRANDS]
    .filter((s) => want.has(s.vertical))
    .map((s) => ({
      name: s.name,
      website: `https://${s.website}/`, // crawlSite retries with www. if the bare domain fails
      source: 'starter',
      sourceUrl: null,
      vertical: s.vertical,
      category: s.category || null,
      leadTypeHint: s.leadTypeHint || (s.vertical === 'gov_civic' ? 'civic' : null),
      seededSydney: s.seededSydney,
    }));
}
