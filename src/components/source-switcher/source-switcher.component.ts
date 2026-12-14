import { MelodicComponent } from '@melodicdev/core'
import { openExternal } from '../../api/shell'
import { youtubeExportLinks, type YouTubeExportLink } from '../../lib/youtubeLinks'
import { openYouTubeExport, renameMixtape } from '../../store/actions'
import { activePlaylist, desktop, library, playingMixtapeId } from '../../store/state'
import { createDismiss } from '../../ui/dismiss'
import { sourceSwitcherTemplate } from './source-switcher.template'
import { sourceSwitcherStyles } from './source-switcher.styles'

/**
 * td-source-switcher — the "now playing source" card at the top of the queue
 * panel, with a dropdown listing mixtapes and saved sources. While a mixtape
 * is playing its name can be edited in place, and it can be saved to the
 * user's YouTube account as a playlist (desktop) or opened on YouTube to
 * play there (browser build, which has no Google login to save with).
 */
@MelodicComponent({
  selector: 'td-source-switcher',
  template: sourceSwitcherTemplate,
  styles: sourceSwitcherStyles,
})
export class SourceSwitcherComponent {
  public elementRef!: HTMLElement

  public activePlaylist = activePlaylist
  public library = library
  public playingMixtapeId = playingMixtapeId
  public open = false
  /** Desktop can create a real playlist; the browser build only links out. */
  public readonly canSaveToYouTube: boolean = desktop
  /** The "which 50 songs" menu, for mixtapes too long for one YouTube link. */
  public exportOpen = false

  /** Inline rename of the playing mixtape. */
  public editing = false
  public draftName = ''
  private _focusPending = false

  private _disposeDismiss: (() => void) | undefined

  public onCreate(): void {
    this._disposeDismiss = createDismiss(
      this.elementRef,
      () => this.open || this.exportOpen,
      () => {
        this.open = false
        this.exportOpen = false
      },
    )
  }

  public onDestroy(): void {
    this._disposeDismiss?.()
  }

  /** Focus the rename field once it has actually rendered. */
  public onRender(): void {
    if (!this._focusPending) return
    const input = this.elementRef.shadowRoot?.querySelector<HTMLInputElement>('.source-card__name-input')
    if (!input) return
    this._focusPending = false
    input.focus()
    input.select()
  }

  public choose(action: () => void): void {
    this.open = false
    action()
  }

  public toggleSwitcher(): void {
    this.exportOpen = false
    this.open = !this.open
  }

  /** The playing mixtape as YouTube links; empty when it isn't a mixtape or
   *  has nothing playable. */
  public exportLinks(): YouTubeExportLink[] {
    if (!this.playingMixtapeId()) return []
    return youtubeExportLinks(this.activePlaylist()?.tracks ?? [])
  }

  /** Desktop: opens the "Save to YouTube" dialog. Browser build: opens the
   *  mixtape on YouTube, or the part menu when it needs several links. */
  public openInYouTube(): void {
    const links = this.exportLinks()
    this.open = false
    const mixtapeId = this.playingMixtapeId()
    if (this.canSaveToYouTube && mixtapeId) {
      openYouTubeExport(mixtapeId)
      return
    }
    if (links.length > 1) {
      this.exportOpen = !this.exportOpen
      return
    }
    if (links.length === 1) this.openExportLink(links[0])
  }

  public openExportLink(link: YouTubeExportLink): void {
    this.exportOpen = false
    openExternal(link.url).catch(() => {})
  }

  public startRename(): void {
    if (!this.playingMixtapeId()) return
    this.open = false
    this.exportOpen = false
    this.draftName = this.activePlaylist()?.name ?? ''
    this._focusPending = true
    this.editing = true
  }

  /** Saves on Enter or blur. A blank name keeps the old one. */
  public commitRename(): void {
    if (!this.editing) return
    this.editing = false
    const mixtapeId = this.playingMixtapeId()
    if (mixtapeId) renameMixtape(mixtapeId, this.draftName)
  }

  public cancelRename(): void {
    this.editing = false
  }

  public onRenameKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault()
      this.commitRename()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      this.cancelRename()
    }
  }
}
