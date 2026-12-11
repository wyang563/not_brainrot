import {
  DEFAULT_LED_LOCATION,
  LED_LOCATION_PRESETS,
  formatDetailedLocation,
  type LedLocation,
  type LedLocationSource,
} from '../../location';

export type WeatherConditionKind =
  | 'sunny'
  | 'partly_cloudy'
  | 'cloudy'
  | 'fog'
  | 'rain'
  | 'storm'
  | 'snow'
  | 'clear_night';

export type WeatherLocationSource = LedLocationSource;
export type WeatherLocation = LedLocation;

export interface WeatherHourlyPoint {
  /** Compact axis label like "12P", "3P", "9P". */
  label: string;
  temp: number;
  rainPct: number;
}

export interface WeatherSnapshot {
  location: LedLocation;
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

export const DEFAULT_WEATHER_LOCATION: LedLocation = DEFAULT_LED_LOCATION;
export const WEATHER_LOCATION_PRESETS: readonly LedLocation[] = LED_LOCATION_PRESETS;
export { formatDetailedLocation };
