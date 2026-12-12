import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// Unit tests for geocode cache key logic and provider interface.
// These don't hit Nominatim or the database — they test the pure functions.

describe('geocode cache keys', () => {
  function forwardCacheKey(query: string): string {
    return query.trim().toLowerCase();
  }

  function reverseCacheKey(lat: number, lng: number): string {
    return `${lat.toFixed(5)},${lng.toFixed(5)}`;
  }

  it('forward key normalises whitespace and case', () => {
    assert.equal(forwardCacheKey('  Colombo Fort  '), 'colombo fort');
    assert.equal(forwardCacheKey('MARADANA'), 'maradana');
  });

  it('forward key with identical input produces identical output', () => {
    assert.equal(forwardCacheKey('town hall'), forwardCacheKey('Town Hall'));
  });

  it('reverse key rounds to 5 decimal places', () => {
    assert.equal(reverseCacheKey(6.927100001, 79.861200002), '6.92710,79.86120');
  });

  it('nearby points with same 5-decimal rounding share a cache key', () => {
    const a = reverseCacheKey(6.927101, 79.861202);
    const b = reverseCacheKey(6.927104, 79.861204);
    assert.equal(a, b);
  });

  it('points more than ~1m apart get different cache keys', () => {
    const a = reverseCacheKey(6.92710, 79.86120);
    const b = reverseCacheKey(6.92720, 79.86130);
    assert.notEqual(a, b);
  });
});

describe('provider result parsing', () => {
  function parseNominatimResults(data: Array<{
    display_name: string;
    lat: string;
    lon: string;
    name?: string;
  }>): Array<{ name: string; address: string; lat: number; lng: number }> {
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

  it('extracts name from the name field when present', () => {
    const results = parseNominatimResults([{
      display_name: 'Colombo Fort, Colombo, Western Province, Sri Lanka',
      lat: '6.9271',
      lon: '79.8612',
      name: 'Colombo Fort',
    }]);

    assert.equal(results.length, 1);
    assert.equal(results[0].name, 'Colombo Fort');
    assert.equal(results[0].address, 'Colombo, Western Province');
  });

  it('falls back to first display_name segment when name is missing', () => {
    const results = parseNominatimResults([{
      display_name: 'Borella, Colombo, Sri Lanka',
      lat: '6.9061',
      lon: '79.8737',
    }]);

    assert.equal(results[0].name, 'Borella');
  });

  it('parses coordinates as numbers', () => {
    const results = parseNominatimResults([{
      display_name: 'Test',
      lat: '7.123456',
      lon: '80.654321',
    }]);

    assert.equal(typeof results[0].lat, 'number');
    assert.equal(typeof results[0].lng, 'number');
    assert.ok(Math.abs(results[0].lat - 7.123456) < 0.000001);
    assert.ok(Math.abs(results[0].lng - 80.654321) < 0.000001);
  });

  it('handles empty display_name gracefully', () => {
    const results = parseNominatimResults([{
      display_name: '',
      lat: '0',
      lon: '0',
    }]);

    assert.equal(results[0].name, 'Unknown');
    assert.equal(results[0].address, '');
  });
});
