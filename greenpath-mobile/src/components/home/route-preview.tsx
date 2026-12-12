// The mini route picture inside the Home trip card. The background is a
// light, stylised street grid (decoration only — Expo Go has no real map
// here), but the route line, start dot, destination pin and vehicle
// marker are the trip's REAL coordinates, projected into the box.
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Polyline, Rect, Stop } from 'react-native-svg';
import type { GeoPoint } from '../../lib/api';

type Props = {
  path: GeoPoint[]; // planned route (or [origin, destination] before the trip starts)
  vehicle?: GeoPoint | null;
  width: number;
  height: number;
};

const PAD = 26;

function project(points: GeoPoint[], width: number, height: number) {
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const midLat = (minLat + maxLat) / 2;
  const kx = Math.cos((midLat * Math.PI) / 180); // longitude degrees shrink with latitude

  const spanX = Math.max((maxLng - minLng) * kx, 1e-6);
  const spanY = Math.max(maxLat - minLat, 1e-6);
  // Same scale on both axes, so the route isn't stretched.
  const scale = Math.min((width - PAD * 2) / spanX, (height - PAD * 2) / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;

  return (p: GeoPoint) => ({
    x: offsetX + (p.lng - minLng) * kx * scale,
    y: offsetY + (maxLat - p.lat) * scale,
  });
}

export default function RoutePreview({ path, vehicle, width, height }: Props) {
  if (path.length < 2 || width <= 0) {
    return <View style={[styles.box, { width, height }]} />;
  }

  const toXY = project(vehicle ? [...path, vehicle] : path, width, height);
  const pts = path.map(toXY);
  const start = pts[0];
  const end = pts[pts.length - 1];
  const car = vehicle ? toXY(vehicle) : null;
  const polyline = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  // Decorative street grid.
  const streetsV = [0.18, 0.5, 0.78].map((f) => f * width);
  const streetsH = [0.22, 0.55, 0.85].map((f) => f * height);

  return (
    <View style={[styles.box, { width, height }]}>
      <Svg width={width} height={height}>
        <Defs>
          <LinearGradient id="route" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="#0B5C4F" />
            <Stop offset="1" stopColor="#7ED321" />
          </LinearGradient>
        </Defs>

        <Rect x={0} y={0} width={width} height={height} fill="#EAF3EF" />
        <Rect x={width * 0.04} y={height * 0.6} width={width * 0.25} height={height * 0.28} rx={10} fill="#D6EBC8" />
        <Rect x={width * 0.8} y={0} width={width * 0.2} height={height * 0.18} fill="#D7E7EC" />
        {streetsV.map((x) => (
          <Rect key={`v${x}`} x={x - 4} y={0} width={8} height={height} fill="#FFFFFF" opacity={0.9} />
        ))}
        {streetsH.map((y) => (
          <Rect key={`h${y}`} x={0} y={y - 4} width={width} height={8} fill="#FFFFFF" opacity={0.9} />
        ))}
        <Path d={`M ${width * 0.55} 0 L ${width} ${height * 0.95}`} stroke="#FFFFFF" strokeWidth={8} opacity={0.9} />

        {/* Route: soft halo + gradient line */}
        <Polyline points={polyline} fill="none" stroke="#B8E986" strokeOpacity={0.45} strokeWidth={16} strokeLinejoin="round" strokeLinecap="round" />
        <Polyline points={polyline} fill="none" stroke="url(#route)" strokeWidth={7} strokeLinejoin="round" strokeLinecap="round" />

        {/* Start */}
        <Circle cx={start.x} cy={start.y} r={9} fill="#FFFFFF" stroke="#0B5C4F" strokeWidth={4} />

        {/* Destination pin */}
        <G x={end.x} y={end.y - 22}>
          <Path d="M0,22 C-3,15 -11,10 -11,0 A11,11 0 1,1 11,0 C11,10 3,15 0,22 Z" fill="#0B5C4F" />
          <Circle cx={0} cy={0} r={4.5} fill="#8CF000" />
        </G>

        {/* Live vehicle */}
        {car ? (
          <G x={car.x} y={car.y}>
            <Circle r={22} fill="#B8E986" opacity={0.45} />
            <Circle r={14} fill="#0B5C4F" stroke="#FFFFFF" strokeWidth={2} />
            <Path d="M0,-7 L5.5,6 L0,3 L-5.5,6 Z" fill="#8CF000" />
          </G>
        ) : null}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 18, overflow: 'hidden', backgroundColor: '#EAF3EF' },
});
