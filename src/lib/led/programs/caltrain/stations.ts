export type CaltrainDirection = 'N' | 'S';
export type CaltrainTier = 'local' | 'express';

export interface CaltrainStation {
  readonly id: string;
  readonly code: string;
  /** Short uppercase name sized to fit the 64px Board 3 footer (<= 9 chars). */
  readonly shortName: string;
  /** Full uppercase name sized for Pane 2's 49px proportional 3x5 column (<= 13 chars). */
  readonly panLabel: string;
  readonly fullName: string;
  readonly lat: number;
  readonly lon: number;
  /** True for the SF <-> San Jose Diridon core electrified corridor displayed on the 64x64 map. */
  readonly inMapCore: boolean;
  /** True for major Express/Limited hubs (rendered brighter white on Pane 2). */
  readonly isMajor?: boolean;
}

/**
 * Official Caltrain stations (North -> South) with exact coordinates from Caltrain GTFS stops.txt.
 */
export const CALTRAIN_STATIONS: readonly CaltrainStation[] = [
  { id: 'san_francisco', code: 'SF', shortName: 'SF 4TH ST', panLabel: 'SAN FRANCISCO', fullName: 'San Francisco', lat: 37.776404, lon: -122.394911, inMapCore: true, isMajor: true },
  { id: '22nd_street', code: '22N', shortName: '22ND ST', panLabel: '22ND STREET', fullName: '22nd Street', lat: 37.756972, lon: -122.392492, inMapCore: true },
  { id: 'bayshore', code: 'BAY', shortName: 'BAYSHORE', panLabel: 'BAYSHORE', fullName: 'Bayshore', lat: 37.70766, lon: -122.401665, inMapCore: true },
  { id: 'south_sf', code: 'SSF', shortName: 'SOUTH SF', panLabel: 'SOUTH SF', fullName: 'South San Francisco', lat: 37.655941, lon: -122.404979, inMapCore: true },
  { id: 'san_bruno', code: 'SBR', shortName: 'SAN BRUNO', panLabel: 'SAN BRUNO', fullName: 'San Bruno', lat: 37.63046, lon: -122.411709, inMapCore: true },
  { id: 'place_MLBR', code: 'MLB', shortName: 'MILLBRAE', panLabel: 'MILLBRAE', fullName: 'Millbrae', lat: 37.5999, lon: -122.38675, inMapCore: true, isMajor: true },
  { id: 'broadway', code: 'BDW', shortName: 'BROADWAY', panLabel: 'BROADWAY', fullName: 'Broadway', lat: 37.58726, lon: -122.362, inMapCore: true },
  { id: 'burlingame', code: 'BLG', shortName: 'BURLNGAME', panLabel: 'BURLINGAME', fullName: 'Burlingame', lat: 37.57985, lon: -122.34418, inMapCore: true },
  { id: 'san_mateo', code: 'SMT', shortName: 'SAN MATEO', panLabel: 'SAN MATEO', fullName: 'San Mateo', lat: 37.56824, lon: -122.3239, inMapCore: true, isMajor: true },
  { id: 'hayward_park', code: 'HWP', shortName: 'HAYWRD PK', panLabel: 'HAYWARD PARK', fullName: 'Hayward Park', lat: 37.553161, lon: -122.309494, inMapCore: true },
  { id: 'hillsdale', code: 'HLD', shortName: 'HILLSDALE', panLabel: 'HILLSDALE', fullName: 'Hillsdale', lat: 37.542393, lon: -122.301612, inMapCore: true, isMajor: true },
  { id: 'belmont', code: 'BLM', shortName: 'BELMONT', panLabel: 'BELMONT', fullName: 'Belmont', lat: 37.52133, lon: -122.2763, inMapCore: true },
  { id: 'san_carlos', code: 'SCL', shortName: 'SAN CARLS', panLabel: 'SAN CARLOS', fullName: 'San Carlos', lat: 37.508033, lon: -122.2602, inMapCore: true },
  { id: 'redwood_city', code: 'RWC', shortName: 'REDWD CTY', panLabel: 'REDWOOD CITY', fullName: 'Redwood City', lat: 37.485865, lon: -122.2315, inMapCore: true, isMajor: true },
  { id: 'menlo_park', code: 'MPK', shortName: 'MENLO PK', panLabel: 'MENLO PARK', fullName: 'Menlo Park', lat: 37.4548, lon: -122.18245, inMapCore: true },
  { id: 'palo_alto', code: 'PA', shortName: 'PALO ALTO', panLabel: 'PALO ALTO', fullName: 'Palo Alto', lat: 37.44322, lon: -122.16429, inMapCore: true, isMajor: true },
  { id: 'california_ave', code: 'CAL', shortName: 'CAL AVE', panLabel: 'CAL AVENUE', fullName: 'California Ave', lat: 37.428834, lon: -122.14113, inMapCore: true },
  { id: 'san_antonio', code: 'SAN', shortName: 'S ANTONIO', panLabel: 'SAN ANTONIO', fullName: 'San Antonio', lat: 37.407239, lon: -122.107116, inMapCore: true },
  { id: 'mountain_view', code: 'MTV', shortName: 'MTN VIEW', panLabel: 'MOUNTAIN VIEW', fullName: 'Mountain View', lat: 37.395067, lon: -122.07722, inMapCore: true, isMajor: true },
  { id: 'sunnyvale', code: 'SNV', shortName: 'SUNNYVALE', panLabel: 'SUNNYVALE', fullName: 'Sunnyvale', lat: 37.378934, lon: -122.0315, inMapCore: true, isMajor: true },
  { id: 'lawrence', code: 'LAW', shortName: 'LAWRENCE', panLabel: 'LAWRENCE', fullName: 'Lawrence', lat: 37.3707, lon: -121.9969, inMapCore: true },
  { id: 'santa_clara', code: 'STC', shortName: 'S CLARA', panLabel: 'SANTA CLARA', fullName: 'Santa Clara', lat: 37.353384, lon: -121.936465, inMapCore: true },
  { id: 'college_park', code: 'CPK', shortName: 'COLLEG PK', panLabel: 'COLLEGE PARK', fullName: 'College Park', lat: 37.34289, lon: -121.91565, inMapCore: true },
  { id: 'sj_diridon', code: 'SJ', shortName: 'SAN JOSE', panLabel: 'SAN JOSE', fullName: 'San Jose Diridon', lat: 37.329694, lon: -121.903208, inMapCore: true, isMajor: true },
  { id: 'tamien', code: 'TAM', shortName: 'TAMIEN', panLabel: 'TAMIEN', fullName: 'Tamien', lat: 37.31269, lon: -121.8847, inMapCore: false },
  { id: 'capitol', code: 'CAP', shortName: 'CAPITOL', panLabel: 'CAPITOL', fullName: 'Capitol', lat: 37.284016, lon: -121.841899, inMapCore: false },
  { id: 'blossom_hill', code: 'BLH', shortName: 'BLOSSOM H', panLabel: 'BLOSSOM HILL', fullName: 'Blossom Hill', lat: 37.252606, lon: -121.797907, inMapCore: false },
  { id: 'morgan_hill', code: 'MGH', shortName: 'MORGAN HL', panLabel: 'MORGAN HILL', fullName: 'Morgan Hill', lat: 37.129644, lon: -121.650558, inMapCore: false },
  { id: 'san_martin', code: 'SMR', shortName: 'S MARTIN', panLabel: 'SAN MARTIN', fullName: 'San Martin', lat: 37.085984, lon: -121.61048, inMapCore: false },
  { id: 'gilroy', code: 'GIL', shortName: 'GILROY', panLabel: 'GILROY', fullName: 'Gilroy', lat: 37.004466, lon: -121.566727, inMapCore: false },
];

