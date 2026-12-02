import { MelodicComponent } from '@melodicdev/core'
import type { SearchResult } from '../../api/youtube'
import type { Playlist, Track } from '../../data/mockPlaylist'
import { extractYouTubeVideoId } from '../../lib/validation'
import {
  addSuggestion,
  addVideoToMixtape,
  changeSource,
  convertSourceToMixtape,
  dismissSuggestion,
  hideSourceTrack,
  loadSuggestions,
  previewSearchResult,
  reorderMixtapeTrack,
  searchVideos,
  toggleMixtapeTrack,
  unhideSourceTrack,
} from '../../store/actions'
import {
  currentIndex,
  externalVideo,
  externalVideoLoading,
  failedVideoIds,
  mode,
  moveTrack,
  pickerTrack,
  playing,
  returnToQueue,
  selectTrack,
  shortcutsOpen,
  track,
  unavailable,
} from '../../store/player'
import {
  activePlaylist,
  activeSource,
  authAction,
  authStatus,
  hiddenTracks,
  playingMixtapeId,
  suggestions,
  suggestionsError,
  suggestionsMixtapeId,
  suggestionsStatus,
} from '../../store/state'
import { playerScreenTemplate } from './player-screen.template'
import { playerScreenStyles } from './player-screen.styles'

/**
 * td-player-screen — the main playback workspace: queue panel with the
 * source switcher and track list, the video/audio stage, and the playback
 * bar. Modals (mixtape picker, shortcuts) render on top when open.
 */
@MelodicComponent({
  selector: 'td-player-screen',
  template: playerScreenTemplate,
  styles: playerScreenStyles,
})
export class PlayerScreenComponent {
  public elementRef!: HTMLElement

  public activePlaylist = activePlaylist
  public activeSource = activeSource
  public playingMixtapeId = playingMixtapeId
  public authStatus = authStatus
  public authAction = authAction
  public currentIndex = currentIndex
  public playing = playing
  public failedVideoIds = failedVideoIds
  public mode = mode
  public externalVideo = externalVideo
  public externalVideoLoading = externalVideoLoading
  public shortcutsOpen = shortcutsOpen
  public pickerTrack = pickerTrack
  public track = track
  public unavailable = unavailable
  public hiddenTracks = hiddenTracks
  public suggestions = suggestions
  public suggestionsStatus = suggestionsStatus
  public suggestionsError = suggestionsError
  public suggestionsMixtapeId = suggestionsMixtapeId

  /** Suggestions being added right now (resolving on YouTube), and the last add failure. */
  public addingSuggestionIds = new Set<string>()
  public suggestionAddError = ''

  /** Whether the "Hidden" section at the bottom of the queue is expanded. */
  public showHidden = false

  /** "Add a video" form state while a mixtape is playing. The one field
   *  takes either a video link (added directly) or free text (searched). */
  public addUrl = ''
  public addError = ''
  public adding = false

  // CSS :hover never re-evaluates on scroll, only on actual pointer
  // movement — scrolling a row under a stationary cursor leaves it (or the
  // row you scrolled away from) stuck showing its hover-only action button.
  // Tracking hover in JS and clearing it explicitly on scroll fixes that.
  public hoveredIndex: number | null = null
  /** Row being dragged to reorder, and the gap it would drop into
   *  (0 = above the first row, tracks.length = below the last). */
  public dragIndex: number | null = null
  public dragGap: number | null = null

  private _lastScrolledIndex = -1
  private _lastScrolledPlaylist: unknown = null

  /** Keep the queue following the active song automatically. */
  public onRender(): void {
    const index = this.currentIndex()
    const playlist = this.activePlaylist()
    if (index === this._lastScrolledIndex && playlist === this._lastScrolledPlaylist) return
    this._lastScrolledIndex = index
    this._lastScrolledPlaylist = playlist
    this.scrollToCurrent()
  }

  /** Centers the current track's row in the queue list. Scrolls only the
   *  list itself so the rest of the layout never jumps. */
  public scrollToCurrent(behavior: ScrollBehavior = 'smooth'): void {
    const list = this.elementRef.shadowRoot?.querySelector<HTMLOListElement>('.track-list')
    if (!list || typeof list.scrollTo !== 'function') return
    const row = list.querySelector('[aria-current="true"]')?.closest('li')
    if (!row) return
    const listRect = list.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    const delta = rowRect.top - listRect.top - (list.clientHeight - rowRect.height) / 2
    list.scrollTo({ top: list.scrollTop + delta, behavior })
  }

  public selectTrack(index: number): void {
    selectTrack(index)
  }

  public next(): void {
    moveTrack(1)
  }

  public returnToQueue(): void {
    returnToQueue()
  }

  public setMode(value: 'video' | 'audio'): void {
    this.mode.set(value)
  }

  public backToLibrary(): void {
    changeSource()
  }

  public openShortcuts(): void {
    this.shortcutsOpen.set(true)
  }

  public pickTrack(track: Track): void {
    this.pickerTrack.set(track)
  }

  public removeFromMixtape(track: Track): void {
    const mixtapeId = this.playingMixtapeId()
    if (mixtapeId) toggleMixtapeTrack(mixtapeId, track)
  }

  public hideTrack(track: Track): void {
    hideSourceTrack(track.id)
  }

  public unhideTrack(track: Track): void {
    unhideSourceTrack(track.id)
  }

