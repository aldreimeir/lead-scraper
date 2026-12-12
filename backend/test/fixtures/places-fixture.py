# Writes the small Overture-style places files used by the directory test (integration.test.js).
# The businesses are made up, apart from one well-known label that checks luxury houses are not
# treated as chains. Run: python3 places-fixture.py (needs pyarrow).
import pyarrow as pa
import pyarrow.parquet as pq

schema = pa.schema([
    ('id', pa.string()),
    ('names', pa.struct([('primary', pa.string())])),
    ('websites', pa.list_(pa.string())),
    ('basic_category', pa.string()),
    ('taxonomy', pa.struct([('primary', pa.string()), ('hierarchy', pa.list_(pa.string())), ('alternates', pa.list_(pa.string()))])),
    ('addresses', pa.list_(pa.struct([('freeform', pa.string()), ('locality', pa.string()), ('postcode', pa.string()), ('region', pa.string()), ('country', pa.string())]))),
    ('bbox', pa.struct([('xmin', pa.float32()), ('xmax', pa.float32()), ('ymin', pa.float32()), ('ymax', pa.float32())])),
    ('operating_status', pa.string()),
    ('confidence', pa.float64()),
    ('brand', pa.struct([('wikidata', pa.string()), ('names', pa.struct([('primary', pa.string())]))])),
])

def place(pid, name, cat, websites, lat, lng, suburb=None, postcode=None, street=None, status='open', conf=0.8, brand=None, hierarchy=None, alternates=None):
    return {
        'id': pid,
        'names': {'primary': name},
        'websites': websites,
        'basic_category': cat,
        'taxonomy': {'primary': cat, 'hierarchy': hierarchy or ['shopping', cat], 'alternates': alternates or []},
        'addresses': [{'freeform': street, 'locality': suburb, 'postcode': postcode, 'region': 'NSW', 'country': 'AU'}] if suburb else [],
        'bbox': {'xmin': lng, 'xmax': lng, 'ymin': lat, 'ymax': lat},
        'operating_status': status,
        'confidence': conf,
        'brand': {'wikidata': brand[0], 'names': {'primary': brand[1]}} if brand else None,
    }

melbourne = [
    place('m1', 'Collins Test Boutique', 'fashion_boutique', ['https://collinstestboutique.com.au'], -37.8136, 144.9631, 'Melbourne', '3000'),
    place('m2', 'Fitzroy Test Label', 'designer_clothing', ['https://fitzroytestlabel.com.au'], -37.7980, 144.9780, 'Fitzroy', '3065'),
]
sydney = [
    place('s1', 'Maison Test Atelier', 'designer_clothing', ['https://www.maisontestatelier.com.au/collections?ref=map'], -33.8847, 151.2290, 'Paddington', '2021', '12 Oxford St', conf=0.95),
    place('s2', 'Harbour Test Jewellery', 'jewelry_store', ['harbourtestjewellery.com.au'], -33.8700, 151.2070, 'Sydney', '2000', '1 George St'),
    place('s3', 'Test Surf Co', 'surf_store', ['http://testsurfco.com.au'], -33.7970, 151.2870, 'Manly', '2095'),
    place('s4', 'Test Museum of Sydney', 'museum', ['https://testmuseum.org.au'], -33.8590, 151.2080, 'The Rocks', '2000'),
    place('s5', 'Insta Only Boutique', 'fashion_boutique', ['https://instagram.com/instaonlyboutique'], -33.8800, 151.2160, 'Surry Hills', '2010'),
    place('s6', 'Closed Test Boutique', 'fashion_boutique', ['https://closedtestboutique.com.au'], -33.8800, 151.2160, 'Surry Hills', '2010', status='permanently_closed'),
    place('s8', 'Corner Test Cafe', 'cafe', ['https://cornertestcafe.com.au'], -33.8800, 151.2160, 'Surry Hills', '2010'),
    place('s9', 'Kimono Test House', 'kimono_store', ['https://kimonotesthouse.com.au'], -33.8900, 151.1800, 'Newtown', '2042',
          hierarchy=['shopping', 'fashion_and_apparel_store', 'clothing_store', 'kimono_store']),
    place('s10', 'Wollongong Test Boutique', 'fashion_boutique', ['https://wollongongtestboutique.com.au'], -34.4250, 150.8930, 'Wollongong', '2500'),
    place('s11', 'Zimmermann', 'fashion_boutique', ['https://www.zimmermann.com/'], -33.8880, 151.2270, 'Paddington', '2021', brand=('Q8072431', 'Zimmermann')),
    place('s12', 'Cheap Test Mart', 'clothing_store', ['https://www.kmart.com.au/store/1'], -33.9000, 151.2000, 'Alexandria', '2015'),
    place('s13', 'Test Candle Studio', 'candle_store', ['https://testcandlestudio.com.au'], -33.8950, 151.1950, 'Redfern', '2016'),
    # Wine & spirits keeps merchants and leaves out bottle-shop chains (sector-rules.js).
    place('s14', 'Test Wine Merchants', 'liquor_store', ['https://testwinemerchants.com.au'], -33.8790, 151.2200, 'Darlinghurst', '2010'),
    place('s15', "Dan Murphy's Test", 'liquor_store', ['https://testdanmurphys.com.au'], -33.8790, 151.2200, 'Darlinghurst', '2010'),
] + [
    place(f's7-{i}', f'Test Chain Store {i}', 'clothing_store', [f'https://testchainstore.com.au/stores/{i}'], -33.80 - i / 100, 151.10, 'Ryde', '2112')
    for i in range(7)
]

def write(path, groups):
    with pq.ParquetWriter(path, schema, compression='zstd', write_statistics=True) as w:
        for rows in groups:
            w.write_table(pa.Table.from_pylist(rows, schema=schema))

write('places-0.zstd.parquet', [melbourne])
write('places-1.zstd.parquet', [melbourne, sydney])
