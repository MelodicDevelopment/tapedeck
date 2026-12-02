import { invoke } from '@tauri-apps/api/core'
import type { Playlist, Track } from '../data/mockPlaylist'
import { isDesktopApp } from './auth'

const configuredApiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? ''

type ErrorBody = {
  error?: {
    code?: string
    message?: string
  }
}

export class TapedeckApiError extends Error {
  code: string

  constructor(message: string, code = 'REQUEST_FAILED') {
    super(message)
    this.name = 'TapedeckApiError'
    this.code = code
  }
}

export async function resolveYouTubeSource(url: string, signal?: AbortSignal): Promise<Playlist> {
  if (isDesktopApp()) {
    if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError')
    try {
      const playlist = await invoke<Playlist>('resolve_youtube_source', { url })
      if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError')
      if (!playlist.name || !Array.isArray(playlist.tracks) || playlist.tracks.length === 0) {
        throw new TapedeckApiError('YouTube returned an empty or invalid playlist.', 'INVALID_RESPONSE')
      }
      return playlist
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      if (error instanceof TapedeckApiError) throw error
      if (typeof error === 'object' && error !== null) {
        const commandError = error as { code?: string; message?: string }
        throw new TapedeckApiError(
          commandError.message ?? 'Tapedeck could not load that YouTube source.',
          commandError.code,
        )
      }
      throw new TapedeckApiError(
        typeof error === 'string' ? error : 'Tapedeck could not load that YouTube source.',
      )
    }
  }

  let response: Response
  try {
    response = await fetch(`${configuredApiBase}/api/youtube/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
      signal,
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new TapedeckApiError('Tapedeck could not reach its server. Check that the API server is running.', 'SERVER_UNREACHABLE')
  }

  const body = await response.json().catch(() => ({})) as Playlist & ErrorBody
  if (!response.ok) {
    throw new TapedeckApiError(body.error?.message ?? 'Tapedeck could not load that YouTube source.', body.error?.code)
  }
  if (!body.name || !Array.isArray(body.tracks) || body.tracks.length === 0) {
    throw new TapedeckApiError('The server returned an empty or invalid playlist.', 'INVALID_RESPONSE')
  }
  return body
}

/**
 * Looks up a single video by id — desktop-only, used when the user clicks a
 * related video inside the embedded YouTube player (its "More videos"
 * overlay, end screens) so it can play inline. That click only ever reaches
 * the app via Tauri's `on_new_window` hook, which doesn't exist in a plain
 * browser tab, so there's no non-desktop fallback to build here.
 */
export async function resolveVideo(videoId: string): Promise<Track> {
  try {
    return await invoke<Track>('resolve_video', { videoId })
  } catch (error) {
    if (typeof error === 'object' && error !== null) {
      const commandError = error as { code?: string; message?: string }
      throw new TapedeckApiError(commandError.message ?? 'Tapedeck could not load that video.', commandError.code)
    }
    throw new TapedeckApiError(typeof error === 'string' ? error : 'Tapedeck could not load that video.')
  }
}

/** A video found by YouTube search — becomes a Track once added (and
 *  resolved for embeddability) via `addVideoToMixtape`. */
export type SearchResult = {
  id: string
  title: string
  channel: string
  channelId?: string
  /** Seconds; 0 when unknown (live streams). */
  duration: number
  thumbnail: string
}

function toApiError(error: unknown, fallback: string): TapedeckApiError {
  if (error instanceof TapedeckApiError) return error
  if (typeof error === 'object' && error !== null) {
    const commandError = error as { code?: string; message?: string }
    return new TapedeckApiError(commandError.message ?? fallback, commandError.code)
  }
  return new TapedeckApiError(typeof error === 'string' ? error : fallback)
}

/** First page of YouTube video results for `query`. */
export async function searchYouTube(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const trimmed = query.trim()
  if (!trimmed) return []
  const fallback = 'Tapedeck could not search YouTube.'
  if (isDesktopApp()) {
    try {
      const results = await invoke<SearchResult[]>('search_youtube', { query: trimmed })
      if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError')
      return Array.isArray(results) ? results : []
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      throw toApiError(error, fallback)
    }
  }

  let response: Response
  try {
    response = await fetch(`${configuredApiBase}/api/youtube/search?q=${encodeURIComponent(trimmed)}`, { signal })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new TapedeckApiError('Tapedeck could not reach its server. Check that the API server is running.', 'SERVER_UNREACHABLE')
  }
  const body = (await response.json().catch(() => ({}))) as { results?: SearchResult[] } & ErrorBody
  if (!response.ok) throw new TapedeckApiError(body.error?.message ?? fallback, body.error?.code)
  return Array.isArray(body.results) ? body.results : []
}

/** YouTube's auto-generated Mix ("radio") for a video — about 25 songs
 *  YouTube considers similar, usually starting with the seed itself. */
export async function youtubeMix(videoId: string): Promise<SearchResult[]> {
  const fallback = 'Tapedeck could not load suggestions.'
  if (isDesktopApp()) {
    try {
      const results = await invoke<SearchResult[]>('youtube_mix', { videoId })
      return Array.isArray(results) ? results : []
    } catch (error) {
      throw toApiError(error, fallback)
    }
  }

  let response: Response
  try {
    response = await fetch(`${configuredApiBase}/api/youtube/mix?v=${encodeURIComponent(videoId)}`)
  } catch {
    throw new TapedeckApiError('Tapedeck could not reach its server. Check that the API server is running.', 'SERVER_UNREACHABLE')
  }
  const body = (await response.json().catch(() => ({}))) as { results?: SearchResult[] } & ErrorBody
  if (!response.ok) throw new TapedeckApiError(body.error?.message ?? fallback, body.error?.code)
  return Array.isArray(body.results) ? body.results : []
}
