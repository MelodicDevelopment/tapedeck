import { SignalEffect } from '@melodicdev/core'
import { listen } from '@tauri-apps/api/event'
import {
  DesktopCommandError,
  getGoogleAuthStatus,
  grantYouTubeAccess,
  signInWithGoogle,
  signOutGoogle,
} from '../api/auth'
import { exportLibrary, loadLibrary, saveLibrary } from '../api/library'
import { onMediaControl, updateMediaMetadata, updateMediaPlayback } from '../api/media'
import { syncLibrary } from '../api/sync'
import { restartToUpdate as installStagedUpdate, stageUpdate } from '../api/updates'
import { openExternal } from '../api/shell'
import {
  resolveVideo,
  resolveYouTubeSource,
  searchYouTube,
  TapedeckApiError,
  youtubeMix,
  type SearchResult,
} from '../api/youtube'
import { createYouTubePlaylist, type YouTubePrivacy } from '../api/youtubeExport'
import { thumbnailUrl, type Playlist, type Track } from '../data/mockPlaylist'
import {
  addMixtapeTracks,
  convertSourceToMixtape as libConvertSourceToMixtape,
  createMixtape as libCreateMixtape,
  deleteMixtape as libDeleteMixtape,
  mergeLibrary,
  mixtapeHasTrack,
  normalizeLibrary,
  recordPlaybackProgress,
  removeSource,
  renameMixtape as libRenameMixtape,
  reorderMixtapeTrack as libReorderMixtapeTrack,
  setSourceTrackHidden,
  toggleMixtapeTrack as libToggleMixtapeTrack,
  touchLastPlayed,
  upsertSource,
  type Library,
  type PlaybackTarget,
} from '../lib/library'
import { pickSeeds, pickSuggestions, SEEDS_PER_ROUND, SUGGESTION_BATCH } from '../lib/suggestions'
import { checkEmbeddable } from '../ui/embedCheck'
import { extractYouTubeVideoId, looksLikeUrl, validateYouTubeSource, videoWatchUrl } from '../lib/validation'
import { classifyYouTubeLink, exportableVideoIds } from '../lib/youtubeLinks'
import { toggleVideoFullscreen, wireWindowFullscreen } from '../ui/fullscreen'
import * as player from './player'
import {
  activePlaylist,
  authAction,
  authStatus,
  confirmDeleteMixtape,
  desktop,
  error,
  hasPlayer,
  library,
  libraryLoaded,
  playingMixtapeId,
  playlist,
  searchError,
  searchQuery,
  searchResults,
  searchStatus,
  syncDevices,
  syncError,
  stagedUpdate,
  suggestions,
  suggestionsError,
  suggestionsMixtapeId,
  suggestionsStatus,
  syncStatus,
  updateDismissed,
  youtubeExport,
  type YouTubeExport,
  url,
  view,
} from './state'

let requestController: AbortController | null = null

/** The active playlist's identity — React's key={sourceUrl}. Playback state is
 *  fully re-initialized only when this changes. */
let activeKey: string | undefined

/** A library change caused by a sync completing (or the initial disk load)
 *  shouldn't itself schedule another sync — only genuine local edits should. */
let suppressSyncTrigger = false

function commitLibrary(next: Library): void {
  library.set(next)
  saveLibrary(next)
}

/** For async flows where the library may have changed since the work started;
 *  applies the change to whatever the current library is. */
function mutateLibrary(update: (current: Library) => Library): void {
  const next = update(library())
  library.set(next)
  saveLibrary(next)
}

/** Persists the current queue position — the periodic checkpoint, and the
 *  flush the React build did on PlayerScreen unmount. Reads the *current*
 *  signals, so call it before switching away from a source. */
function recordProgress(): void {
  const trackId = player.queueTrackId()
  if (!trackId) return
  const mixtapeId = playingMixtapeId()
  const target: PlaybackTarget = mixtapeId
    ? { type: 'mixtape', id: mixtapeId }
    : { type: 'source', url: playlist()?.sourceUrl ?? '' }
  if (target.type === 'source' && !target.url) return
  mutateLibrary((current) => recordPlaybackProgress(current, target, trackId, player.elapsedNow))
}

/** The React build flushed progress when PlayerScreen unmounted, while its
 *  refs still pointed at the outgoing source. Call this BEFORE mutating
 *  playlist/playingMixtapeId so the position lands on the right target. */
function flushProgressForCurrent(): void {
  if (hasPlayer()) recordProgress()
}

/** Switches the active playlist "key", resetting playback for the incoming
 *  source (React's remount-on-key). Progress for the outgoing source must
 *  already have been flushed via flushProgressForCurrent(). */
function activate(key: string, resumeTrackId?: string, resumePositionSecs?: number): void {
  if (key === activeKey) {
    return
  }
  activeKey = key
  player.initPlayback(resumeTrackId, resumePositionSecs)
}

function stopPlayback(): void {
  activeKey = undefined
  playlist.set(null)
  playingMixtapeId.set(null)
  view.set('welcome')
}

