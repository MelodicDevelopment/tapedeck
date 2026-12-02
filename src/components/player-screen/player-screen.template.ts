import { html, repeat, unsafeHTML, type TemplateResult } from '@melodicdev/core'
import type { SearchResult } from '../../api/youtube'
import { formatTime, thumbnailUrl, type Playlist, type Track } from '../../data/mockPlaylist'
import { creatorPageUrl, videoPageUrl } from '../../lib/youtubeLinks'
import { parseVolumeBadge } from '../../lib/trackTitle'
import { icon } from '../../ui/icons'
import type { PlayerScreenComponent } from './player-screen.component'

export function playerScreenTemplate(c: PlayerScreenComponent): TemplateResult {
  const playlist = c.activePlaylist()
  const track = c.track()
  if (!playlist || !track) return html``

  const unavailable = c.unavailable()
  const mode = c.mode()
  // Nothing to show in audio mode when the track can't play at all — fall
  // back to the video frame's own unavailable-state message.
  const showAudioMode = mode === 'audio' && !unavailable
  const watchUrl = videoPageUrl(track.id)
  const channelUrl = creatorPageUrl(track, playlist)

  return html`
    <main class="loaded-shell">
      <div class="player-workspace">
        <aside class="queue-panel" aria-label="Video queue">
          <td-source-switcher></td-source-switcher>
          ${queueTools(c, playlist)}

          <div class="queue-heading">
            <span>${unsafeHTML(icon('listMusic'))} Up next</span>
            <button
              type="button"
              class="queue-heading__jump"
              @click=${() => c.scrollToCurrent()}
              aria-label="Scroll to the current track"
              title="Scroll to the current track"
            >
              ${unsafeHTML(icon('target'))} ${playlist.tracks.length} tracks
            </button>
          </div>

          <ol class="track-list" aria-label="Tracks" @scroll=${() => c.clearHover()}>
            ${repeat(
              playlist.tracks,
              (item) => item.id,
              (item, index) => trackRow(c, item, index),
            )}
            ${hiddenSection(c)} ${suggestionsSection(c)}
          </ol>
        </aside>

        <section class="player-panel" aria-label="Now playing">
          <header class="player-header">
            <div class="player-header__left">
              <td-brand compact></td-brand>
              <button
                type="button"
                class="player-header__back"
                @click=${() => c.backToLibrary()}
                aria-label="Back to your library"
                title="Back to your library"
              >
                ${unsafeHTML(icon('arrowLeft'))} Library
              </button>
            </div>

            <div class="mode-toggle" role="group" aria-label="Playback mode">
              <button
                type="button"
                class=${mode === 'video' ? 'mode-toggle__option mode-toggle__option--active' : 'mode-toggle__option'}
                @click=${() => c.setMode('video')}
                aria-pressed=${mode === 'video' ? 'true' : 'false'}
              >
                ${unsafeHTML(icon('video'))} Video
              </button>
              <button
                type="button"
                class=${mode === 'audio' ? 'mode-toggle__option mode-toggle__option--active' : 'mode-toggle__option'}
                @click=${() => c.setMode('audio')}
                aria-pressed=${mode === 'audio' ? 'true' : 'false'}
              >
                ${unsafeHTML(icon('music'))} Audio
              </button>
            </div>

            <div class="player-header__right">
              <span class="youtube-source">
                ${unsafeHTML(icon('youtube'))}
                Streaming from YouTube
              </span>
              <button
                type="button"
                class="player-header__icon-button"
                @click=${() => c.openShortcuts()}
                aria-label="Keyboard shortcuts"
                title="Keyboard shortcuts"
              >
                ${unsafeHTML(icon('helpCircle'))}
              </button>
              <td-account-summary></td-account-summary>
            </div>
          </header>

          <div class="player-stage">
            ${showAudioMode ? audioMode(c, track, playlist, watchUrl, channelUrl, unavailable) : html``}

            <div
              class=${`video-frame${unavailable ? ' video-frame--unavailable' : ''}${showAudioMode ? ' video-frame--hidden' : ''}`}
            >
              ${unavailable
                ? html`
                    <div class="unavailable-state" role="status">
                      ${unsafeHTML(icon('circleOff'))}
                      <h2>This video is unavailable</h2>
                      <p>It may be private or removed on YouTube. You can skip it and keep listening.</p>
                      <button class="button button--primary button--small" @click=${() => c.next()}>
                        Skip to next
                      </button>
                    </div>
                  `
                : html`<td-youtube-player></td-youtube-player>`}
            </div>

            ${!showAudioMode ? trackDetails(c, track, playlist, watchUrl, channelUrl, unavailable) : html``}
          </div>
        </section>
      </div>

      <td-playback-bar></td-playback-bar>

      ${c.shortcutsOpen() ? html`<td-shortcuts-modal></td-shortcuts-modal>` : html``}
    </main>
  `
}

