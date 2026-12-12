// Module 4: live trip map. The proposal names MapLibre, which needs a
// native build; this app runs in plain Expo Go, so the map is Leaflet
// (the same library as the admin dashboard) inside react-native-webview,
// which Expo Go already includes. Shows the planned route, the stops, the
// vehicle (coloured by safety stage), and the path driven since you
// opened the screen. Needs internet for the map tiles; the route strip
// below it still works without.
import { ComponentType, Ref, useEffect, useMemo, useRef, useState } from 'react';
import { StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';
import { WebView as RNWebView } from 'react-native-webview';
import type { GeoPoint } from '../../lib/api';
import { colors, radii } from '../../lib/theme';

// react-native-webview 14's published types collapse to `never` against
// React Native 0.88's types (a typings mismatch only; the component works).
// Describe just the props this file uses.
type WebViewHandle = { injectJavaScript: (script: string) => void };
type WebViewProps = {
  ref?: Ref<WebViewHandle>;
  source: { html: string };
  originWhitelist?: string[];
  style?: StyleProp<ViewStyle>;
  scrollEnabled?: boolean;
  javaScriptEnabled?: boolean;
  onMessage?: (event: { nativeEvent: { data: string } }) => void;
  onError?: () => void;
};
const WebView = RNWebView as unknown as ComponentType<WebViewProps>;

type Props = {
  route: GeoPoint[];
  origin: GeoPoint;
  destination: GeoPoint;
  vehicle: GeoPoint | null;
  trail: GeoPoint[];
  stageColor: string;
  height?: number;
};

// Built once; data arrives through window.update(...).
const HTML = `<!DOCTYPE html>
<html><head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>
  html, body, #map { margin: 0; height: 100%; background: #e8efec; }
  .leaflet-control-attribution { font-size: 9px; }
  .car { width: 18px; height: 18px; border-radius: 9px; border: 3px solid #fff; box-shadow: 0 1px 4px rgba(0,0,0,.4); }
</style>
</head><body><div id="map"></div>
<script>
  var map = L.map('map', { zoomControl: false, attributionControl: true }).setView([6.92, 79.87], 13);
  L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
    maxZoom: 19, subdomains: 'abcd',
    attribution: '&copy; OpenStreetMap &copy; CARTO'
  }).addTo(map);
  var routeLine = null, trailLine = null, car = null, ends = [], lastRouteKey = '', followed = false;
  window.update = function (d) {
    var key = d.route.length + ':' + (d.route[0] ? d.route[0].lat : '');
    if (key !== lastRouteKey) {
      lastRouteKey = key;
      if (routeLine) map.removeLayer(routeLine);
      ends.forEach(function (m) { map.removeLayer(m); });
      var pts = (d.route.length >= 2 ? d.route : [d.origin, d.destination]).map(function (p) { return [p.lat, p.lng]; });
      routeLine = L.polyline(pts, { color: '#0B3D2E', weight: 5, opacity: d.route.length >= 2 ? 0.85 : 0.35, dashArray: d.route.length >= 2 ? null : '6 8' }).addTo(map);
      ends = [
        L.circleMarker([d.origin.lat, d.origin.lng], { radius: 7, color: '#fff', weight: 3, fillColor: '#0B3D2E', fillOpacity: 1 }).addTo(map),
        L.circleMarker([d.destination.lat, d.destination.lng], { radius: 7, color: '#0B3D2E', weight: 3, fillColor: '#B6F24A', fillOpacity: 1 }).addTo(map)
      ];
      map.fitBounds(routeLine.getBounds(), { padding: [28, 28] });
    }
    if (trailLine) map.removeLayer(trailLine);
    if (d.trail.length >= 2) {
      trailLine = L.polyline(d.trail.map(function (p) { return [p.lat, p.lng]; }), { color: d.color, weight: 4, dashArray: '4 6' }).addTo(map);
    }
    if (d.vehicle) {
      var icon = L.divIcon({ className: '', html: '<div class="car" style="background:' + d.color + '"></div>', iconSize: [24, 24], iconAnchor: [12, 12] });
      if (!car) car = L.marker([d.vehicle.lat, d.vehicle.lng], { icon: icon }).addTo(map);
      else { car.setLatLng([d.vehicle.lat, d.vehicle.lng]); car.setIcon(icon); }
      if (!followed) { map.setView([d.vehicle.lat, d.vehicle.lng], Math.max(map.getZoom(), 14)); followed = true; }
      else if (!map.getBounds().pad(-0.15).contains([d.vehicle.lat, d.vehicle.lng])) map.panTo([d.vehicle.lat, d.vehicle.lng]);
    }
  };
  window.ReactNativeWebView && window.ReactNativeWebView.postMessage('ready');
</script></body></html>`;

export default function LiveMap({ route, origin, destination, vehicle, trail, stageColor, height = 240 }: Props) {
  const ref = useRef<WebViewHandle>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  const payload = useMemo(
    () => JSON.stringify({ route, origin, destination, vehicle, trail, color: stageColor }),
    [route, origin, destination, vehicle, trail, stageColor],
  );

  useEffect(() => {
    if (ready) ref.current?.injectJavaScript(`window.update && window.update(${payload}); true;`);
  }, [ready, payload]);

  return (
    <View style={[styles.wrap, { height }]}>
      <WebView
        ref={ref}
        source={{ html: HTML }}
        originWhitelist={['*']}
        style={styles.web}
        scrollEnabled={false}
        javaScriptEnabled
        onMessage={(event) => {
          if (event.nativeEvent.data === 'ready') setReady(true);
        }}
        onError={() => setFailed(true)}
      />
      {failed ? (
        <View style={styles.overlay}>
          <Text style={styles.overlayText}>Map unavailable offline. The route progress below still updates live.</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: radii.md, overflow: 'hidden', backgroundColor: colors.lightGreen },
  web: { flex: 1, backgroundColor: 'transparent' },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  overlayText: { color: colors.subtitle, fontSize: 13, textAlign: 'center' },
});