export function setUrl(value: string): void {
  url.set(value)
  error.set('')
}

export function dismissUpdate(): void {
  updateDismissed.set(true)
}

export function restartToUpdate(): void {
  installStagedUpdate().catch(() => {
    error.set('Tapedeck could not install the update. Quit and reopen to try again.')
  })
}

export function closeOverlay(): void {
  view.set('loaded')
}

export function changeSource(): void {
  view.set('welcome')
}

export async function signIn(): Promise<void> {
  error.set('')
  authAction.set('sign-in')
  try {
    authStatus.set(await signInWithGoogle())
  } catch (authError) {
    error.set(
      authError instanceof DesktopCommandError
        ? authError.message
        : 'Tapedeck could not complete Google sign-in.',
    )
  } finally {
    authAction.set(null)
  }
}

export async function signOut(): Promise<void> {
  requestController?.abort()
  error.set('')
  authAction.set('sign-out')
  try {
    const status = await signOutGoogle()
    flushProgressForCurrent()
    authStatus.set(status)
    stopPlayback()
  } catch (authError) {
    error.set(
      authError instanceof DesktopCommandError
        ? authError.message
        : 'Tapedeck could not sign out of Google.',
    )
  } finally {
    authAction.set(null)
  }
}

/** The welcome field accepts either a link (loaded as a source) or free
 *  text (searched on YouTube). */
export function submitSourceOrSearch(value: string): void {
  const trimmed = value.trim()
  if (!trimmed || looksLikeUrl(trimmed)) {
    void handleLoad(trimmed || undefined)
    return
  }
  void searchVideos(trimmed)
}

let searchController: AbortController | null = null

/** Runs a YouTube search and shows the results screen (over the player when
 *  one is active). */
export async function searchVideos(query: string): Promise<void> {
  const trimmed = query.trim()
  if (!trimmed) return
  if (desktop && !authStatus()?.authenticated) {
    error.set('Sign in with Google before searching YouTube.')
    return
  }
  searchController?.abort()
  const controller = new AbortController()
  searchController = controller
  error.set('')
  searchQuery.set(trimmed)
  searchStatus.set('loading')
  searchError.set('')
  view.set('welcome')
  try {
    const results = await searchYouTube(trimmed, controller.signal)
    if (controller.signal.aborted) return
    searchResults.set(results)
    searchStatus.set('idle')
  } catch (searchFailure) {
    if (controller.signal.aborted) return
    searchStatus.set('error')
    searchError.set(
      searchFailure instanceof TapedeckApiError ? searchFailure.message : 'Tapedeck could not search YouTube.',
    )
  } finally {
    if (searchController === controller) searchController = null
  }
}

export function clearSearch(): void {
  searchController?.abort()
  searchController = null
  searchQuery.set('')
  searchResults.set(null)
  searchStatus.set('idle')
  searchError.set('')
}

export function searchResultToTrack(result: SearchResult): Track {
  return {
    id: result.id,
    title: result.title,
    artist: result.channel,
    duration: result.duration,
    ...(result.channelId ? { channelId: result.channelId } : {}),
  }
}

/**
 * Plays a search result right away. With a player active it takes over the
 * stage inline (the queue resumes via "Back to queue"); otherwise it becomes
 * a one-video playlist that is NOT saved to the library — "Turn into a
 * mixtape" or the track's add button save it if wanted.
 */
export function previewSearchResult(result: SearchResult): void {
  const track = searchResultToTrack(result)
  if (hasPlayer()) {
    player.saveQueueStateOnce()
    player.showExternalVideo(track)
    view.set('loaded')
    return
  }
  requestController?.abort()
  error.set('')
  const sourceUrl = videoWatchUrl(result.id)
  playlist.set({
    name: result.title,
    kind: 'YouTube video',
    description: '',
    thumbnail: result.thumbnail,
    sourceUrl,
    tracks: [track],
  })
  playingMixtapeId.set(null)
  view.set('loaded')
  activate(sourceUrl)
}

