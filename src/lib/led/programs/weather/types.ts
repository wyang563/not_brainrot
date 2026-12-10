export type WeatherConditionKind =
  | 'sunny'
  | 'partly_cloudy'
  | 'cloudy'
  | 'fog'
  | 'rain'
  | 'storm'
  | 'snow'
  | 'clear_night';

export type WeatherLocationSource = 'auto' | 'manual' | 'shortcut';

export interface WeatherLocation {
  name: string;
  neighborhood?: string;
  region?: string;
  postalCode?: string;
  country?: string;
  lat: number;
  lon: number;
  source?: WeatherLocationSource;
  updatedAt?: number;
}

export interface WeatherHourlyPoint {
  /** Compact axis label like "12P", "3P", "9P". */
  label: string;
  temp: number;
  rainPct: number;
}

export interface WeatherSnapshot {
  location: WeatherLocation;
  temp: number;
  feelsLike: number;
  high: number;
  low: number;
  humidity: number;
  windMph: number;
  rainPct: number;
  isDaytime: boolean;
  condition: WeatherConditionKind;
  conditionLabel: string;
  timeZone: string;
  hourly: WeatherHourlyPoint[];
  fetchedAt: number;
}

export const DEFAULT_WEATHER_LOCATION: WeatherLocation = {
  name: 'SF Bay',
  region: 'California',
  country: 'US',
  lat: 37.7749,
  lon: -122.4194,
  source: 'manual',
};

export const WEATHER_LOCATION_PRESETS: readonly WeatherLocation[] = [
  DEFAULT_WEATHER_LOCATION,
  { name: 'San Mateo', region: 'California', country: 'US', lat: 37.563, lon: -122.3255 },
  { name: 'Palo Alto', region: 'California', country: 'US', lat: 37.4419, lon: -122.143 },
  { name: 'Oakland', region: 'California', country: 'US', lat: 37.8044, lon: -122.2712 },
  { name: 'San Jose', region: 'California', country: 'US', lat: 37.3382, lon: -121.8863 },
];

export function formatDetailedLocation(loc: WeatherLocation): string {
  const parts: string[] = [];
  if (loc.neighborhood && loc.neighborhood.toLowerCase() !== loc.name.toLowerCase()) {
    parts.push(loc.neighborhood);
  }
  parts.push(loc.name);
  if (loc.region) parts.push(loc.region);
  if (loc.postalCode) parts.push(loc.postalCode);
  if (loc.country && loc.country !== 'US') parts.push(loc.country);
  return parts.join(', ');
}
