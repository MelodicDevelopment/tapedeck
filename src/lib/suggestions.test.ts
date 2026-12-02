import { describe, expect, it } from 'vitest'
import type { SearchResult } from '../api/youtube'
import type { Track } from '../data/mockPlaylist'
import { artistKey, pickSeeds, pickSuggestions, songKey } from './suggestions'

const result = (id: string, title: string, channel = 'Artist', duration = 200): SearchResult => ({
  id,
  title,
  channel,
  duration,
  thumbnail: '',
})
const track = (id: string, title: string, extra: Partial<Track> = {}): Track => ({
  id,
  title,
  artist: 'Artist',
  duration: 200,
  ...extra,
})

describe('songKey', () => {
  it('treats different uploads of one song as the same song', () => {
    expect(songKey('Tame Impala - Loser (Official Video)')).toBe(songKey('TAME IMPALA - LOSER [Lyrics]'))
    expect(songKey('Daft Punk - Get Lucky (Official Audio) ft. Pharrell')).toBe(songKey('Daft Punk - Get Lucky'))
    expect(songKey('Song A')).not.toBe(songKey('Song B'))
  })
})

describe('artistKey', () => {
  it('reads the artist from an "Artist - Song" title, else uses the channel', () => {
    expect(artistKey('LOST SOCIETY - Awakening (OFFICIAL VIDEO)', 'Nuclear Blast Records')).toBe('lostsociety')
    expect(artistKey('Lost Society – Hollow', 'Lost Society')).toBe('lostsociety')
    expect(artistKey('Knee Socks', 'Official Arctic Monkeys')).toBe('officialarcticmonkeys')
  })
})

describe('pickSeeds', () => {
  it('skips used and unavailable tracks', () => {
    const tracks = [track('a', 'A'), track('b', 'B', { unavailable: true }), track('c', 'C'), track('d', 'D')]
    const seeds = pickSeeds(tracks, new Set(['a']), 5)
    expect(seeds.map((seed) => seed.id).sort()).toEqual(['c', 'd'])
  })

  it('returns at most `count` seeds', () => {
    const tracks = ['a', 'b', 'c', 'd'].map((id) => track(id, id))
    expect(pickSeeds(tracks, new Set(), 2)).toHaveLength(2)
  })
})

describe('pickSuggestions', () => {
  it('interleaves pools and drops mixtape songs, excluded ids, and odd lengths', () => {
    const pools = [
      [result('a1', 'Seed Song'), result('a2', 'Alpha Two', 'A'), result('a3', 'Alpha Three', 'A2')],
      [result('b1', 'Beta One', 'B'), result('b2', 'Full Album', 'B2', 3600), result('b3', 'Beta Three', 'B3')],
    ]
    const picked = pickSuggestions(pools, [track('seed', 'Seed Song (Official Video)')], new Set(['a3']), 10)
    expect(picked.map((entry) => entry.id)).toEqual(['a2', 'b1', 'b3'])
  })

  it('caps each channel per batch and respects the limit', () => {
    const pool = ['1', '2', '3', '4'].map((n) => result(`x${n}`, `Song ${n}`, 'Same'))
    const other = [result('y1', 'Other', 'Else')]
    expect(pickSuggestions([pool, other], [], new Set(), 10).map((entry) => entry.id)).toEqual(['x1', 'y1', 'x2'])
    expect(pickSuggestions([pool, other], [], new Set(), 1)).toHaveLength(1)
  })

  it('caps an artist even when label channels post them', () => {
    const pool = [
      result('l1', 'LOST SOCIETY - One', 'Nuclear Blast Records'),
      result('l2', 'LOST SOCIETY - Two', 'Nuclear Blast Records'),
      result('l3', 'Lost Society - Three', 'Lost Society'),
      result('o1', 'ORBIT CULTURE - One', 'Nuclear Blast Records'),
    ]
    expect(pickSuggestions([pool], [], new Set(), 10).map((entry) => entry.id)).toEqual(['l1', 'l2', 'o1'])
  })

  it('gives artists already in the mixtape one slot per batch', () => {
    const pool = ['1', '2', '3'].map((n) => result(`k${n}`, `Known ${n}`, 'Known'))
    const mixtape = [track('m', 'Mine', { artist: 'Known' })]
    expect(pickSuggestions([pool], mixtape, new Set(), 10).map((entry) => entry.id)).toEqual(['k1'])
  })

  it('drops duplicate uploads of the same song within a batch', () => {
    const pools = [[result('a', 'Song (Official Video)', 'One')], [result('b', 'SONG [Lyrics]', 'Two')]]
    expect(pickSuggestions(pools, [], new Set()).map((entry) => entry.id)).toEqual(['a'])
  })
})