/** Mixtape editing affordances: search YouTube or paste a video link to
 *  append to the playing mixtape, or turn a single-video source into a
 *  mixtape so more videos can be added to it. */
function queueTools(c: PlayerScreenComponent, playlist: Playlist): TemplateResult {
  const mixtapeId = c.playingMixtapeId()
  if (mixtapeId) {
    const error = c.addError
    const isLink = c.addInputIsLink()
    const busy = c.adding
    const actionLabel = isLink ? 'Add video to this mixtape' : 'Search YouTube'
    return html`
      <form class="queue-tools" @submit=${(event: Event) => c.submitAddVideo(event)} novalidate>
        <div class="queue-tools__row">
          <input
            class=${error ? 'input input--small input--error' : 'input input--small'}
            .value=${c.addUrl}
            @input=${(event: Event) => c.onAddUrlInput(event)}
            placeholder="Search YouTube or paste a video link…"
            aria-label="Search YouTube or paste a video link to add to this mixtape"
            aria-invalid=${error ? 'true' : 'false'}
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            ?disabled=${c.adding}
          />
          <button
            type="submit"
            class="queue-tools__submit"
            ?disabled=${busy || !c.addUrl.trim()}
            aria-label=${actionLabel}
            title=${actionLabel}
          >
            ${busy
              ? unsafeHTML(icon('loaderCircle', { class: 'spin' }))
              : unsafeHTML(icon(isLink ? 'plus' : 'search'))}
          </button>
        </div>
        ${error
          ? html`<p class="queue-tools__error" role="alert">${unsafeHTML(icon('alertCircle'))} ${error}</p>`
          : html``}
      </form>
    `
  }
  if (!c.isSingleVideoSource(playlist)) return html``
  return html`
    <div class="queue-tools">
      <button type="button" class="queue-tools__convert" @click=${() => c.convertToMixtape()}>
        ${unsafeHTML(icon('cassetteTape'))}
        <span class="queue-tools__convert-copy">
          <strong>Turn into a mixtape</strong>
          <span>Then add more videos to it</span>
        </span>
      </button>
    </div>
  `
}