export async function handleLoad(requestedUrl?: string): Promise<void> {
  const targetUrl = (requestedUrl ?? url()).trim()
  if (requestedUrl) url.set(requestedUrl)

  if (desktop && !authStatus()?.authenticated) {
    error.set('Sign in with Google before loading a YouTube video, channel, or playlist.')
    return
  }
  const validationError = validateYouTubeSource(targetUrl)
  if (validationError) {
    error.set(validationError)
    return
  }

  error.set('')
  view.set('loading')
  requestController?.abort()
  const controller = new AbortController()
  requestController = controller

  try {
    const nextPlaylist = await resolveYouTubeSource(targetUrl, controller.signal)
    const previousQueueTrackId = player.queueTrackId()
    if (nextPlaylist.sourceUrl !== activeKey) flushProgressForCurrent()
    // Saved under the canonical URL so the library entry, the playlist's
    // sourceUrl, and the progress/hidden-track lookups all share one key.
    const savedUrl = nextPlaylist.sourceUrl || targetUrl
    mutateLibrary((current) => {
      let next = current
      const typed = targetUrl !== savedUrl ? current.sources.find((entry) => entry.url === targetUrl) : undefined
      if (typed) {
        // Migrate an entry saved under the URL as typed: carry its state over.
        next = removeSource(next, targetUrl)
        next = {
          ...next,
          sources: [
            { ...typed, url: savedUrl },
            ...next.sources.filter((entry) => entry.url !== savedUrl),
          ],
        }
      }
      return touchLastPlayed(
        upsertSource(next, {
          url: savedUrl,
          name: nextPlaylist.name,
          kind: nextPlaylist.kind,
          thumbnail: nextPlaylist.thumbnail || '',
          tracks: nextPlaylist.tracks,
        }),
        { type: 'source', url: savedUrl },
      )
    })
    playlist.set(nextPlaylist)
    playingMixtapeId.set(null)
    view.set('loaded')
    if (nextPlaylist.sourceUrl === activeKey) {
      player.syncWithPlaylist(previousQueueTrackId)
    } else {
      const saved = library().sources.find((entry) => entry.url === nextPlaylist.sourceUrl)
      activate(nextPlaylist.sourceUrl, saved?.lastTrackId, saved?.lastPositionSecs)
    }
  } catch (loadError) {
    if (loadError instanceof DOMException && loadError.name === 'AbortError') return
    error.set(
      loadError instanceof TapedeckApiError
        ? loadError.message
        : 'Tapedeck could not load that source.',
    )
    view.set('welcome')
  }
}

/**
 * Opens an already-saved source instantly from its cached track list (no
 * loading state), then silently re-resolves from YouTube in the background
 * and swaps in the fresh result when it lands. Falls back to a normal
 * (spinner-shown) load for a source saved before caching existed, or any
 * URL that isn't saved yet.
 */
export function openSavedSource(sourceUrl: string): void {
  const saved = library().sources.find((entry) => entry.url === sourceUrl)
  if (!saved || saved.tracks.length === 0) {
    void handleLoad(sourceUrl)
    return
  }

  requestController?.abort()
  error.set('')
  url.set(sourceUrl)
  const previousQueueTrackId = player.queueTrackId()
  if (sourceUrl !== activeKey) flushProgressForCurrent()
  playlist.set({
    name: saved.name,
    kind: saved.kind,
    description: '',
    thumbnail: saved.thumbnail,
    sourceUrl: saved.url,
    tracks: saved.tracks,
  })
  playingMixtapeId.set(null)
  view.set('loaded')
  mutateLibrary((current) => touchLastPlayed(current, { type: 'source', url: sourceUrl }))
  if (sourceUrl === activeKey) {
    player.syncWithPlaylist(previousQueueTrackId)
  } else {
    activate(sourceUrl, saved.lastTrackId, saved.lastPositionSecs)
  }

  const controller = new AbortController()
  requestController = controller
  resolveYouTubeSource(sourceUrl, controller.signal)
    .then((fresh) => {
      if (playlist()?.sourceUrl === sourceUrl) {
        const queueTrackId = player.queueTrackId()
        playlist.set(fresh)
        player.syncWithPlaylist(queueTrackId)
      }
      mutateLibrary((current) =>
        upsertSource(current, {
          url: sourceUrl,
          name: fresh.name,
          kind: fresh.kind,
          thumbnail: fresh.thumbnail || '',
          tracks: fresh.tracks,
        }),
      )
    })
    .catch(() => {
      // Cached data is already showing and playable — a failed background
      // refresh (offline, revoked auth, etc.) isn't worth surfacing.
    })
}

export function playMixtape(mixtapeId: string): void {
  const mixtape = library().mixtapes.find((entry) => entry.id === mixtapeId)
  if (!mixtape || mixtape.tracks.length === 0) return
  requestController?.abort()
  error.set('')
  const previousQueueTrackId = player.queueTrackId()
  const key = `tapedeck://mixtape/${mixtapeId}`
  if (key !== activeKey) flushProgressForCurrent()
  playlist.set(null)
  playingMixtapeId.set(mixtapeId)
  view.set('loaded')
  mutateLibrary((current) => touchLastPlayed(current, { type: 'mixtape', id: mixtapeId }))
  if (key === activeKey) {
    player.syncWithPlaylist(previousQueueTrackId)
  } else {
    activate(key, mixtape.lastTrackId, mixtape.lastPositionSecs)
  }
}

export function renameMixtape(mixtapeId: string, name: string): void {
  const current = library()
  const next = libRenameMixtape(current, mixtapeId, name)
  if (next !== current) commitLibrary(next)
}

/** Bumped whenever a "Save to YouTube" attempt starts or is called off, so
 *  an attempt still waiting on Google can tell it has been superseded. */
let exportRun = 0

/** Opens the "Save to YouTube" dialog for a mixtape. Nothing is sent to
 *  YouTube until the user confirms there. */
