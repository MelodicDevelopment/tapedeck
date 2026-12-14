import { html, unsafeHTML, type TemplateResult } from '@melodicdev/core'
import type { YouTubePrivacy } from '../../api/youtubeExport'
import type { YouTubeExport } from '../../store/state'
import { icon } from '../../ui/icons'
import type { YouTubeExportComponent } from './youtube-export.component'

const PRIVACY_OPTIONS: { value: YouTubePrivacy; label: string; hint: string }[] = [
  { value: 'unlisted', label: 'Unlisted', hint: 'Anyone with the link can watch' },
  { value: 'public', label: 'Public', hint: 'Anyone can find it on YouTube' },
  { value: 'private', label: 'Private', hint: 'Only you can see it' },
]

function videos(count: number): string {
  return count === 1 ? '1 video' : `${count} videos`
}

export function youtubeExportTemplate(c: YouTubeExportComponent): TemplateResult {
  const current = c.youtubeExport()
  if (!current) return html``
  const busy = current.phase === 'authorizing' || current.phase === 'saving'
  return html`
    <div class="modal-backdrop" @click=${() => c.close()}>
      <div
        class="modal youtube-export"
        role="dialog"
        aria-modal="true"
        aria-label=${`Save “${current.name}” to YouTube`}
        @click=${(event: Event) => event.stopPropagation()}
      >
        <header class="modal__header">
          <div class="modal__title">
            <strong>Save to YouTube</strong>
            <span>${current.name}</span>
          </div>
          ${busy
            ? html``
            : html`
                <button type="button" class="modal__close" @click=${() => c.close()} aria-label="Close">
                  ${unsafeHTML(icon('x'))}
                </button>
              `}
        </header>
        ${body(c, current)}
      </div>
    </div>
  `
}

function body(c: YouTubeExportComponent, current: YouTubeExport): TemplateResult {
  switch (current.phase) {
    case 'authorizing':
      return html`
        <div class="export-status" role="status">
          ${unsafeHTML(icon('loaderCircle', { class: 'spin' }))}
          <strong>Waiting for Google</strong>
          <p>Give Tapedeck permission in the browser window that just opened, then come back here.</p>
        </div>
      `
    case 'saving':
      return html`
        <div class="export-status" role="status">
          <strong>Adding videos to your playlist</strong>
          <p>${current.done} of ${current.videoIds.length}</p>
          <progress class="export-progress" max=${current.videoIds.length} .value=${current.done}></progress>
        </div>
      `
    case 'done':
      return done(c, current)
    default:
      return confirm(c, current)
  }
}

function confirm(c: YouTubeExportComponent, current: YouTubeExport): TemplateResult {
  return html`
    <p class="export-copy">
      Creates a new playlist on your YouTube account with the ${videos(current.videoIds.length)} in this
      mixtape, in the same order.
    </p>
    <fieldset class="export-privacy">
      <legend>Who can see it</legend>
      ${PRIVACY_OPTIONS.map(
        (option) => html`
          <label class="export-privacy__option">
            <input
              type="radio"
              name="youtube-export-privacy"
              value=${option.value}
              .checked=${current.privacy === option.value}
              @change=${() => c.setPrivacy(option.value)}
            />
            <span>
              <strong>${option.label}</strong>
              <span>${option.hint}</span>
            </span>
          </label>
        `,
      )}
    </fieldset>
    ${current.error
      ? html`<p class="export-note export-note--error" role="alert">
          ${unsafeHTML(icon('alertCircle'))} <span>${current.error}</span>
        </p>`
      : html``}
    ${c.needsPermission()
      ? html`<p class="export-note">
          ${unsafeHTML(icon('shieldCheck'))}
          <span>
            Google will ask you to let Tapedeck manage your YouTube account. Tapedeck uses that only to
            create playlists you save from here.
          </span>
        </p>`
      : html``}
    <div class="export-actions">
      <button type="button" class="button button--ghost" @click=${() => c.close()}>Cancel</button>
      <button type="button" class="button button--primary" @click=${() => c.save()}>
        ${current.error ? 'Try again' : 'Save to YouTube'}
      </button>
    </div>
  `
}

function done(c: YouTubeExportComponent, current: YouTubeExport): TemplateResult {
  const result = current.result
  if (!result) return html``
  const skipped = result.skipped.length
  return html`
    <div class="export-status export-status--done" role="status">
      ${unsafeHTML(icon('check'))}
      <strong>${result.incomplete ? 'Partly saved to YouTube' : 'Saved to YouTube'}</strong>
      <p>${videos(result.added)} ${result.added === 1 ? 'is' : 'are'} in your new playlist.</p>
    </div>
    ${result.incomplete
      ? html`<p class="export-note export-note--error" role="alert">
          ${unsafeHTML(icon('alertCircle'))} <span>${result.incomplete}</span>
        </p>`
      : html``}
    ${skipped > 0
      ? html`<p class="export-note">
          ${unsafeHTML(icon('circleOff'))}
          <span>
            YouTube would not add ${videos(skipped)}. They may be removed, private, or not allowed in
            playlists.
          </span>
        </p>`
      : html``}
    <div class="export-link">
      <input
        class="input export-link__field"
        .value=${result.url}
        readonly
        aria-label="Playlist link"
        @focus=${(event: Event) => (event.target as HTMLInputElement).select()}
      />
      <button type="button" class="button button--ghost" @click=${() => c.copyLink()}>
        ${unsafeHTML(icon(c.copied ? 'check' : 'copy'))} ${c.copied ? 'Copied' : 'Copy link'}
      </button>
    </div>
    <div class="export-actions">
      <button type="button" class="button button--ghost" @click=${() => c.close()}>Close</button>
      <button type="button" class="button button--primary" @click=${() => c.openPlaylist()}>
        ${unsafeHTML(icon('youtube'))} Open in YouTube
      </button>
    </div>
  `
}