  public isSingleVideoSource(playlist: Playlist): boolean {
    return !this.playingMixtapeId() && /video/i.test(playlist.kind)
  }

  public convertToMixtape(): void {
    const sourceUrl = this.activePlaylist()?.sourceUrl
    if (!sourceUrl) return
    this.addUrl = ''
    this.addError = ''
    convertSourceToMixtape(sourceUrl)
  }

  public onAddUrlInput(event: Event): void {
    this.addUrl = (event.target as HTMLInputElement).value
    this.addError = ''
  }

  /** Whether the current field text is a video link (add) or a query (search). */
  public addInputIsLink(): boolean {
    return extractYouTubeVideoId(this.addUrl) !== null
  }

  public submitAddVideo(event: Event): void {
    event.preventDefault()
    const mixtapeId = this.playingMixtapeId()
    const value = this.addUrl.trim()
    if (!mixtapeId || !value || this.adding) return
    if (!this.addInputIsLink()) {
      // Free text: open the full search results screen over the player.
      this.addUrl = ''
      this.addError = ''
      void searchVideos(value)
      return
    }
    this.adding = true
    this.addError = ''
    addVideoToMixtape(mixtapeId, value)
      .then(() => {
        this.addUrl = ''
      })
      .catch((caught: unknown) => {
        this.addError = caught instanceof Error ? caught.message : 'Tapedeck could not add that video.'
      })
      .finally(() => {
        this.adding = false
      })
  }

  /** Opens the mixtape picker for whatever is on the stage (queue track,
   *  inline preview, or an unsaved previewed video). */
  public pickCurrentTrack(): void {
    const current = this.track()
    if (current && !current.unavailable) this.pickTrack(current)
  }

  /** The stage's "Add to mixtape" shortcut: for inline previews and for a
   *  previewed single video that isn't saved anywhere yet. */
  public showStageAdd(): boolean {
    if (this.unavailable()) return false
    if (this.externalVideo()) return true
    return !this.playingMixtapeId() && !this.activeSource()
  }

  /** Whether the suggestions on screen belong to the playing mixtape. */
  public showingSuggestions(): boolean {
    const mixtapeId = this.playingMixtapeId()
    return Boolean(mixtapeId) && this.suggestionsMixtapeId() === mixtapeId
  }

  public suggest(): void {
    this.suggestionAddError = ''
    void loadSuggestions()
  }

  public previewSuggestion(result: SearchResult): void {
    previewSearchResult(result)
  }

  public dismissSuggestion(result: SearchResult): void {
    dismissSuggestion(result.id)
  }

  public addSuggestion(result: SearchResult): void {
    if (this.addingSuggestionIds.has(result.id)) return
    this.addingSuggestionIds = new Set(this.addingSuggestionIds).add(result.id)
    this.suggestionAddError = ''
    addSuggestion(result)
      .catch((caught: unknown) => {
        this.suggestionAddError = caught instanceof Error ? caught.message : 'Tapedeck could not add that video.'
      })
      .finally(() => {
        const next = new Set(this.addingSuggestionIds)
        next.delete(result.id)
        this.addingSuggestionIds = next
      })
  }

  public toggleHidden(): void {
    this.showHidden = !this.showHidden
  }

  public clearHover(): void {
    this.hoveredIndex = null
  }

  // Reordering uses pointer events on the grip rather than HTML5 drag and
  // drop: native DnD in WKWebView/WebView2 only starts from some elements
  // (never the row's <button>), only drops onto exact targets, and fights
  // Tauri's own file-drop handling. Pointer capture keeps every move and the
  // release coming to the grip wherever the cursor goes.

  /** Starts a reorder drag from a row's grip. */
  public startDrag(event: PointerEvent, index: number): void {
    if (!this.playingMixtapeId() || event.button !== 0) return
    event.preventDefault()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    this.dragIndex = index
    this.dragGap = index
  }

  /** Tracks which gap between rows the dragged song would land in, and
   *  scrolls the queue when the pointer nears its top or bottom edge. */
  public moveDrag(event: PointerEvent): void {
    if (this.dragIndex === null) return
    const list = this.elementRef.shadowRoot?.querySelector<HTMLOListElement>('.track-list')
    if (!list) return
    const listRect = list.getBoundingClientRect()
    const edge = 36
    if (event.clientY < listRect.top + edge) list.scrollTop -= 12
    else if (event.clientY > listRect.bottom - edge) list.scrollTop += 12

    const rows = list.querySelectorAll<HTMLElement>(':scope > li[data-index]')
    let gap = rows.length
    for (const row of rows) {
      const rect = row.getBoundingClientRect()
      if (event.clientY < rect.top + rect.height / 2) {
        gap = Number(row.dataset.index)
        break
      }
    }
    if (gap !== this.dragGap) this.dragGap = gap
  }

  /** Finishes the drag: moves the song into the chosen gap on release. */
  public endDrag(event: PointerEvent, commit: boolean): void {
    if (this.dragIndex === null) return
    const target = event.currentTarget as HTMLElement | null
    if (target?.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId)
    const from = this.dragIndex
    const gap = this.dragGap
    this.dragIndex = null
    this.dragGap = null
    const mixtapeId = this.playingMixtapeId()
    if (!commit || !mixtapeId || gap === null) return
    // Removing the song first shifts every later gap up by one.
    const to = gap > from ? gap - 1 : gap
    if (to !== from) reorderMixtapeTrack(mixtapeId, from, to)
  }
}