export function openYouTubeExport(mixtapeId: string): void {
  const mixtape = library().mixtapes.find((entry) => entry.id === mixtapeId)
  if (!mixtape) return
  const videoIds = exportableVideoIds(mixtape.tracks)
  if (videoIds.length === 0) return
  exportRun += 1
  // Unlisted by default: shareable by link without being published.
  youtubeExport.set({ name: mixtape.name, videoIds, privacy: 'unlisted', phase: 'confirm', done: 0 })
}

export function setYouTubeExportPrivacy(privacy: YouTubePrivacy): void {
  const current = youtubeExport()
  if (current?.phase === 'confirm' || current?.phase === 'error') youtubeExport.set({ ...current, privacy })
}

/** Closes the dialog. Closing while Google's permission page is open calls
 *  the export off. Ignored while YouTube is taking the videos: that can't be
 *  cancelled, and its outcome needs somewhere to land. */
export function closeYouTubeExport(): void {
  if (youtubeExport()?.phase === 'saving') return
  exportRun += 1
  youtubeExport.set(null)
}

/**
 * Creates the playlist on the user's YouTube account. The permission to do
 * that is asked for here, the first time it is needed, never at sign-in.
 */
export async function confirmYouTubeExport(): Promise<void> {
  const pending = youtubeExport()
  if (!pending || (pending.phase !== 'confirm' && pending.phase !== 'error')) return
  exportRun += 1
  const run = exportRun
  // False once the dialog was closed (or reopened) under this attempt.
  const live = (): boolean => run === exportRun && youtubeExport() !== null
  const update = (patch: Partial<YouTubeExport>): void => {
    const current = youtubeExport()
    if (live() && current) youtubeExport.set({ ...current, ...patch })
  }
  const authorize = async (): Promise<void> => {
    update({ phase: 'authorizing', error: undefined })
    // The login is real even if the dialog was closed meanwhile.
    authStatus.set(await grantYouTubeAccess())
  }
  const save = async (): Promise<void> => {
    // Closed while Google's page was open: don't create anything.
    if (!live()) return
    update({ phase: 'saving', done: 0, error: undefined })
    const result = await createYouTubePlaylist(pending.name, pending.videoIds, pending.privacy, (done) =>
      update({ done }),
    )
    update({ phase: 'done', result })
  }
  try {
    const status = authStatus()
    if (!status?.authenticated || !status.youtubeAccess) await authorize()
    try {
      await save()
    } catch (saveError) {
      // The permission can be withdrawn from Google's side between launches.
      const lostAccess =
        saveError instanceof DesktopCommandError &&
        (saveError.code === 'YOUTUBE_ACCESS_REQUIRED' || saveError.code === 'AUTH_REQUIRED')
      if (!lostAccess) throw saveError
      await authorize()
      await save()
    }
  } catch (exportError) {
    update({
      phase: 'error',
      error:
        exportError instanceof DesktopCommandError
          ? exportError.message
          : 'Tapedeck could not save this mixtape to YouTube.',
    })
  }
}

/** Opens the playlist the export just created, in the user's browser. */
export function openExportedPlaylist(): void {
  const url = youtubeExport()?.result?.url
  if (url) openExternal(url).catch(() => {})
}

export function requestDeleteMixtape(mixtapeId: string): void {
  const mixtape = library().mixtapes.find((entry) => entry.id === mixtapeId)
  if (!mixtape) return
  confirmDeleteMixtape.set(mixtape)
}

export function cancelDeleteMixtape(): void {
  confirmDeleteMixtape.set(null)
}

export function confirmDeleteMixtapeNow(): void {
  const mixtape = confirmDeleteMixtape()
  if (!mixtape) return
  commitLibrary(libDeleteMixtape(library(), mixtape.id))
  if (playingMixtapeId() === mixtape.id) {
    stopPlayback()
  }
  confirmDeleteMixtape.set(null)
}

export function toggleMixtapeTrack(mixtapeId: string, track: Track): void {
  const previousQueueTrackId = player.queueTrackId()
  const next = libToggleMixtapeTrack(library(), mixtapeId, track)
  commitLibrary(next)
  const playingId = playingMixtapeId()
  const playing = next.mixtapes.find((entry) => entry.id === playingId)
  if (playingId && (!playing || playing.tracks.length === 0)) {
    stopPlayback()
    return
  }
  if (playingId === mixtapeId) {
    player.syncWithPlaylist(previousQueueTrackId)
  }
}

export function reorderMixtapeTrack(mixtapeId: string, fromIndex: number, toIndex: number): void {
  const previousQueueTrackId = player.queueTrackId()
  commitLibrary(libReorderMixtapeTrack(library(), mixtapeId, fromIndex, toIndex))
  if (playingMixtapeId() === mixtapeId) {
    player.syncWithPlaylist(previousQueueTrackId)
  }
}

/** Hide a video from the loaded source's queue; playback moves on if it was current. */
export function hideSourceTrack(trackId: string): void {
  setTrackHidden(trackId, true)
}

export function unhideSourceTrack(trackId: string): void {
  setTrackHidden(trackId, false)
}

