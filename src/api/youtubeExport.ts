import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { normalizeCommandError } from './auth'

export type YouTubePrivacy = 'private' | 'unlisted' | 'public'

export type YouTubeExportResult = {
  playlistId: string
  url: string
  added: number
  /** Ids YouTube would not add (removed, private, or blocked). */
  skipped: string[]
  /** Present when the export stopped early; a sentence for the user. */
  incomplete?: string | null
}

type ExportProgress = { done: number; total: number }

/**
 * Creates a playlist on the signed-in user's YouTube account holding
 * `videoIds` in order, reporting progress as each video is handled.
 * Desktop-only: it needs the Google login the Rust side holds.
 */
export async function createYouTubePlaylist(
  title: string,
  videoIds: string[],
  privacy: YouTubePrivacy,
  onProgress: (done: number) => void,
): Promise<YouTubeExportResult> {
  const stopListening = await listen<ExportProgress>('tapedeck://youtube-export-progress', (event) => {
    onProgress(event.payload.done)
  })
  try {
    return await invoke<YouTubeExportResult>('create_youtube_playlist', { title, videoIds, privacy })
  } catch (error) {
    throw normalizeCommandError(error, 'Tapedeck could not save this mixtape to YouTube.')
  } finally {
    stopListening()
  }
}
