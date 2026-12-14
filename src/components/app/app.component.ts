import { MelodicComponent } from '@melodicdev/core'
import { dismissUpdate, restartToUpdate } from '../../store/actions'
import { pickerTrack } from '../../store/player'
import {
  confirmDeleteMixtape,
  desktop,
  hasPlayer,
  stagedUpdate,
  updateDismissed,
  view,
  youtubeExport,
} from '../../store/state'
import { appTemplate } from './app.template'
import { appStyles } from './app.styles'

/**
 * td-app — the root shell: Windows title bar, update banner, and whichever
 * of the player / welcome screens (or both — welcome overlays an active
 * player) applies, plus the delete-mixtape confirm and save-to-YouTube dialogs.
 */
@MelodicComponent({
  selector: 'td-app',
  template: appTemplate,
  styles: appStyles,
})
export class AppComponent {
  public view = view
  public hasPlayer = hasPlayer
  public stagedUpdate = stagedUpdate
  public updateDismissed = updateDismissed
  public confirmDeleteMixtape = confirmDeleteMixtape
  public pickerTrack = pickerTrack
  public youtubeExport = youtubeExport

  public readonly showTitleBar: boolean = desktop && navigator.userAgent.includes('Windows')

  public dismissUpdate(): void {
    dismissUpdate()
  }

  public restartToUpdate(): void {
    restartToUpdate()
  }
}