function setTrackHidden(trackId: string, hidden: boolean): void {
  const sourceUrl = playlist()?.sourceUrl
  if (!sourceUrl || playingMixtapeId()) return
  const previousQueueTrackId = player.queueTrackId()
  // Never hide the last visible video — there'd be nothing left to play.
  if (hidden && (activePlaylist()?.tracks.length ?? 0) <= 1) return
  commitLibrary(setSourceTrackHidden(library(), sourceUrl, trackId, hidden))
  player.syncWithPlaylist(previousQueueTrackId)
}

export function createMixtape(name: string, track: Track): void {
  commitLibrary(libCreateMixtape(library(), name, track))
}

/**
 * Turn a saved source (a single video, typically) into a mixtape of the same
 * name and drop the source. If that source is what's playing, playback
 * carries straight on as the new mixtape without restarting the track.
 */
export function convertSourceToMixtape(sourceUrl: string): string | null {
  const current = playlist()
  const wasPlaying = !playingMixtapeId() && current?.sourceUrl === sourceUrl
  if (wasPlaying) flushProgressForCurrent()
  let converted = libConvertSourceToMixtape(library(), sourceUrl)
  if (!converted && wasPlaying && current) {
    // A previewed video plays without being saved as a source; build the
    // mixtape straight from what's on screen.
    const [first, ...rest] = current.tracks.filter((track) => !track.unavailable)
    if (!first) return null
    const known = new Set(library().mixtapes.map((mixtape) => mixtape.id))
    let next = libCreateMixtape(library(), current.name, first)
    const mixtape = next.mixtapes.find((entry) => !known.has(entry.id))
    if (!mixtape) return null
    next = addMixtapeTracks(next, mixtape.id, rest)
    converted = { library: next, mixtape: next.mixtapes.find((entry) => entry.id === mixtape.id) ?? mixtape }
  }
  if (!converted) return null
  commitLibrary(converted.library)
  if (wasPlaying) {
    requestController?.abort()
    const previousQueueTrackId = player.queueTrackId()
    playlist.set(null)
    playingMixtapeId.set(converted.mixtape.id)
    // Same tracks, same position — just re-key the queue onto the mixtape
    // instead of resetting playback as a fresh load would.
    activeKey = `tapedeck://mixtape/${converted.mixtape.id}`
    player.syncWithPlaylist(previousQueueTrackId)
    mutateLibrary((current) => touchLastPlayed(current, { type: 'mixtape', id: converted.mixtape.id }))
  }
  return converted.mixtape.id
}

/**
 * Resolve a pasted YouTube video link and append it to a mixtape. Resolves
 * to the track that was added, or throws with a user-facing message.
 */
export async function addVideoToMixtape(mixtapeId: string, videoUrl: string): Promise<Track> {
  if (desktop && !authStatus()?.authenticated) {
    throw new Error('Sign in with Google before adding a YouTube video.')
  }
  const videoId = extractYouTubeVideoId(videoUrl)
  if (!videoId) {
    throw new Error("That doesn't look like a YouTube video link. Paste a single video URL.")
  }
  const mixtape = library().mixtapes.find((entry) => entry.id === mixtapeId)
  if (!mixtape) throw new Error('That mixtape no longer exists.')
  if (mixtapeHasTrack(mixtape, videoId)) throw new Error('That video is already in this mixtape.')

  let resolved: Playlist
  try {
    resolved = await resolveYouTubeSource(videoWatchUrl(videoId))
  } catch (loadError) {
    throw new Error(
      loadError instanceof TapedeckApiError ? loadError.message : 'Tapedeck could not load that video.',
    )
  }
  const track = resolved.tracks[0]
  if (!track) throw new Error('Tapedeck could not load that video.')

  const previousQueueTrackId = player.queueTrackId()
  mutateLibrary((current) => addMixtapeTracks(current, mixtapeId, [track]))
  if (playingMixtapeId() === mixtapeId) player.syncWithPlaylist(previousQueueTrackId)
  return track
}

/**
 * Session memory for suggestions: which songs have been offered (so "Get
 * more" never repeats one the user just passed on), which mixtape songs have
 * seeded a Mix, and the Mix results not yet shown. Deliberately not saved —
 * it resets on restart or when suggesting for a different mixtape.
 */
type SuggestionSession = {
  mixtapeId: string
  shownIds: Set<string>
  usedSeedIds: Set<string>
  pools: SearchResult[][]
  request: number
}
let suggestionSession: SuggestionSession | null = null
/** Mix fetches per press, so a mixtape whose suggestions are mostly blocked can't keep fetching. */
const MAX_SEED_ROUNDS = 3

/**
 * Shows the next batch of songs similar to the playing mixtape. Anything on
 * screen that wasn't added counts as passed on and won't come back this
 * session. Draws from Mixes already fetched first, then fetches Mixes for a
 * few more of the mixtape's songs if that isn't enough.
 */
