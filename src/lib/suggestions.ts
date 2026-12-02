import type { SearchResult } from '../api/youtube'
import type { Track } from '../data/mockPlaylist'

/** Suggestions shown per "Get more suggestions" press. */
export const SUGGESTION_BATCH = 6
/** Seeds (mixtape songs whose YouTube Mix is fetched) per round. */
export const SEEDS_PER_ROUND = 3
/** At most this many suggestions by one artist per batch, so one artist's
 *  Mix (often half their own catalogue) doesn't crowd out everyone else.
 *  Artists already in the mixtape get one slot, leaving room for new ones. */
const MAX_PER_ARTIST = 2
const MAX_PER_KNOWN_ARTIST = 1
/** Longer than this is almost always a full album, live set, or compilation. */
const MAX_DURATION_SECS = 12 * 60
const MIN_DURATION_SECS = 60

/**
 * Picks up to `count` mixtape tracks to seed suggestions from, skipping any
 * already used this session and unavailable videos. Random so repeated
 * presses wander across the whole mixtape rather than its first few songs.
 */
export function pickSeeds(
  tracks: Track[],
  usedSeedIds: ReadonlySet<string>,
  count: number,
  random: () => number = Math.random,
): Track[] {
  const candidates = tracks.filter((track) => !track.unavailable && !usedSeedIds.has(track.id))
  for (let i = candidates.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    ;[candidates[i], candidates[j]] = [candidates[j], candidates[i]]
  }
  return candidates.slice(0, count)
}

/**
 * Reduces a title to the song itself, so different uploads of one song
 * ("Song (Official Video)", "Song [Lyrics]", "SONG - Audio") compare equal.
 */
export function songKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]|【.*?】/g, ' ')
    .replace(/\b(official|music|video|audio|lyrics?|lyric video|hd|4k|remastered|visualizer|ft\.?|feat\.?)\b.*$/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Who a result is by, for capping repeats. Music uploads usually title
 * themselves "Artist - Song", which identifies the artist even when a label
 * channel (one channel, many artists) or a fan upload posted it.
 */
export function artistKey(title: string, channel: string): string {
  const match = title.match(/^(.+?)\s+[-–—|]\s+\S/)
  return (match ? match[1] : channel).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Chooses the next batch of suggestions from the Mix results gathered so far
 * (one list per seed). Takes from each seed's list in turn so the batch mixes
 * styles, and drops anything already in the mixtape (by id or by song),
 * anything in `excludeIds` (shown or skipped earlier this session), and
 * videos too short or too long to be a single song. `alreadyPicked` are
 * suggestions already accepted for this batch; up to `limit` more are returned.
 */
export function pickSuggestions(
  pools: SearchResult[][],
  mixtapeTracks: Track[],
  excludeIds: ReadonlySet<string>,
  limit: number = SUGGESTION_BATCH,
  alreadyPicked: SearchResult[] = [],
): SearchResult[] {
  const mixtapeIds = new Set(mixtapeTracks.map((track) => track.id))
  const songKeys = new Set(mixtapeTracks.map((track) => songKey(track.title)).filter(Boolean))
  const knownArtists = new Set(mixtapeTracks.map((track) => artistKey(track.title, track.artist)))
  const perArtist = new Map<string, number>()
  const picked: SearchResult[] = []
  const pickedIds = new Set<string>()
  // Earlier picks for this same batch count toward its caps and duplicates.
  for (const earlier of alreadyPicked) {
    pickedIds.add(earlier.id)
    const key = songKey(earlier.title)
    if (key) songKeys.add(key)
    const artist = artistKey(earlier.title, earlier.channel)
    perArtist.set(artist, (perArtist.get(artist) ?? 0) + 1)
  }
  const cursors = pools.map(() => 0)

  let progressed = true
  while (picked.length < limit && progressed) {
    progressed = false
    for (let p = 0; p < pools.length && picked.length < limit; p += 1) {
      const pool = pools[p]
      while (cursors[p] < pool.length) {
        const result = pool[cursors[p]]
        cursors[p] += 1
        const key = songKey(result.title)
        const artist = artistKey(result.title, result.channel)
        const artistCap = knownArtists.has(artist) ? MAX_PER_KNOWN_ARTIST : MAX_PER_ARTIST
        if (
          mixtapeIds.has(result.id) ||
          excludeIds.has(result.id) ||
          pickedIds.has(result.id) ||
          (key && songKeys.has(key)) ||
          result.duration < MIN_DURATION_SECS ||
          result.duration > MAX_DURATION_SECS ||
          (perArtist.get(artist) ?? 0) >= artistCap
        ) {
          continue
        }
        picked.push(result)
        pickedIds.add(result.id)
        if (key) songKeys.add(key)
        perArtist.set(artist, (perArtist.get(artist) ?? 0) + 1)
        progressed = true
        break
      }
    }
  }
  return picked
}
