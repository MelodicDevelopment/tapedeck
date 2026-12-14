import { MelodicComponent } from '@melodicdev/core'
import type { YouTubePrivacy } from '../../api/youtubeExport'
import {
  closeYouTubeExport,
  confirmYouTubeExport,
  openExportedPlaylist,
  setYouTubeExportPrivacy,
} from '../../store/actions'
import { authStatus, youtubeExport } from '../../store/state'
import { youtubeExportTemplate } from './youtube-export.template'
import { youtubeExportStyles } from './youtube-export.styles'

/**
 * td-youtube-export — the "Save to YouTube" dialog: confirms the playlist
 * and who can see it, then follows the export through Google's permission
 * page and YouTube taking the videos, and ends on the new playlist's link.
 * Mounted only while an export is open.
 */
@MelodicComponent({
  selector: 'td-youtube-export',
  template: youtubeExportTemplate,
  styles: youtubeExportStyles,
})
export class YouTubeExportComponent {
  public elementRef!: HTMLElement

  public youtubeExport = youtubeExport
  public authStatus = authStatus
  public copied = false

  private _onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') this.close()
  }

  public onCreate(): void {
    window.addEventListener('keydown', this._onKeyDown)
    this.elementRef.shadowRoot?.querySelector<HTMLButtonElement>('.button--primary')?.focus()
  }

  public onDestroy(): void {
    window.removeEventListener('keydown', this._onKeyDown)
  }

  /** Google has not yet been asked for the playlist permission on this login. */
  public needsPermission(): boolean {
    const status = this.authStatus()
    return !status?.authenticated || !status.youtubeAccess
  }

  public close(): void {
    closeYouTubeExport()
  }

  public setPrivacy(privacy: YouTubePrivacy): void {
    setYouTubeExportPrivacy(privacy)
  }

  public save(): void {
    void confirmYouTubeExport()
  }

  public openPlaylist(): void {
    openExportedPlaylist()
  }

  public async copyLink(): Promise<void> {
    const url = this.youtubeExport()?.result?.url
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      this.copied = true
    } catch {
      // No clipboard access: the link is on screen in a field to copy by hand.
      this.elementRef.shadowRoot?.querySelector<HTMLInputElement>('.export-link__field')?.select()
    }
  }
}
