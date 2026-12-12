// Geocode provider interface — swappable via GEOCODE_PROVIDER env var.
// Default: Nominatim (OSM). Can be replaced with Google Places later.

export type GeocodingResult = {
  name: string;
  address: string;
  lat: number;
  lng: number;
};

export type GeocodingProvider = {
  forward(query: string): Promise<GeocodingResult[]>;
  reverse(lat: number, lng: number): Promise<GeocodingResult[]>;
};

// ── Nominatim provider ──

const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org';
const USER_AGENT = 'GreenPathEcoCommute/1.0';

let lastNominatimCall = 0;
const MIN_INTERVAL_MS = 1100;

async function throttledFetch(url: string): Promise<Response> {
  const now = Date.now();
  const wait = MIN_INTERVAL_MS - (now - lastNominatimCall);
  if (wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  lastNominatimCall = Date.now();

  return fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
  });
}

type NominatimResult = {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  name?: string;
};

function parseNominatimResults(data: NominatimResult[]): GeocodingResult[] {
  return data.map((r) => {
    const parts = r.display_name.split(',').map((p) => p.trim());
    const name = r.name || parts[0] || 'Unknown';
    const address = parts.slice(1, 3).join(', ');

    return {
      name,
      address,
      lat: parseFloat(r.lat),
      lng: parseFloat(r.lon),
    };
  });
}

const nominatimProvider: GeocodingProvider = {
  async forward(query: string): Promise<GeocodingResult[]> {
    const params = new URLSearchParams({
      q: query,
      format: 'json',
      countrycodes: 'lk',
      limit: '8',
      addressdetails: '1',
    });

    const response = await throttledFetch(`${NOMINATIM_BASE}/search?${params}`);
    if (!response.ok) return [];

    const data: NominatimResult[] = await response.json();
    return parseNominatimResults(data);
  },

  async reverse(lat: number, lng: number): Promise<GeocodingResult[]> {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lng),
      format: 'json',
      zoom: '18',
      addressdetails: '1',
    });

    const response = await throttledFetch(`${NOMINATIM_BASE}/reverse?${params}`);
    if (!response.ok) return [];

    const data = await response.json();
    if (data.error) return [];

    return parseNominatimResults([data as NominatimResult]);
  },
};

// ── Provider selection ──

export function getProvider(): GeocodingProvider {
  const providerName = process.env.GEOCODE_PROVIDER ?? 'nominatim';

  if (providerName === 'nominatim') {
    return nominatimProvider;
  }

  // Future: add 'google' case here, reading GOOGLE_PLACES_API_KEY from env.
  return nominatimProvider;
}
