// NOTE: plain .map() + keyed() instead of repeat() for these lists — repeat()
// crashes when nested inside conditionally-rendered sub-templates (candidate
// fix for the melodic repo). Rows are keyed so the 15s progress checkpoint
// (which rewrites the library) doesn't tear the list down and reload every
// thumbnail while the dropdown is open.
import { html, unsafeHTML, type TemplateResult } from '@melodicdev/core'
import { thumbnailUrl, type Playlist } from '../../data/mockPlaylist'
import { YOUTUBE_EXPORT_BATCH, type YouTubeExportLink } from '../../lib/youtubeLinks'
import { changeSource, openSavedSource, playMixtape } from '../../store/actions'
import { icon } from '../../ui/icons'
import { keyed } from '../../ui/keyed'
import type { SourceSwitcherComponent } from './source-switcher.component'

export function sourceSwitcherTemplate(c: SourceSwitcherComponent): TemplateResult {
  const playlist = c.activePlaylist()
  if (!playlist) return html``
  const art = html`
    <img
      class="source-card__art"
      src=${playlist.thumbnail || thumbnailUrl(playlist.tracks[0].id)}
      alt=""
    />
  `
  if (c.editing) {
    return html`
      <div class="source-card">
        <div class="source-card__head source-card__head--editing">
          ${art}
          <input
            class="input source-card__name-input"
            .value=${c.draftName}
            @input=${(event: Event) => (c.draftName = (event.target as HTMLInputElement).value)}
            @keydown=${(event: KeyboardEvent) => c.onRenameKeyDown(event)}
            @blur=${() => c.commitRename()}
            maxlength="80"
            aria-label="Mixtape name"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
          />
        </div>
      </div>
    `
  }
  const exportLinks = c.exportLinks()
  // The part menu only exists for the browser build's link-out.
  const hasPartMenu = !c.canSaveToYouTube && exportLinks.length > 1
  return html`
    <div class="source-card">
      <div class="source-card__head">
        <button
          type="button"
          class="source-card__trigger"
          @click=${() => c.toggleSwitcher()}
          aria-expanded=${c.open ? 'true' : 'false'}
          aria-haspopup="listbox"
          aria-label=${`Switch from ${playlist.name}`}
        >
          ${art}
          <div class="source-card__copy">
            <strong>${playlist.name}</strong>
            <span>${playlist.kind} · ${playlist.tracks.length} videos</span>
          </div>
          ${unsafeHTML(icon('chevronDown', { class: 'source-card__chevron' }))}
        </button>
        ${c.playingMixtapeId()
          ? html`
              <div class="source-card__actions">
                ${exportLinks.length > 0
                  ? html`
                      <button
                        type="button"
                        class="source-card__action"
                        @click=${() => c.openInYouTube()}
                        aria-label=${c.canSaveToYouTube
                          ? `Save ${playlist.name} to YouTube`
                          : `Open ${playlist.name} in YouTube`}
                        aria-haspopup=${hasPartMenu ? 'menu' : undefined}
                        aria-expanded=${hasPartMenu ? (c.exportOpen ? 'true' : 'false') : undefined}
                        title=${c.canSaveToYouTube ? 'Save to YouTube as a playlist' : 'Open in YouTube'}
                      >
                        ${unsafeHTML(icon('youtube'))}
                      </button>
                    `
                  : html``}
                <button
                  type="button"
                  class="source-card__action"
                  @click=${() => c.startRename()}
                  aria-label=${`Rename ${playlist.name}`}
                  title="Rename mixtape"
                >
                  ${unsafeHTML(icon('pencil'))}
                </button>
              </div>
            `
          : html``}
      </div>

      ${c.open ? switcherList(c, playlist) : html``}
      ${c.exportOpen && hasPartMenu ? exportMenu(c, exportLinks) : html``}
    </div>
  `
}

/** For mixtapes longer than one YouTube link can hold: one row per batch. */
function exportMenu(c: SourceSwitcherComponent, links: YouTubeExportLink[]): TemplateResult {
  return html`
    <div class="source-switcher" role="menu" aria-label="Open in YouTube">
      <p class="source-switcher__label">Open in YouTube</p>
      ${links.map((link) =>
        keyed(
          link.url,
          html`
            <button
              type="button"
              class="source-switcher__row source-switcher__row--export"
              role="menuitem"
              @click=${() => c.openExportLink(link)}
            >
              ${unsafeHTML(icon('youtube'))} Songs ${link.first}–${link.last}
            </button>
          `,
        ),
      )}
      <p class="source-switcher__note">
        YouTube opens ${YOUTUBE_EXPORT_BATCH} songs at a time.
      </p>
    </div>
  `
}

function switcherList(c: SourceSwitcherComponent, playlist: Playlist): TemplateResult {
  const mixtapes = c.library().mixtapes
  const sources = c.library().sources
  const activeMixtapeId = c.playingMixtapeId()
  return html`
    <div class="source-switcher" role="listbox">
      ${mixtapes.length > 0
        ? html`
            <p class="source-switcher__label">Mixtapes</p>
            ${mixtapes.map(
              (mixtape) => {
                const cover = mixtape.tracks.find((entry) => !entry.unavailable)
                const active = activeMixtapeId === mixtape.id
                return keyed(
                  mixtape.id,
                  html`
                  <button
                    type="button"
                    class="source-switcher__row"
                    role="option"
                    aria-selected=${active ? 'true' : 'false'}
                    @click=${() => c.choose(() => playMixtape(mixtape.id))}
                  >
                    <span class="source-switcher__thumb">
                      ${cover
                        ? html`<img src=${thumbnailUrl(cover.id)} alt="" loading="lazy" />`
                        : unsafeHTML(icon('cassetteTape'))}
                    </span>
                    <span class="source-switcher__copy">
                      <strong>${mixtape.name}</strong>
                      <span>
                        ${mixtape.tracks.length} ${mixtape.tracks.length === 1 ? 'track' : 'tracks'}
                      </span>
                    </span>
                    ${active
                      ? unsafeHTML(icon('check', { class: 'source-switcher__check' }))
                      : html``}
                  </button>
                `,
                )
              },
            )}
          `
        : html``}

      ${sources.length > 0
        ? html`
            <p class="source-switcher__label">Saved</p>
            ${sources.map(
              (source) => {
                const active = !activeMixtapeId && playlist.sourceUrl === source.url
                return keyed(
                  source.url,
                  html`
                  <button
                    type="button"
                    class="source-switcher__row"
                    role="option"
                    aria-selected=${active ? 'true' : 'false'}
                    @click=${() => c.choose(() => openSavedSource(source.url))}
                  >
                    <span class="source-switcher__thumb">
                      ${source.thumbnail
                        ? html`<img
                            src=${source.thumbnail}
                            alt=""
                            loading="lazy"
                            referrerpolicy="no-referrer"
                          />`
                        : unsafeHTML(icon('history'))}
                    </span>
                    <span class="source-switcher__copy">
                      <strong>${source.name}</strong>
                      <span>
                        ${source.tracks.length} ${source.tracks.length === 1 ? 'track' : 'tracks'}
                      </span>
                    </span>
                    ${active
                      ? unsafeHTML(icon('check', { class: 'source-switcher__check' }))
                      : html``}
                  </button>
                `,
                )
              },
            )}
          `
        : html``}

      <div class="source-switcher__divider"></div>
      <button
        type="button"
        class="source-switcher__row source-switcher__row--new"
        @click=${() => c.choose(changeSource)}
      >
        ${unsafeHTML(icon('plus'))} Load a new URL…
      </button>
    </div>
  `
}