export async function loadSuggestions(): Promise<void> {
  const mixtapeId = playingMixtapeId()
  if (!mixtapeId) return
  if (suggestionSession?.mixtapeId !== mixtapeId) {
    suggestionSession = { mixtapeId, shownIds: new Set(), usedSeedIds: new Set(), pools: [], request: 0 }
    suggestions.set([])
  }
  const session = suggestionSession
  const request = ++session.request
  for (const shown of suggestions()) session.shownIds.add(shown.id)
  suggestionsMixtapeId.set(mixtapeId)
  suggestionsError.set('')
  suggestionsStatus.set('loading')

  // Shown suggestions arrive one by one as they pass the playability check.
  suggestions.set([])
  const isCurrent = () => session === suggestionSession && request === session.request
  const accepted: SearchResult[] = []
  let lastError: unknown = null
  let seedRounds = 0
  while (accepted.length < SUGGESTION_BATCH) {
    const candidates = nextCandidates(session, SUGGESTION_BATCH - accepted.length, accepted)
    if (candidates.length === 0) {
      if (seedRounds >= MAX_SEED_ROUNDS) break
      seedRounds += 1
      const fetched = await fetchMoreMixes(session)
      if (!isCurrent()) return
      if (fetched.error) lastError = fetched.error
      if (!fetched.fetchedAny && !fetched.error) break
      continue
    }
    // Only offer videos that really play here: some owners block playback
    // outside youtube.com in ways only the embedded player itself reveals.
    // Hold this round's slots so a fast pass can't take a slow one's place.
    accepted.push(...candidates)
    await Promise.all(
      candidates.map(async (candidate) => {
        const playable = await checkEmbeddable(candidate.id)
        if (!isCurrent()) return
        if (playable) {
          suggestions.set([...suggestions(), candidate])
        } else {
          session.shownIds.add(candidate.id)
          accepted.splice(accepted.indexOf(candidate), 1)
        }
      }),
    )
    if (!isCurrent()) return
  }

  if (accepted.length > 0) {
    suggestionsStatus.set('idle')
    void prefetchSuggestions(session, request)
  } else if (lastError) {
    suggestionsStatus.set('error')
    suggestionsError.set(
      lastError instanceof TapedeckApiError ? lastError.message : 'Tapedeck could not load suggestions.',
    )
  } else {
    suggestionsStatus.set('exhausted')
  }
}

function suggestionTracks(session: SuggestionSession): Track[] {
  return library().mixtapes.find((entry) => entry.id === session.mixtapeId)?.tracks ?? []
}

function nextCandidates(session: SuggestionSession, limit: number, accepted: SearchResult[]): SearchResult[] {
  return pickSuggestions(session.pools, suggestionTracks(session), session.shownIds, limit, accepted)
}

/** Fetches YouTube Mixes for a few more of the mixtape's songs into the pool. */
async function fetchMoreMixes(session: SuggestionSession): Promise<{ fetchedAny: boolean; error: unknown }> {
  const seeds = pickSeeds(suggestionTracks(session), session.usedSeedIds, SEEDS_PER_ROUND)
  if (seeds.length === 0) return { fetchedAny: false, error: null }
  for (const seed of seeds) session.usedSeedIds.add(seed.id)
  const results = await Promise.allSettled(seeds.map((seed) => youtubeMix(seed.id)))
  let error: unknown = null
  for (const outcome of results) {
    if (outcome.status === 'fulfilled') session.pools.push(outcome.value)
    else error = outcome.reason
  }
  return { fetchedAny: results.some((outcome) => outcome.status === 'fulfilled'), error }
}

/**
 * Gets the next "Get more" ready while the user looks at this batch: picks
 * what it would offer (as if this batch were passed on) and checks those
 * videos now, so the press finds their answers already cached.
 */
async function prefetchSuggestions(session: SuggestionSession, request: number): Promise<void> {
  const isCurrent = () => session === suggestionSession && request === session.request
  const exclude = new Set([...session.shownIds, ...suggestions().map((entry) => entry.id)])
  const pick = () => pickSuggestions(session.pools, suggestionTracks(session), exclude, SUGGESTION_BATCH)
  let candidates = pick()
  if (candidates.length < SUGGESTION_BATCH) {
    try {
      await fetchMoreMixes(session)
    } catch {
      // Best effort; the real press will try again.
    }
    if (!isCurrent()) return
    candidates = pick()
  }
  for (const candidate of candidates) {
    if (!isCurrent()) return
    await checkEmbeddable(candidate.id)
  }
}

/** Passes on one suggestion: it leaves the list and won't be offered again this session. */
export function dismissSuggestion(videoId: string): void {
  suggestionSession?.shownIds.add(videoId)
  suggestions.set(suggestions().filter((entry) => entry.id !== videoId))
}

/** Adds a suggestion to the playing mixtape (resolved first, like a pasted link). */
export async function addSuggestion(result: SearchResult): Promise<void> {
  const mixtapeId = playingMixtapeId()
  if (!mixtapeId) return
  await addVideoToMixtape(mixtapeId, videoWatchUrl(result.id))
  suggestionSession?.shownIds.add(result.id)
  suggestions.set(suggestions().filter((entry) => entry.id !== result.id))
}

