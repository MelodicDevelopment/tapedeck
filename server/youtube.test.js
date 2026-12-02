import { describe, expect, it, vi } from 'vitest'
import {
  parseIsoDuration,
  parseMixResults,
  parseSearchResults,
  parseYouTubeSource,
  resolveYouTubeUrl,
  YouTubeResolverError,
} from './youtube.js'

describe('YouTube URL parsing', () => {
  it('recognizes playlists, handles, channel IDs, and usernames', () => {
    expect(parseYouTubeSource('youtube.com/watch?v=abc&list=PL123')).toMatchObject({ type: 'playlist', id: 'PL123' })
    expect(parseYouTubeSource('https://www.youtube.com/@GoogleDevelopers')).toMatchObject({ type: 'channel', filter: 'forHandle' })
    expect(parseYouTubeSource('https://youtube.com/channel/UC123')).toMatchObject({ type: 'channel', filter: 'id', id: 'UC123' })
    expect(parseYouTubeSource('https://youtube.com/user/legacy')).toMatchObject({ type: 'channel', filter: 'forUsername' })
  })

  it('recognizes single-video URLs', () => {
    const expected = { type: 'video', id: 'dQw4w9WgXcQ', canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }
    expect(parseYouTubeSource('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual(expected)
    expect(parseYouTubeSource('https://youtu.be/dQw4w9WgXcQ?t=5')).toEqual(expected)
    expect(parseYouTubeSource('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toEqual(expected)
  })

  it('rejects unrelated URLs and malformed video ids', () => {
    expect(() => parseYouTubeSource('https://example.com/playlist')).toThrow(YouTubeResolverError)
    expect(() => parseYouTubeSource('https://youtu.be/nope')).toThrow(YouTubeResolverError)
    expect(() => parseYouTubeSource('https://www.youtube.com/watch?v=nope')).toThrow(YouTubeResolverError)
  })
})

describe('YouTube response normalization', () => {
  it('parses ISO 8601 video durations', () => {
    expect(parseIsoDuration('PT4M38S')).toBe(278)
    expect(parseIsoDuration('PT1H2M3S')).toBe(3723)
    expect(parseIsoDuration('P1DT2H')).toBe(93600)
    expect(parseIsoDuration('invalid')).toBe(0)
  })

  it('resolves channel uploads and preserves unavailable playlist entries', async () => {
    const fetchImpl = vi.fn(async (request) => {
      const url = new URL(request)
      if (url.pathname.endsWith('/channels')) {
        return Response.json({ items: [{
          snippet: { title: 'Test channel', description: 'Channel description', thumbnails: { high: { url: 'channel.jpg' } } },
          contentDetails: { relatedPlaylists: { uploads: 'UU123' } },
        }] })
      }
      if (url.pathname.endsWith('/playlistItems')) {
        return Response.json({ items: [
          { snippet: { title: 'Public track', videoOwnerChannelTitle: 'Test channel', videoOwnerChannelId: 'UC123' }, contentDetails: { videoId: 'video-1' } },
          { snippet: { title: 'Private track' }, contentDetails: { videoId: 'video-2' } },
        ] })
      }
      if (url.pathname.endsWith('/videos')) {
        return Response.json({ items: [{
          id: 'video-1',
          contentDetails: { duration: 'PT3M12S' },
          status: { embeddable: true, privacyStatus: 'public' },
        }] })
      }
      return new Response(null, { status: 404 })
    })

    const result = await resolveYouTubeUrl('https://youtube.com/@test', { apiKey: 'test-key', fetchImpl })
    expect(result.name).toBe('Test channel')
    expect(result.tracks).toEqual([
      { id: 'video-1', title: 'Public track', artist: 'Test channel', duration: 192, unavailable: false, channelId: 'UC123' },
      { id: 'video-2', title: 'Private track', artist: 'Unavailable on YouTube', duration: 0, unavailable: true },
    ])
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('requires server-side API configuration', async () => {
    await expect(resolveYouTubeUrl('https://youtube.com/@test')).rejects.toMatchObject({
      code: 'API_NOT_CONFIGURED',
      status: 503,
    })
  })
})

describe('parseSearchResults', () => {
  it('extracts plain video results from an InnerTube search payload', () => {
    const payload = { contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer: { contents: [
      { itemSectionRenderer: { contents: [
        { shelfRenderer: {} },
        { videoRenderer: {
          videoId: 'XflAUat6b78',
          title: { runs: [{ text: 'A Sky Full of Stars Cover by Oka' }] },
          ownerText: { runs: [{ text: 'MUSICOKAAY', navigationEndpoint: { browseEndpoint: { browseId: 'UC123' } } }] },
          lengthText: { simpleText: '1:02:03' },
        } },
        { videoRenderer: { videoId: 'live0000001', title: { runs: [{ text: 'Live now' }] } } },
      ] } },
      { continuationItemRenderer: {} },
    ] } } } } }
    expect(parseSearchResults(payload)).toEqual([
      { id: 'XflAUat6b78', title: 'A Sky Full of Stars Cover by Oka', channel: 'MUSICOKAAY', channelId: 'UC123', duration: 3723, thumbnail: 'https://i.ytimg.com/vi/XflAUat6b78/mqdefault.jpg' },
      { id: 'live0000001', title: 'Live now', channel: 'YouTube', duration: 0, thumbnail: 'https://i.ytimg.com/vi/live0000001/mqdefault.jpg' },
    ])
    expect(parseSearchResults({})).toEqual([])
  })
})

describe('parseMixResults', () => {
  it('extracts the Mix queue from an InnerTube next payload', () => {
    const payload = { contents: { twoColumnWatchNextResults: { playlist: { playlist: { contents: [
      { playlistPanelVideoRenderer: {
        videoId: 'GCdwKhTtNNw',
        title: { simpleText: 'The Neighbourhood - Sweater Weather' },
        shortBylineText: { runs: [{ text: 'The Neighbourhood', navigationEndpoint: { browseEndpoint: { browseId: 'UCabc' } } }] },
        lengthText: { simpleText: '4:13' },
      } },
      { automixPreviewVideoRenderer: {} },
      { playlistPanelVideoRenderer: { videoId: 'bad', title: { simpleText: 'Nope' } } },
    ] } } } } }
    expect(parseMixResults(payload)).toEqual([
      { id: 'GCdwKhTtNNw', title: 'The Neighbourhood - Sweater Weather', channel: 'The Neighbourhood', channelId: 'UCabc', duration: 253, thumbnail: 'https://i.ytimg.com/vi/GCdwKhTtNNw/mqdefault.jpg' },
    ])
    expect(parseMixResults({})).toEqual([])
  })
})