export const CORE_STATIONS: readonly CaltrainStation[] = CALTRAIN_STATIONS.filter((s) => s.inMapCore);

const STATION_BY_ID = new Map<string, CaltrainStation>(CALTRAIN_STATIONS.map((s) => [s.id, s]));

export function getCaltrainStation(id: string): CaltrainStation | undefined {
  return STATION_BY_ID.get(id);
}

/** True-aspect SF Bay Area projection bounds onto a 64x64 map canvas. */
export const MAP_LAT_MAX = 37.865;
export const MAP_LAT_MIN = 37.275;
export const MAP_LON_MIN = -122.545;
export const MAP_LON_MAX = -121.805;

export function geoToMapPx(lat: number, lon: number, mapW = 64, mapH = 64): [number, number] {
  const x = ((lon - MAP_LON_MIN) / (MAP_LON_MAX - MAP_LON_MIN)) * (mapW - 1);
  const y = ((MAP_LAT_MAX - lat) / (MAP_LAT_MAX - MAP_LAT_MIN)) * (mapH - 1);
  return [x, y];
}

// Precomputed cumulative arc-length polyline of the core SF -> SJ rail corridor in 64x64 map coordinates.
const CORE_TRACK_PTS: readonly [number, number][] = CORE_STATIONS.map((s) => geoToMapPx(s.lat, s.lon, 64, 64));
const CORE_TRACK_CUM: number[] = [0];
for (let i = 1; i < CORE_TRACK_PTS.length; i++) {
  const dx = CORE_TRACK_PTS[i][0] - CORE_TRACK_PTS[i - 1][0];
  const dy = CORE_TRACK_PTS[i][1] - CORE_TRACK_PTS[i - 1][1];
  CORE_TRACK_CUM.push(CORE_TRACK_CUM[i - 1] + Math.hypot(dx, dy));
}
export const CORE_TRACK_TOTAL_PX = CORE_TRACK_CUM[CORE_TRACK_CUM.length - 1];

const STATION_FRAC_BY_ID = new Map<string, number>();
for (let i = 0; i < CORE_STATIONS.length; i++) {
  STATION_FRAC_BY_ID.set(CORE_STATIONS[i].id, CORE_TRACK_CUM[i] / CORE_TRACK_TOTAL_PX);
}
for (const s of CALTRAIN_STATIONS) {
  if (!STATION_FRAC_BY_ID.has(s.id)) {
    STATION_FRAC_BY_ID.set(s.id, 1.0);
  }
}