export function removeSavedSource(sourceUrl: string): void {
  commitLibrary(removeSource(library(), sourceUrl))
}

export function exportCurrentLibrary(): Promise<boolean> {
  return exportLibrary(library())
}

export function importLibrary(raw: unknown): void {
  commitLibrary(mergeLibrary(library(), normalizeLibrary(raw)))
}

let syncing = false
/** A sync was requested while one was in flight; run it once that finishes. */
let syncQueued = false

export function syncNow(): void {
  if (!desktop) return
  if (syncing) {
    syncQueued = true
    return
  }
  syncing = true
  syncStatus.set('syncing')
  syncError.set('')
  const snapshot = library()
  syncLibrary(snapshot)
    .then((result) => {
      const current = library()
      if (current === snapshot) {
        suppressSyncTrigger = true
        library.set(result.library)
        saveLibrary(result.library)
      } else {
        // The library changed during the round trip (a rename, a new track,
        // a resume checkpoint). The result was merged from the older
        // snapshot, so fold those local changes back in rather than
        // overwriting them; they win ties, and go up with the next sync.
        const merged = {
          ...mergeLibrary(result.library, current),
          playbackSettings: current.playbackSettings,
        }
        library.set(merged)
        saveLibrary(merged)
      }
      syncDevices.set(result.devices)
      syncStatus.set('synced')
    })
    .catch((caught: unknown) => {
      const message =
        caught instanceof Error ? caught.message : 'Tapedeck could not sync your library.'
      syncError.set(message)
      syncStatus.set(/reach|connection|offline/i.test(message) ? 'offline' : 'error')
    })
    .finally(() => {
      syncing = false
      if (syncQueued) {
        syncQueued = false
        syncNow()
      }
    })
}

/* ============================================================================
   Bootstrap: initial data loads, cross-cutting effects, OS integrations.
   Called once from main.ts.
   ============================================================================ */

export async function bootstrap(): Promise<void> {
  wireEffects()
  wireMediaIntegration()
  wireKeyboardShortcuts()
  wireWindowFullscreen()

  loadLibrary().then((stored) => {
    suppressSyncTrigger = true
    library.set(stored)
    libraryLoaded.set(true)
  })

  if (desktop) {
    getGoogleAuthStatus()
      .then((status) => authStatus.set(status))
      .catch((authError) => {
        authStatus.set({ configured: true, authenticated: false })
        error.set(
          authError instanceof DesktopCommandError
            ? authError.message
            : 'Tapedeck could not check Google sign-in.',
        )
      })

    // Silent auto-update: download in the background; the "Restart to
    // update" pill only appears once the new version is fully staged.
    stageUpdate()
      .then((update) => stagedUpdate.set(update))
      .catch(() => {})

    // Any YouTube video link that tried to open a new window — a related
    // video clicked inside the embedded player (its "More videos" overlay,
    // end screens), the player's own "Watch on YouTube" logo, or Tapedeck's
    // title link — reaches here via a Tauri event; see the `on_new_window`
    // hook in src-tauri/src/lib.rs. Related videos play inline; links to the
    // video already on screen open the real browser.
    void listen<string>('tapedeck://youtube-link', (event) => {
      const action = classifyYouTubeLink(event.payload, player.track()?.id)
      if (action.kind === 'open-external') {
        openExternal(action.url).catch(() => {})
        return
      }
      if (!hasPlayer()) return
      player.saveQueueStateOnce()
      player.externalVideoLoading.set(true)
      resolveVideo(action.videoId)
        .then((resolved) => player.showExternalVideo(resolved))
        .catch(() => {})
        .finally(() => player.externalVideoLoading.set(false))
    })
  }
}

/** Everything sync-worthy about a library except playback positions. */
function syncFingerprint(current: Library): string {
  return JSON.stringify([
    current.sources.map((source) => [source.url, source.savedAt, source.lastPlayedAt, source.hiddenTrackIds]),
    current.mixtapes.map((mixtape) => [mixtape.id, mixtape.updatedAt, mixtape.lastPlayedAt]),
    current.playbackSettings,
    current.deletedSourceUrls,
    current.deletedMixtapeIds,
  ])
}

