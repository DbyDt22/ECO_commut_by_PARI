import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeInDown } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { colors, radii } from '../../lib/theme';
import { apiRequest } from '../../lib/api';
import { COLOMBO_LANDMARKS, Landmark } from '../../lib/landmarks';

type GeocodeResult = {
  name: string;
  address: string;
  lat: number;
  lng: number;
};

type Props = {
  placeholder?: string;
  value: Landmark | null;
  onSelect: (place: Landmark) => void;
  exclude?: Landmark | null;
};

export default function PlaceSearchBar({
  placeholder = 'Where to?',
  value,
  onSelect,
  exclude,
}: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Landmark[]>([]);
  const [loading, setLoading] = useState(false);
  const [focused, setFocused] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<any>(null);

  const searchPlaces = useCallback(async (text: string) => {
    if (text.length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }

    setLoading(true);

    const result = await apiRequest<{ results: GeocodeResult[] }>(
      `/api/geocode?q=${encodeURIComponent(text)}`
    );

    if (result.ok) {
      setResults(
        result.data.results.map((r) => ({
          name: r.name,
          address: r.address,
          point: { lat: r.lat, lng: r.lng },
        }))
      );
      setShowingDefaults(false);
    } else {
      setResults([]);
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (query.length < 2) {
      setResults([]);
      return;
    }

    debounceRef.current = setTimeout(() => searchPlaces(query), 400);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, searchPlaces]);

  function handleSelect(place: Landmark) {
    Haptics.selectionAsync();
    onSelect(place);
    setQuery(place.name);
    setResults([]);
    setFocused(false);
    Keyboard.dismiss();
  }

  function handleClear() {
    setQuery('');
    setResults([]);
    onSelect(null as any);
    inputRef.current?.focus();
  }

  const [showingDefaults, setShowingDefaults] = useState(false);

  function handleFocus() {
    setFocused(true);
    if (!query && !value) {
      const defaults = COLOMBO_LANDMARKS.filter(
        (lm) => lm.name !== exclude?.name
      );
      setResults(defaults);
      setShowingDefaults(true);
    }
  }

  const showSuggestions = focused && results.length > 0;

  return (
    <View style={styles.container}>
      {/* Pill search bar */}
      <View style={styles.pill}>
        <Ionicons name="search" size={20} color={colors.subtitle} style={styles.searchIcon} />
        <TextInput
          ref={inputRef}
          style={styles.input}
          placeholder={placeholder}
          placeholderTextColor={colors.placeholder}
          value={value && !focused ? value.name : query}
          onChangeText={setQuery}
          onFocus={handleFocus}
          onBlur={() => setTimeout(() => setFocused(false), 200)}
          returnKeyType="search"
          autoCorrect={false}
        />
        {loading && <ActivityIndicator size="small" color={colors.primaryMid} style={styles.trailingIcon} />}
        {!loading && (query || value) && (
          <Pressable onPress={handleClear} hitSlop={8} style={styles.trailingIcon}>
            <Ionicons name="close-circle" size={20} color={colors.subtitle} />
          </Pressable>
        )}
      </View>

      {/* Suggestions dropdown */}
      {showSuggestions && (
        <Animated.View entering={FadeInDown.duration(200)} style={styles.dropdown}>
          {results.map((place, idx) => (
            <Pressable
              key={`${place.name}-${idx}`}
              style={[styles.row, idx < results.length - 1 && styles.rowBorder]}
              onPress={() => handleSelect(place)}
            >
              <View style={styles.rowIcon}>
                <Ionicons name={showingDefaults ? 'navigate-outline' : 'location-outline'} size={20} color="rgba(255,255,255,0.7)" />
              </View>
              <View style={styles.rowText}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {place.name}
                </Text>
                {place.address ? (
                  <Text style={styles.rowSub} numberOfLines={1}>
                    {place.address}
                  </Text>
                ) : null}
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.border} />
            </Pressable>
          ))}
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    zIndex: 10,
    marginBottom: 6,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radii.pill,
    paddingHorizontal: 16,
    height: 52,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
  },
  searchIcon: {
    marginRight: 10,
  },
  input: {
    flex: 1,
    fontSize: 16,
    fontWeight: '500',
    color: colors.text,
    paddingVertical: 0,
  },
  trailingIcon: {
    marginLeft: 8,
  },
  dropdown: {
    marginTop: 6,
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 12,
    elevation: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 14,
    gap: 12,
  },
  rowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowIcon: {
    width: 42,
    height: 42,
    borderRadius: 10,
    backgroundColor: '#2A2A2A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
  rowSub: {
    fontSize: 13,
    color: colors.subtitle,
    marginTop: 2,
  },
  rowText: {
    flex: 1,
  },
});