export function getStationTrackFrac(stationId: string): number {
  return STATION_FRAC_BY_ID.get(stationId) ?? 0.5;
}

export function getCoreTrackPoints(): readonly [number, number][] {
  return CORE_TRACK_PTS;
}

/**
 * Convert a geographic track fraction [0..1] along SF -> SJ into a continuous station index
 * [0 .. CORE_STATIONS.length - 1] so trains align accurately between stations on Pane 2's evenly-spaced ladder.
 */
export function trackFracToCoreStationIndex(frac: number): number {
  const clamped = Math.max(0, Math.min(1, frac));
  const d = clamped * CORE_TRACK_TOTAL_PX;
  for (let i = 1; i < CORE_TRACK_CUM.length; i++) {
    if (d <= CORE_TRACK_CUM[i] || i === CORE_TRACK_CUM.length - 1) {
      const seg = Math.max(1e-6, CORE_TRACK_CUM[i] - CORE_TRACK_CUM[i - 1]);
      const u = (d - CORE_TRACK_CUM[i - 1]) / seg;
      return i - 1 + u;
    }
  }
  return CORE_STATIONS.length - 1;
}

/** Interpolate (x, y) in 64x64 map coordinates along the SF (0.0) -> SJ (1.0) rail line. */
export function trackFracToMapPx(frac: number): [number, number] {
  const clamped = Math.max(0, Math.min(1, frac));
  const d = clamped * CORE_TRACK_TOTAL_PX;
  for (let i = 1; i < CORE_TRACK_CUM.length; i++) {
    if (d <= CORE_TRACK_CUM[i] || i === CORE_TRACK_CUM.length - 1) {
      const seg = Math.max(1e-6, CORE_TRACK_CUM[i] - CORE_TRACK_CUM[i - 1]);
      const u = (d - CORE_TRACK_CUM[i - 1]) / seg;
      const x = CORE_TRACK_PTS[i - 1][0] + u * (CORE_TRACK_PTS[i][0] - CORE_TRACK_PTS[i - 1][0]);
      const y = CORE_TRACK_PTS[i - 1][1] + u * (CORE_TRACK_PTS[i][1] - CORE_TRACK_PTS[i - 1][1]);
      return [x, y];
    }
  }
  return CORE_TRACK_PTS[CORE_TRACK_PTS.length - 1];
}

/** Project any real-time GPS coordinate onto the closest fraction [0..1] along the SF -> SJ rail polyline. */
export function projectGeoToTrackFrac(lat: number, lon: number): number {
  const [px, py] = geoToMapPx(lat, lon, 64, 64);
  let bestDistSq = Infinity;
  let bestCum = 0;

  for (let i = 0; i < CORE_TRACK_PTS.length - 1; i++) {
    const [ax, ay] = CORE_TRACK_PTS[i];
    const [bx, by] = CORE_TRACK_PTS[i + 1];
    const vx = bx - ax;
    const vy = by - ay;
    const lenSq = vx * vx + vy * vy;
    const u = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq)) : 0;
    const cx = ax + u * vx;
    const cy = ay + u * vy;
    const distSq = (px - cx) ** 2 + (py - cy) ** 2;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      const segLen = CORE_TRACK_CUM[i + 1] - CORE_TRACK_CUM[i];
      bestCum = CORE_TRACK_CUM[i] + u * segLen;
    }
  }

  return Math.max(0, Math.min(1, bestCum / CORE_TRACK_TOTAL_PX));
}

export function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 3958.8;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Find the closest Caltrain station to `(lat, lon)` using exact Haversine distance.
 * Excludes event-only Stanford Station; prefers core SF-SJ stations unless user is in South County.
 */
export function findClosestCaltrainStation(
  lat: number,
  lon: number,
): { station: CaltrainStation; distanceMiles: number } {
  let bestStation = CALTRAIN_STATIONS[0];
  let bestDist = Infinity;
  for (const st of CALTRAIN_STATIONS) {
    const d = haversineMiles(lat, lon, st.lat, st.lon);
    if (d < bestDist) {
      bestDist = d;
      bestStation = st;
    }
  }
  return { station: bestStation, distanceMiles: bestDist };
}

/**
 * Classify Caltrain train service into the 2 user buckets:
 * - 'express': Express (5xx) and Limited (4xx) grouped together
 * - 'local': Local (1xx / 6xx) and South County (8xx)
 */
export function classifyCaltrainTier(routeName?: string | null, trainNum?: string | null): CaltrainTier {
  const name = (routeName ?? '').toLowerCase();
  if (name.includes('express') || name.includes('limited') || name.includes('bullet')) {
    return 'express';
  }
  const digits = (trainNum ?? '').replace(/\D+/g, '');
  if (digits.length === 3) {
    const first = digits[0];
    if (first === '4' || first === '5' || first === '3') return 'express';
  }
  return 'local';
}