function trackRow(c: PlayerScreenComponent, item: Track, index: number): TemplateResult {
  const isCurrent = index === c.currentIndex()
  const isUnavailable = Boolean(item.unavailable || c.failedVideoIds().has(item.id))
  const activeMixtapeId = c.playingMixtapeId()
  const reorderable = Boolean(activeMixtapeId)
  const badge = parseVolumeBadge(item.title)
  const playing = c.playing()
  const dragging = reorderable && c.dragIndex !== null
  const gap = c.dragGap
  const lastIndex = c.activePlaylist()?.tracks.length ? c.activePlaylist()!.tracks.length - 1 : -1
  const itemClass = `track-item${c.hoveredIndex === index ? ' track-item--hovered' : ''}${
    dragging && c.dragIndex === index ? ' track-item--dragging' : ''
  }${dragging && gap === index ? ' track-item--drop-before' : ''}${
    dragging && index === lastIndex && gap === index + 1 ? ' track-item--drop-after' : ''
  }`
  return html`
    <li
      class=${itemClass}
      data-index=${index}
      @mouseenter=${() => (c.hoveredIndex = index)}
      @mouseleave=${() => {
        if (c.hoveredIndex === index) c.hoveredIndex = null
      }}
    >
      ${reorderable
        ? html`<span
            class="track-item__grip"
            title="Drag to reorder"
            @pointerdown=${(event: PointerEvent) => c.startDrag(event, index)}
            @pointermove=${(event: PointerEvent) => c.moveDrag(event)}
            @pointerup=${(event: PointerEvent) => c.endDrag(event, true)}
            @pointercancel=${(event: PointerEvent) => c.endDrag(event, false)}
            @lostpointercapture=${(event: PointerEvent) => c.endDrag(event, false)}
          >
            ${unsafeHTML(icon('gripVertical'))}
          </span>`
        : html``}
      <button
        class=${isCurrent ? 'track-row track-row--current' : 'track-row'}
        @click=${() => c.selectTrack(index)}
        aria-current=${isCurrent ? 'true' : undefined}
      >
        <span class="track-row__thumb">
          ${!item.unavailable ? html`<img src=${thumbnailUrl(item.id)} alt="" loading="lazy" />` : html``}
          ${isCurrent && !isUnavailable
            ? html`
                <span
                  class=${playing ? 'playing-bars playing-bars--active' : 'playing-bars'}
                  aria-label=${playing ? 'Currently playing' : 'Selected'}
                >
                  <i></i>
                  <i></i>
                  <i></i>
                </span>
              `
            : html``}
        </span>
        <span class="track-row__copy">
          <strong class=${isUnavailable ? 'muted' : ''}>
            ${badge
              ? html`<span
                  class=${isCurrent ? 'track-row__badge track-row__badge--current' : 'track-row__badge'}
                >
                  ${badge.badge}
                </span>`
              : html``}
            ${badge?.rest ?? item.title}
          </strong>
          <span>${isUnavailable ? 'Unavailable on YouTube' : item.artist}</span>
        </span>
        <time>${formatTime(item.duration)}</time>
      </button>
      ${activeMixtapeId
        ? // Removable even when unavailable: those are the ones worth clearing out.
          html`
            <button
              class="track-item__action"
              @click=${() => c.removeFromMixtape(item)}
              aria-label=${`Remove ${item.title} from this mixtape`}
              title="Remove from mixtape"
            >
              ${unsafeHTML(icon('x'))}
            </button>
          `
        : html`
            ${!isUnavailable
              ? html`
                  <button
                    class="track-item__action"
                    @click=${() => c.pickTrack(item)}
                    aria-label=${`Add ${item.title} to a mixtape`}
                    title="Add to mixtape"
                  >
                    ${unsafeHTML(icon('listPlus'))}
                  </button>
                `
              : html``}
            <button
              class="track-item__action"
              @click=${() => c.hideTrack(item)}
              aria-label=${`Hide ${item.title} from this source`}
              title="Hide from this source"
            >
              ${unsafeHTML(icon('eyeOff'))}
            </button>
          `}
    </li>
  `
}

/** Videos the user hid from this source: collapsed under the queue, each
 *  with an unhide button. Not part of the playing queue. */
