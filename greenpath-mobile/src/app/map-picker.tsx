import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import MapView, { Region } from 'react-native-maps';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeInUp } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { apiRequest } from '../lib/api';
import { colors, radii } from '../lib/theme';
import { setLocationResult } from '../lib/location-store';

type ReverseResult = {
  name: string;
  address: string;
  lat: number;
  lng: number;
};

const SRI_LANKA_CENTER = { lat: 7.8731, lng: 80.7718 };
const COLOMBO_CENTER = { lat: 6.9271, lng: 79.8612 };

export default function MapPickerScreen() {
  const params = useLocalSearchParams<{
    mode?: string;
    lat?: string;
    lng?: string;
  }>();

  const mode = (params.mode as 'pickup' | 'destination') || 'pickup';
  const initialLat = params.lat ? parseFloat(params.lat) : COLOMBO_CENTER.lat;
  const initialLng = params.lng ? parseFloat(params.lng) : COLOMBO_CENTER.lng;

  const [region, setRegion] = useState<Region>({
    latitude: initialLat,
    longitude: initialLng,
    latitudeDelta: 0.008,
    longitudeDelta: 0.008,
  });

  const [address, setAddress] = useState('');
  const [placeName, setPlaceName] = useState('');
  const [loading, setLoading] = useState(false);
  const [dragging, setDragging] = useState(false);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mapRef = useRef<MapView>(null);

  const reverseGeocode = useCallback(async (lat: number, lng: number) => {
    setLoading(true);

    const result = await apiRequest<{ results: ReverseResult[] }>(
      `/api/reverse-geocode?lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}`
    );

    setLoading(false);

    if (result.ok && result.data.results.length > 0) {
      const r = result.data.results[0];
      setPlaceName(r.name);
      setAddress(r.address || '');
    } else {
      setPlaceName(`${lat.toFixed(5)}, ${lng.toFixed(5)}`);
      setAddress('');
    }
  }, []);

  useEffect(() => {
    reverseGeocode(initialLat, initialLng);
  }, [initialLat, initialLng, reverseGeocode]);

  function handleRegionChange(newRegion: Region) {
    setRegion(newRegion);
    setDragging(true);
  }

  function handleRegionChangeComplete(newRegion: Region) {
    setRegion(newRegion);
    setDragging(false);

    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      reverseGeocode(newRegion.latitude, newRegion.longitude);
    }, 300);
  }

  function handleConfirm() {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setLocationResult({
      name: placeName || `${region.latitude.toFixed(5)}, ${region.longitude.toFixed(5)}`,
      address: address || undefined,
      point: { lat: region.latitude, lng: region.longitude },
    });
    router.back();
  }

  const confirmLabel = mode === 'pickup' ? 'Confirm pickup' : 'Confirm destination';

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />

      {/* Map */}
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={region}
        onRegionChange={handleRegionChange}
        onRegionChangeComplete={handleRegionChangeComplete}
        showsUserLocation
        showsMyLocationButton={false}
        mapType="standard"
      />

      {/* Fixed centre pin */}
      <View style={styles.pinContainer} pointerEvents="none">
        <View style={styles.pinShadow} />
        <Ionicons
          name="location"
          size={44}
          color={mode === 'pickup' ? colors.primaryMid : '#E8553A'}
          style={styles.pinIcon}
        />
      </View>

      {/* Back button */}
      <SafeAreaView style={styles.topBar} edges={['top']} pointerEvents="box-none">
        <Pressable onPress={() => router.back()} style={styles.backBtn} hitSlop={12}>
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </Pressable>
        <Text style={styles.topTitle}>
          {mode === 'pickup' ? 'Set pickup' : 'Set destination'}
        </Text>
        <View style={{ width: 40 }} />
      </SafeAreaView>

      {/* My location button */}
      <Pressable
        style={styles.myLocationBtn}
        onPress={async () => {
          try {
            const Location = await import('expo-location');
            const { status } = await Location.requestForegroundPermissionsAsync();
            if (status !== 'granted') return;
            const loc = await Location.getCurrentPositionAsync({
              accuracy: Location.Accuracy.Balanced,
            });
            const newRegion: Region = {
              latitude: loc.coords.latitude,
              longitude: loc.coords.longitude,
              latitudeDelta: 0.008,
              longitudeDelta: 0.008,
            };
            mapRef.current?.animateToRegion(newRegion, 500);
          } catch {}
        }}
        hitSlop={8}
      >
        <Ionicons name="locate" size={22} color={colors.primaryMid} />
      </Pressable>

      {/* Bottom card */}
      <Animated.View entering={FadeInUp.duration(350)} style={styles.bottomCard}>
        <SafeAreaView edges={['bottom']}>
          {/* Address display */}
          <View style={styles.addressRow}>
            <View style={[styles.addressDot, mode === 'destination' && styles.addressDotRed]} />
            <View style={styles.addressText}>
              {loading ? (
                <ActivityIndicator size="small" color={colors.primaryMid} />
              ) : (
                <>
                  <Text style={styles.addressName} numberOfLines={1}>
                    {placeName || 'Move the map'}
                  </Text>
                  {address ? (
                    <Text style={styles.addressSub} numberOfLines={1}>
                      {address}
                    </Text>
                  ) : null}
                </>
              )}
            </View>
          </View>

          {/* Confirm button */}
          <Pressable
            onPress={handleConfirm}
            disabled={loading || dragging}
            style={({ pressed }) => [pressed && { opacity: 0.9 }]}
          >
            <LinearGradient
              colors={['#00443E', '#006052', '#8CF000']}
              locations={[0, 0.65, 1]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={[styles.confirmBtn, (loading || dragging) && styles.confirmBtnDisabled]}
            >
              <Text style={styles.confirmBtnText}>{confirmLabel}</Text>
            </LinearGradient>
          </Pressable>
        </SafeAreaView>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },

  /* Centre pin */
  pinContainer: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    marginLeft: -22,
    marginTop: -44,
    alignItems: 'center',
  },
  pinIcon: {
    textShadowColor: 'rgba(0,0,0,0.25)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 4,
  },
  pinShadow: {
    position: 'absolute',
    bottom: -4,
    width: 12,
    height: 4,
    borderRadius: 6,
    backgroundColor: 'rgba(0,0,0,0.2)',
  },

  /* Top bar */
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 6,
    elevation: 3,
  },
  topTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
    backgroundColor: 'rgba(255,255,255,0.85)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: radii.pill,
    overflow: 'hidden',
  },

  /* My location */
  myLocationBtn: {
    position: 'absolute',
    right: 16,
    bottom: 200,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 6,
    elevation: 3,
  },

  /* Bottom card */
  bottomCard: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.1,
    shadowRadius: 12,
    elevation: 8,
  },

  /* Address row */
  addressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 18,
  },
  addressDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.primaryMid,
  },
  addressDotRed: {
    backgroundColor: '#E8553A',
  },
  addressText: {
    flex: 1,
  },
  addressName: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.text,
  },
  addressSub: {
    fontSize: 13,
    color: colors.subtitle,
    marginTop: 2,
  },

  /* Confirm button */
  confirmBtn: {
    height: 52,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtnDisabled: {
    opacity: 0.6,
  },
  confirmBtnText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
  },
});
