import { listSavedMusic, savedMusicToFeedItem } from '../saved-music';
import type { LocalFeedContext, LocalFeedItemInput } from './registry';

/**
 * Local feed provider that compiles all rows from SavedMusic into feed items
 * (newest saved first), with full cover art, artist, album, notes, and cross-platform links.
 */
export function savedMusicProvider(_context: LocalFeedContext): LocalFeedItemInput[] {
  return listSavedMusic().map((music, index) => savedMusicToFeedItem(music, index));
}