function hiddenSection(c: PlayerScreenComponent): TemplateResult {
  const hidden = c.hiddenTracks()
  if (hidden.length === 0) return html``
  const open = c.showHidden
  return html`
    <li class="hidden-section">
      <button
        type="button"
        class="hidden-section__toggle"
        @click=${() => c.toggleHidden()}
        aria-expanded=${open ? 'true' : 'false'}
      >
        ${unsafeHTML(icon('eyeOff'))}
        <span>${hidden.length} hidden</span>
        ${unsafeHTML(icon('chevronDown', { class: open ? 'hidden-section__chevron hidden-section__chevron--open' : 'hidden-section__chevron' }))}
      </button>
      ${open
        ? html`
            <ul class="hidden-section__list" aria-label="Hidden videos">
              ${hidden.map(
                (item) => html`
                  <li class="track-item track-item--hidden">
                    <span class="track-row track-row--static">
                      <span class="track-row__thumb">
                        ${!item.unavailable ? html`<img src=${thumbnailUrl(item.id)} alt="" loading="lazy" />` : html``}
                      </span>
                      <span class="track-row__copy">
                        <strong class="muted">${item.title}</strong>
                        <span>${item.artist}</span>
                      </span>
                      <time>${formatTime(item.duration)}</time>
                    </span>
                    <button
                      class="track-item__action"
                      @click=${() => c.unhideTrack(item)}
                      aria-label=${`Unhide ${item.title}`}
                      title="Unhide"
                    >
                      ${unsafeHTML(icon('eye'))}
                    </button>
                  </li>
                `,
              )}
            </ul>
          `
        : html``}
    </li>
  `
}

/** "Suggest similar songs" under a mixtape's queue: YouTube Mix picks the
 *  user can preview, add, or pass on, and a button for another batch. */
function suggestionsSection(c: PlayerScreenComponent): TemplateResult {
  if (!c.playingMixtapeId()) return html``
  const showing = c.showingSuggestions()
  const status = showing ? c.suggestionsStatus() : 'idle'
  const items = showing ? c.suggestions() : []
  const loading = status === 'loading'
  const started = showing && (items.length > 0 || status !== 'idle')
  const buttonLabel = started ? 'Get more suggestions' : 'Suggest similar songs'
  return html`
    <li class="suggestions">
      ${started
        ? html`<p class="suggestions__heading">${unsafeHTML(icon('sparkles'))} Suggested for this mixtape</p>`
        : html``}
      ${items.length > 0
        ? html`
            <ul class="suggestions__list" aria-label="Suggested videos">
              ${items.map((item) => suggestionRow(c, item))}
            </ul>
          `
        : html``}
      ${status === 'error'
        ? html`<p class="suggestions__note suggestions__note--error" role="alert">
            ${unsafeHTML(icon('alertCircle'))} ${c.suggestionsError()}
          </p>`
        : html``}
      ${status === 'exhausted'
        ? html`<p class="suggestions__note">No new suggestions right now. Add a few more songs and try again.</p>`
        : html``}
      ${c.suggestionAddError
        ? html`<p class="suggestions__note suggestions__note--error" role="alert">
            ${unsafeHTML(icon('alertCircle'))} ${c.suggestionAddError}
          </p>`
        : html``}
      <button type="button" class="suggestions__more" @click=${() => c.suggest()} ?disabled=${loading}>
        ${loading
          ? unsafeHTML(icon('loaderCircle', { class: 'spin' }))
          : unsafeHTML(icon(started ? 'refreshCw' : 'sparkles'))}
        <span>${loading ? 'Finding songs…' : buttonLabel}</span>
      </button>
    </li>
  `
}

function suggestionRow(c: PlayerScreenComponent, item: SearchResult): TemplateResult {
  const adding = c.addingSuggestionIds.has(item.id)
  return html`
    <li class="track-item track-item--suggestion">
      <button
        class="track-row"
        @click=${() => c.previewSuggestion(item)}
        aria-label=${`Preview ${item.title}`}
        title="Preview"
      >
        <span class="track-row__thumb">
          <img src=${thumbnailUrl(item.id)} alt="" loading="lazy" />
        </span>
        <span class="track-row__copy">
          <strong>${item.title}</strong>
          <span>${item.channel}</span>
        </span>
        <time>${formatTime(item.duration)}</time>
      </button>
      <button
        class="track-item__action"
        @click=${() => c.addSuggestion(item)}
        ?disabled=${adding}
        aria-label=${`Add ${item.title} to this mixtape`}
        title="Add to mixtape"
      >
        ${unsafeHTML(adding ? icon('loaderCircle', { class: 'spin' }) : icon('plus'))}
      </button>
      <button
        class="track-item__action"
        @click=${() => c.dismissSuggestion(item)}
        aria-label=${`Skip ${item.title}`}
        title="Not this one"
      >
        ${unsafeHTML(icon('x'))}
      </button>
    </li>
  `
}

