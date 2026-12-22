#!/usr/bin/env node
/**
 * 1-discover-outlets.mjs
 * Discovers La Pino'z Pizza outlets across India via Google Places API (New),
 * searching "La Pino'z Pizza" and "La Pinoz" across major Indian cities, towns,
 * and states. Deduplicates on place_id, drops permanently closed outlets, and
 * records whether the listing name or address explicitly states ownership
 * (company-owned vs franchise).
 *
 * Usage:
 *   node --env-file=.env scripts/1-discover-outlets.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'data', 'raw');
fs.mkdirSync(RAW_DIR, { recursive: true });

const GOOGLE_KEY = (process.env.GOOGLE_PLACES_API_KEY || '').trim();
if (!GOOGLE_KEY) {
  console.error('Missing GOOGLE_PLACES_API_KEY in .env');
  process.exit(1);
}

// Comprehensive list of Indian metros, Tier-1/2/3 cities, suburbs, and states
// with extra density in Gujarat, Punjab/Chandigarh Tricity (HQ Zirakpur), Haryana, Delhi NCR, UP, Maharashtra, Rajasthan.
const LOCATIONS = [
  // Chandigarh Tricity & Punjab (HQ Zirakpur)
  'Zirakpur', 'Chandigarh', 'Mohali', 'Panchkula', 'Kharar', 'Derabassi', 'Baddi', 'Pinjore',
  'Ludhiana', 'Amritsar', 'Jalandhar', 'Patiala', 'Bathinda', 'Hoshiarpur', 'Pathankot',
  'Moga', 'Khanna', 'Phagwara', 'Batala', 'Barnala', 'Sangrur', 'Firozpur', 'Abohar',
  'Muktsar', 'Gurdaspur', 'Kapurthala', 'Rupnagar', 'Rajpura', 'Nabha', 'Mandi Gobindgarh',
  'Jagraon', 'Kotkapura', 'Faridkot', 'Malerkotla', 'Nawanshahr', 'Tarn Taran', 'Mansa Punjab',
  // Gujarat (huge La Pino'z footprint)
  'Ahmedabad', 'SG Highway Ahmedabad', 'Satellite Ahmedabad', 'Bopal Ahmedabad', 'Chandkheda Ahmedabad', 'Nikol Ahmedabad', 'Maninagar Ahmedabad', 'Navrangpura Ahmedabad', 'Gota Ahmedabad', 'Prahlad Nagar Ahmedabad',
  'Surat', 'Vesu Surat', 'Adajan Surat', 'Katargam Surat', 'Varachha Surat', 'Piplod Surat',
  'Vadodara', 'Alkapuri Vadodara', 'Waghodia Vadodara', 'Gotri Vadodara',
  'Rajkot', 'Gandhinagar', 'Bhavnagar', 'Jamnagar', 'Junagadh', 'Anand', 'Nadiad',
  'Navsari', 'Vapi', 'Valsad', 'Bharuch', 'Ankleshwar', 'Mehsana', 'Morbi', 'Gandhidham',
  'Bhuj', 'Palanpur', 'Himmatnagar', 'Porbandar', 'Amreli', 'Veraval', 'Patan Gujarat',
  'Godhra', 'Dahod', 'Surendranagar', 'Bardoli', 'Kalol', 'Sanand', 'Deesa', 'Botad',
  'Jetpur', 'Gondal', 'Kadi Gujarat', 'Visnagar', 'Modasa', 'Vyara', 'Silvassa', 'Daman',
  // Delhi NCR
  'New Delhi', 'South Delhi', 'North Delhi', 'West Delhi', 'East Delhi', 'Central Delhi',
  'Dwarka Delhi', 'Rohini Delhi', 'Janakpuri Delhi', 'Pitampura Delhi', 'Lajpat Nagar Delhi',
  'Saket Delhi', 'Vasant Kunj Delhi', 'Mayur Vihar Delhi', 'Shahdara Delhi', 'Uttam Nagar Delhi',
  'Gurugram', 'Sohna Road Gurugram', 'DLF Gurugram', 'New Gurgaon',
  'Noida', 'Greater Noida', 'Noida Extension', 'Ghaziabad', 'Indirapuram Ghaziabad', 'Faridabad',
  // Haryana
  'Ambala', 'Kurukshetra', 'Karnal', 'Panipat', 'Sonipat', 'Rohtak', 'Hisar', 'Sirsa',
  'Yamunanagar', 'Bahadurgarh', 'Rewari', 'Bhiwani', 'Jind', 'Kaithal', 'Palwal', 'Fatehabad', 'Narnaul', 'Hansi',
  // Uttar Pradesh
  'Lucknow', 'Gomti Nagar Lucknow', 'Kanpur', 'Agra', 'Varanasi', 'Prayagraj', 'Meerut',
  'Bareilly', 'Aligarh', 'Moradabad', 'Gorakhpur', 'Jhansi', 'Mathura', 'Vrindavan',
  'Saharanpur', 'Muzaffarnagar', 'Firozabad', 'Ayodhya', 'Faizabad', 'Shahjahanpur',
  'Rampur', 'Hapur', 'Bulandshahr', 'Etawah', 'Mirzapur', 'Sitapur', 'Unnao', 'Raebareli',
  'Sultanpur', 'Azamgarh', 'Basti', 'Gonda', 'Bahraich', 'Lakhimpur Kheri', 'Bijnor', 'Amroha',
  // Rajasthan
  'Jaipur', 'Malviya Nagar Jaipur', 'Vaishali Nagar Jaipur', 'Mansarovar Jaipur',
  'Jodhpur', 'Udaipur', 'Kota', 'Ajmer', 'Bikaner', 'Alwar', 'Bhilwara', 'Sikar',
  'Sri Ganganagar', 'Pali Rajasthan', 'Bharatpur', 'Chittorgarh', 'Kishangarh', 'Beawar',
  'Hanumangarh', 'Jhunjhunu', 'Abu Road', 'Mount Abu', 'Neemrana', 'Bhiwadi', 'Tonk', 'Nagaur',
  // Maharashtra & Goa
  'Mumbai', 'Andheri Mumbai', 'Bandra Mumbai', 'Borivali Mumbai', 'Malad Mumbai', 'Powai Mumbai', 'Chembur Mumbai', 'Dadar Mumbai', 'Lower Parel Mumbai',
  'Thane', 'Navi Mumbai', 'Vashi Navi Mumbai', 'Kharghar Navi Mumbai', 'Panvel', 'Kalyan', 'Dombivli', 'Vasai Virar', 'Mira Bhayandar',
  'Pune', 'Hinjewadi Pune', 'Kothrud Pune', 'Baner Pune', 'Viman Nagar Pune', 'Wakad Pune', 'Hadapsar Pune', 'Pimpri Chinchwad',
  'Nagpur', 'Nashik', 'Aurangabad', 'Chhatrapati Sambhajinagar', 'Kolhapur', 'Solapur',
  'Amravati', 'Sangli', 'Jalgaon', 'Akola', 'Latur', 'Ahmednagar', 'Dhule', 'Chandrapur', 'Satara', 'Nanded',
  'Goa', 'Panaji', 'Margao', 'Mapusa', 'Vasco da Gama',
  // Karnataka
  'Bengaluru', 'Whitefield Bengaluru', 'Indiranagar Bengaluru', 'Koramangala Bengaluru', 'HSR Layout Bengaluru', 'Jayanagar Bengaluru', 'Electronic City Bengaluru', 'Marathahalli Bengaluru', 'Yelahanka Bengaluru', 'JP Nagar Bengaluru',
  'Mysuru', 'Mangaluru', 'Hubballi', 'Dharwad', 'Belagavi', 'Kalaburagi', 'Davanagere', 'Ballari', 'Shivamogga', 'Tumakuru', 'Udupi', 'Manipal',
  // Telangana & Andhra Pradesh
  'Hyderabad', 'Gachibowli Hyderabad', 'Madhapur Hyderabad', 'Banjara Hills Hyderabad', 'Kukatpally Hyderabad', 'Secunderabad', 'LB Nagar Hyderabad', 'Kondapur Hyderabad',
  'Warangal', 'Nizamabad', 'Karimnagar', 'Khammam',
  'Visakhapatnam', 'Vijayawada', 'Tirupati', 'Guntur', 'Nellore', 'Kakinada', 'Rajahmundry', 'Kurnool', 'Anantapur', 'Kadapa', 'Adoni', 'Eluru', 'Ongole',
  // Tamil Nadu & Puducherry
  'Chennai', 'Anna Nagar Chennai', 'Velachery Chennai', 'OMR Chennai', 'Adyar Chennai',
  'Coimbatore', 'Madurai', 'Tiruchirappalli', 'Salem', 'Erode', 'Tiruppur', 'Vellore', 'Hosur', 'Thanjavur', 'Nagercoil', 'Puducherry',
  // Kerala
  'Kochi', 'Ernakulam', 'Thiruvananthapuram', 'Kozhikode', 'Thrissur', 'Kottayam', 'Kollam', 'Kannur', 'Alappuzha', 'Palakkad', 'Malappuram',
  // Madhya Pradesh & Chhattisgarh
  'Indore', 'Bhopal', 'Gwalior', 'Jabalpur', 'Ujjain', 'Sagar', 'Dewas', 'Satna', 'Ratlam', 'Rewa', 'Katni', 'Singrauli', 'Chhindwara', 'Neemuch',
  'Raipur', 'Bilaspur Chhattisgarh', 'Bhilai', 'Durg', 'Korba', 'Jagdalpur',
  // West Bengal, Odisha, Bihar, Jharkhand
  'Kolkata', 'Salt Lake Kolkata', 'New Town Kolkata', 'South Kolkata', 'Howrah',
  'Siliguri', 'Durgapur', 'Asansol', 'Kharagpur', 'Bardhaman', 'Malda', 'Haldia',
  'Bhubaneswar', 'Cuttack', 'Rourkela', 'Puri', 'Sambalpur', 'Berhampur',
  'Patna', 'Gaya', 'Muzaffarpur', 'Bhagalpur', 'Darbhanga', 'Purnia', 'Begusarai', 'Arrah',
  'Ranchi', 'Jamshedpur', 'Dhanbad', 'Bokaro', 'Hazaribagh', 'Deoghar',
  // Uttarakhand, Himachal Pradesh, J&K
  'Dehradun', 'Haridwar', 'Rishikesh', 'Haldwani', 'Roorkee', 'Rudrapur', 'Kashipur', 'Nainital', 'Mussoorie',
  'Shimla', 'Solan', 'Mandi Himachal', 'Dharamshala', 'Kangra', 'Kullu', 'Manali', 'Una Himachal', 'Hamirpur Himachal', 'Paonta Sahib',
  'Jammu', 'Srinagar', 'Udhampur', 'Katra', 'Pathankot',
  // Northeast
  'Guwahati', 'Shillong', 'Agartala', 'Imphal', 'Dibrugarh', 'Silchar', 'Jorhat', 'Tezpur', 'Dimapur', 'Aizawl', 'Gangtok', 'Itanagar',
];

const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.addressComponents',
  'places.location',
  'places.rating',
  'places.userRatingCount',
  'places.businessStatus',
  'places.googleMapsUri',
  'places.types',
  'places.primaryType',
  'nextPageToken',
].join(',');

async function fetchWithRetry(url, opts, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(20000) });
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 800 * (i + 1)));
        continue;
      }
      return res;
    } catch (e) {
      if (i === retries - 1) throw e;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
}

async function searchAllPages(textQuery) {
  const all = [];
  let pageToken = null;
  for (let page = 0; page < 3; page++) {
    const body = {
      textQuery,
      maxResultCount: 20,
      languageCode: 'en',
      regionCode: 'IN',
    };
    if (pageToken) body.pageToken = pageToken;
    const res = await fetchWithRetry('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': GOOGLE_KEY,
        'X-Goog-FieldMask': FIELD_MASK,
      },
      body: JSON.stringify(body),
    });
    if (!res || !res.ok) break;
    const json = await res.json();
    if (Array.isArray(json.places)) all.push(...json.places);
    if (!json.nextPageToken) break;
    pageToken = json.nextPageToken;
    await new Promise((r) => setTimeout(r, 350));
  }
  return all;
}

function isLaPinozBrand(name) {
  if (!name) return false;
  const n = name.toLowerCase();
  return /la\s*pino['’`]?z|lapino['’`]?z|la\s*pinos|lapinos/.test(n);
}

function isNonOutletListing(name, types = []) {
  const n = (name || '').toLowerCase();
  if (/\b(head\s*office|corporate\s*office|regional\s*office|headquarters|hq|warehouse|commissary|central\s*kitchen|franchise\s*office|franchise\s*enquiry|training\s*center)\b/.test(n)) {
    return true;
  }
  return false;
}

function detectOwnershipLabel(name, address) {
  const text = `${name || ''} ${address || ''}`;
  if (/\b(company[\s-]*owned|company[\s-]*operated|coco\b|co-co\b|corporate\s*outlet|direct\s*outlet)\b/i.test(text)) {
    return 'company';
  }
  if (/\b(franchise|franchisee|fofo\b|fo-fo\b|foco\b|fo-co\b)\b/i.test(text)) {
    return 'franchise';
  }
  return 'unlabelled';
}

function extractCityState(addressComponents = [], formattedAddress = '') {
  let city = '';
  let state = '';
  let country = '';
  for (const c of addressComponents) {
    const types = c.types || [];
    if (types.includes('locality')) city = c.longText || c.shortText || city;
    if (!city && types.includes('administrative_area_level_2')) city = c.longText || c.shortText || city;
    if (!city && types.includes('administrative_area_level_3')) city = c.longText || c.shortText || city;
    if (types.includes('administrative_area_level_1')) state = c.longText || c.shortText || state;
    if (types.includes('country')) country = c.shortText || c.longText || country;
  }

  // Normalize common city aliases
  const normCity = (c) => {
    if (!c) return '';
    const s = c.trim();
    const map = {
      'Bangalore': 'Bengaluru',
      'Gurgaon': 'Gurugram',
      'New Delhi': 'Delhi',
      'Delhi': 'Delhi',
      'South Delhi': 'Delhi',
      'North Delhi': 'Delhi',
      'West Delhi': 'Delhi',
      'East Delhi': 'Delhi',
      'Central Delhi': 'Delhi',
      'Pimpri-Chinchwad': 'Pune',
      'Secunderabad': 'Hyderabad',
      'Sahibzada Ajit Singh Nagar': 'Mohali',
      'S.A.S. Nagar': 'Mohali',
      'SAS Nagar': 'Mohali',
      'Mysore': 'Mysuru',
      'Mangalore': 'Mangaluru',
      'Belgaum': 'Belagavi',
      'Hubli': 'Hubballi',
      'Trivandrum': 'Thiruvananthapuram',
      'Calicut': 'Kozhikode',
      'Cochin': 'Kochi',
      'Ernakulam': 'Kochi',
      'Baroda': 'Vadodara',
      'Bombay': 'Mumbai',
      'Calcutta': 'Kolkata',
      'Madras': 'Chennai',
      'Allahabad': 'Prayagraj',
      'Aurangabad': 'Chhatrapati Sambhajinagar',
      'Pondicherry': 'Puducherry',
      'Bhubaneshwar': 'Bhubaneswar',
    };
    return map[s] || s;
  };

  // Fix Zirakpur if Google puts it under SAS Nagar / Mohali or Dera Bassi
  if (/\bZirakpur\b/i.test(formattedAddress)) {
    city = 'Zirakpur';
  }

  // Normalize state names
  const normState = (st) => {
    if (!st) return '';
    const map = {
      'Orissa': 'Odisha',
      'Pondicherry': 'Puducherry',
      'Jammu & Kashmir': 'Jammu and Kashmir',
      'National Capital Territory of Delhi': 'Delhi',
      'NCT of Delhi': 'Delhi',
      'Dadra and Nagar Haveli and Daman and Diu': 'Dadra & Nagar Haveli and Daman & Diu',
    };
    return map[st.trim()] || st.trim();
  };

  return {
    city: normCity(city),
    state: normState(state),
    country,
  };
}

async function main() {
  const uniqueLocations = [...new Set(LOCATIONS)];
  console.log(`Searching La Pino'z Pizza across ${uniqueLocations.length} Indian locations (2 queries on top hubs + 1 query everywhere)...`);

  // Build query list: "La Pino'z Pizza <loc>" for all locations, plus "La Pinoz <loc>" for major metros/states
  const queries = [];
  for (const loc of uniqueLocations) {
    queries.push(`La Pino'z Pizza ${loc}`);
  }
  const extraBroadQueries = [
    'La Pinoz Ahmedabad', 'La Pinoz Surat', 'La Pinoz Vadodara', 'La Pinoz Rajkot',
    'La Pinoz Chandigarh', 'La Pinoz Zirakpur', 'La Pinoz Mohali', 'La Pinoz Ludhiana', 'La Pinoz Amritsar',
    'La Pinoz Delhi', 'La Pinoz Gurugram', 'La Pinoz Noida', 'La Pinoz Ghaziabad', 'La Pinoz Faridabad',
    'La Pinoz Mumbai', 'La Pinoz Pune', 'La Pinoz Thane', 'La Pinoz Navi Mumbai',
    'La Pinoz Bengaluru', 'La Pinoz Hyderabad', 'La Pinoz Chennai', 'La Pinoz Kolkata',
    'La Pinoz Jaipur', 'La Pinoz Lucknow', 'La Pinoz Indore', 'La Pinoz Bhopal',
    'La Pinoz Gujarat', 'La Pinoz Punjab', 'La Pinoz Haryana', 'La Pinoz Rajasthan',
    'La Pinoz Uttar Pradesh', 'La Pinoz Maharashtra', 'La Pinoz Karnataka', 'La Pinoz Kerala',
    'La Pinoz Tamil Nadu', 'La Pinoz Telangana', 'La Pinoz Andhra Pradesh', 'La Pinoz Bihar',
    'La Pinoz West Bengal', 'La Pinoz Odisha', 'La Pinoz Madhya Pradesh', 'La Pinoz Uttarakhand',
    'La Pinoz Himachal Pradesh', 'La Pinoz Assam', 'La Pinoz Jharkhand', 'La Pinoz Chhattisgarh',
  ];
  queries.push(...extraBroadQueries);

  const byPlaceId = new Map();
  let droppedClosed = 0;
  let droppedNonBrand = 0;
  let droppedNonIndia = 0;
  let droppedNonOutlet = 0;

  const CONCURRENCY = 8;
  let idx = 0;

  async function worker() {
    while (idx < queries.length) {
      const qIdx = idx++;
      const q = queries[qIdx];
      try {
        const places = await searchAllPages(q);
        for (const p of places) {
          if (!p.id) continue;
          const name = p.displayName?.text || '';
          const address = p.formattedAddress || '';
          if (!isLaPinozBrand(name)) {
            droppedNonBrand++;
            continue;
          }
          if (isNonOutletListing(name, p.types)) {
            droppedNonOutlet++;
            continue;
          }
          if (p.businessStatus === 'CLOSED_PERMANENTLY') {
            droppedClosed++;
            continue;
          }
          const { city, state, country } = extractCityState(p.addressComponents, address);
          if (country && country !== 'IN' && country !== 'India') {
            droppedNonIndia++;
            continue;
          }
          if (!byPlaceId.has(p.id)) {
            byPlaceId.set(p.id, {
              place_id: p.id,
              name,
              address,
              city: city || 'Unknown',
              state: state || 'Unknown',
              lat: p.location?.latitude ?? null,
              lng: p.location?.longitude ?? null,
              rating: p.rating ?? null,
              total_review_count: p.userRatingCount ?? 0,
              business_status: p.businessStatus || 'OPERATIONAL',
              google_maps_url: p.googleMapsUri || `https://www.google.com/maps/place/?q=place_id:${p.id}`,
              ownership_label: detectOwnershipLabel(name, address),
            });
          }
        }
      } catch (err) {
        console.error(`Query failed [${q}]: ${err.message}`);
      }
      if ((qIdx + 1) % 40 === 0 || qIdx === queries.length - 1) {
        console.log(`  Progress: ${qIdx + 1}/${queries.length} queries | unique active outlets: ${byPlaceId.size}`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  const outlets = [...byPlaceId.values()].sort((a, b) => (b.total_review_count || 0) - (a.total_review_count || 0));

  const outPath = path.join(RAW_DIR, 'discovered-outlets.json');
  const meta = {
    discovered_at: new Date().toISOString(),
    queries_run: queries.length,
    total_active_outlets: outlets.length,
    dropped_permanently_closed_hits: droppedClosed,
    dropped_non_outlet_hits: droppedNonOutlet,
    ownership_labelled_counts: {
      company: outlets.filter((o) => o.ownership_label === 'company').length,
      franchise: outlets.filter((o) => o.ownership_label === 'franchise').length,
      unlabelled: outlets.filter((o) => o.ownership_label === 'unlabelled').length,
    },
    outlets_with_30plus_total_reviews: outlets.filter((o) => (o.total_review_count || 0) >= 30).length,
    outlets_under_30_total_reviews: outlets.filter((o) => (o.total_review_count || 0) < 30).length,
    outlets,
  };

  fs.writeFileSync(outPath, JSON.stringify(meta, null, 2));
  console.log('\nDiscovery complete:');
  console.log(`  Active unique La Pino'z outlets in India: ${outlets.length}`);
  console.log(`  With >=30 total Google ratings: ${meta.outlets_with_30plus_total_reviews}`);
  console.log(`  With <30 total Google ratings: ${meta.outlets_under_30_total_reviews}`);
  console.log(`  Ownership labels:`, meta.ownership_labelled_counts);
  console.log(`  Saved to: ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