function wireEffects(): void {
  // Debounced sync shortly after any local library change (new source,
  // mixtape edit, playback settings, resume position, ...).
  let syncTimer: ReturnType<typeof setTimeout> | undefined
  let sawFirstLibrary = false
  let lastSyncFingerprint = ''
  new SignalEffect(() => {
    const fingerprint = syncFingerprint(library())
    if (!desktop) return
    if (!sawFirstLibrary) {
      sawFirstLibrary = true
      lastSyncFingerprint = fingerprint
      return
    }
    if (suppressSyncTrigger) {
      suppressSyncTrigger = false
      lastSyncFingerprint = fingerprint
      return
    }
    // Resume-position checkpoints land every 15s while playing; they don't
    // warrant a round trip each time (the periodic sync and the next real
    // edit carry them). Only genuine edits schedule a sync.
    if (fingerprint === lastSyncFingerprint) return
    lastSyncFingerprint = fingerprint
    clearTimeout(syncTimer)
    syncTimer = setTimeout(() => {
      if (authStatus()?.authenticated) syncNow()
    }, 8000)
  }).run()

  // Sync once on launch, after the local library has actually loaded (never
  // sync a still-default/empty library up over real Drive data).
  let launchSynced = false
  new SignalEffect(() => {
    if (!desktop || launchSynced) return
    if (libraryLoaded() && authStatus()?.authenticated) {
      launchSynced = true
      syncNow()
    }
  }).run()

  // Periodic background sync so the library stays current without the user
  // having to remember to hit "Sync now".
  if (desktop) {
    setInterval(() => {
      if (authStatus()?.authenticated) syncNow()
    }, 5 * 60 * 1000)
  }

  // Debounced so dragging the volume slider doesn't write to disk on every
  // tick; shuffle/repeat toggle rarely enough that the same short delay is
  // unnoticeable there too.
  let settingsTimer: ReturnType<typeof setTimeout> | undefined
  new SignalEffect(() => {
    const settings = {
      shuffle: player.shuffle(),
      repeatMode: player.repeatMode(),
      volume: player.volume(),
    }
    if (!hasPlayer()) return
    clearTimeout(settingsTimer)
    settingsTimer = setTimeout(() => {
      mutateLibrary((current) => ({ ...current, playbackSettings: settings }))
    }, 400)
  }).run()

  // Checkpoints the resume position periodically (elapsed ticks every 500ms
  // while playing, so this can't be a debounce on elapsed itself) so
  // switching away or closing the app doesn't lose more than a few seconds.
  setInterval(() => {
    if (hasPlayer()) recordProgress()
  }, 15000)
}

type PublishedMetadata = { title: string; artist: string; coverUrl?: string; duration: number }

/** What the OS now-playing surface was last told, so unchanged track info
 *  is not sent again. */
let publishedMetadata: PublishedMetadata | null = null

function wireMediaIntegration(): void {
  onMediaControl((event) => {
    if (hasPlayer()) player.handleMediaControl(event)
  })

  // Publish track info to the OS now-playing surface whenever it changes.
  // The embedded player's reported duration is not steady from one 500ms
  // progress tick to the next, and every publish makes the desktop shell
  // download the artwork again and replace the OS's now-playing entry. So
  // skip a publish that would show the listener nothing new: same text and
  // artwork, and a duration within a second of the one already published.
  new SignalEffect(() => {
    const current = player.track()
    const duration = player.duration()
    if (!hasPlayer() || !current) return
    const next: PublishedMetadata = {
      title: current.title,
      artist: current.artist,
      coverUrl: current.unavailable ? undefined : thumbnailUrl(current.id),
      duration,
    }
    if (
      publishedMetadata &&
      publishedMetadata.title === next.title &&
      publishedMetadata.artist === next.artist &&
      publishedMetadata.coverUrl === next.coverUrl &&
      Math.abs(publishedMetadata.duration - next.duration) < 1
    ) {
      return
    }
    publishedMetadata = next
    updateMediaMetadata({
      title: next.title,
      artist: next.artist,
      coverUrl: next.coverUrl,
      durationSecs: duration > 0 ? duration : undefined,
    })
  }).run()

  // Publish play/pause state so media keys route to Tapedeck. Reads
  // elapsedNow (not the signal) to avoid re-running on every progress tick.
  new SignalEffect(() => {
    player.track()
    const playing = player.playing()
    const unavailable = player.unavailable()
    if (!hasPlayer()) return
    updateMediaPlayback(playing && !unavailable, player.elapsedNow)
  }).run()
}

function wireKeyboardShortcuts(): void {
  window.addEventListener('keydown', (event) => {
    if (!hasPlayer()) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    // composedPath so typing inside an input within a shadow root is seen —
    // event.target at the window is just the host element.
    const target = event.composedPath()[0] as HTMLElement | null
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return
    }
    if (event.key === ' ') {
      event.preventDefault()
      player.handleMediaControl({ action: 'toggle' })
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      player.adjustVolume(5)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      player.adjustVolume(-5)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      player.handleMediaControl({ action: 'next' })
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      player.handleMediaControl({ action: 'previous' })
    } else if (event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault()
      player.toggleShuffle()
    } else if (!event.shiftKey && event.key.toLowerCase() === 'f') {
      // Audio mode keeps the video frame collapsed; nothing to show there.
      if (player.mode() !== 'video') return
      event.preventDefault()
      toggleVideoFullscreen()
    } else if (event.key === '?') {
      event.preventDefault()
      player.shortcutsOpen.set(true)
    }
  })
}

/** Test-only: reset module-level flow state between test cases. */
export function resetActionState(): void {
  exportRun = 0
  requestController = null
  searchController = null
  activeKey = undefined
  suppressSyncTrigger = false
  syncing = false
  syncQueued = false
  suggestionSession = null
  publishedMetadata = null
}

// Re-exported so components have one import site for playlist context.
export { activePlaylist }