function nowPlayingLabel(c: PlayerScreenComponent): TemplateResult {
  const external = c.externalVideo()
  const current = c.track()
  const addButton = c.showStageAdd() && current
    ? html`
        <button
          type="button"
          class="track-details__add-to-mixtape"
          @click=${() => c.pickCurrentTrack()}
          aria-label=${`Add ${current.title} to a mixtape`}
        >
          ${unsafeHTML(icon('listPlus'))} Add to mixtape
        </button>
      `
    : html``
  if (external) {
    return html`
      <div class="track-details__external-actions">
        <button type="button" class="track-details__back-to-queue" @click=${() => c.returnToQueue()}>
          ${unsafeHTML(icon('arrowLeft'))} Back to queue
        </button>
        ${addButton}
      </div>
    `
  }
  return html`
    <div class="track-details__external-actions">
      <p class="track-details__label">
        NOW PLAYING
        ${c.externalVideoLoading()
          ? unsafeHTML(icon('loaderCircle', { class: 'track-details__loading spin' }))
          : html``}
      </p>
      ${addButton}
    </div>
  `
}

function audioMode(
  c: PlayerScreenComponent,
  track: Track,
  playlist: Playlist,
  watchUrl: string,
  channelUrl: string | null,
  unavailable: boolean,
): TemplateResult {
  const playing = c.playing()
  return html`
    <div class="audio-mode">
      <div class="audio-mode__art">
        <img src=${thumbnailUrl(track.id)} alt="" />
        <span
          class=${playing ? 'audio-mode__reel audio-mode__reel--spinning' : 'audio-mode__reel'}
          aria-hidden="true"
        >
          <span class="audio-mode__reel-ring"></span>
          <span class="audio-mode__reel-hub"></span>
        </span>
      </div>
      <div class="audio-mode__copy">
        ${nowPlayingLabel(c)}
        <h1>
          ${unavailable
            ? track.title
            : html`<a href=${watchUrl} target="_blank" rel="noreferrer">${track.title}</a>`}
        </h1>
        <p>
          ${channelUrl
            ? html`<a href=${channelUrl} target="_blank" rel="noreferrer">${track.artist}</a>`
            : track.artist}
          <span aria-hidden="true">·</span> ${formatTime(track.duration)}
        </p>
        <button type="button" class="audio-mode__show-video" @click=${() => c.setMode('video')}>
          <img src=${thumbnailUrl(track.id)} alt="" /> Show video
        </button>
      </div>
    </div>
  `
}

function trackDetails(
  c: PlayerScreenComponent,
  track: Track,
  playlist: Playlist,
  watchUrl: string,
  channelUrl: string | null,
  unavailable: boolean,
): TemplateResult {
  return html`
    <div class="track-details">
      <div>
        ${nowPlayingLabel(c)}
        <h1>
          ${unavailable
            ? track.title
            : html`<a href=${watchUrl} target="_blank" rel="noreferrer">${track.title}</a>`}
        </h1>
        <p class="track-details__meta">
          ${channelUrl
            ? html`<a href=${channelUrl} target="_blank" rel="noreferrer">${track.artist}</a>`
            : track.artist}
          <span aria-hidden="true">·</span> YouTube video
        </p>
      </div>
      <button type="button" class="track-details__jump" @click=${() => c.scrollToCurrent()}>
        Track ${c.currentIndex() + 1} of ${playlist.tracks.length}
      </button>
    </div>
  `
}
