import { beforeEach, describe, expect, it, vi } from 'vitest'

// state.ts computes `desktop` at import time, so the flag must be set before
// any store module loads (see desktop.test.ts).
vi.hoisted(() => {
  Reflect.set(globalThis, 'isTauri', true)
})

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  isTauri: () => Boolean(Reflect.get(globalThis, 'isTauri')),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { resetStores } from '../test/reset-stores'
import * as actions from './actions'
import { authStatus, library, youtubeExport } from './state'

const user = { name: 'Ada Listener', email: 'ada@example.com' }
const signedIn = { configured: true, authenticated: true, user }
const withYouTube = { ...signedIn, youtubeAccess: true }
const saved = {
  playlistId: 'PLnew',
  url: 'https://www.youtube.com/playlist?list=PLnew',
  added: 2,
  skipped: [],
  incomplete: null,
}

function commandsCalled(): string[] {
  return vi.mocked(invoke).mock.calls.map(([command]) => String(command))
}

/** A mixtape of two playable videos and one unavailable one, dialog open. */
function openExportForNewMixtape(): void {
  actions.createMixtape('Road trip', { id: 'aaaaaaaaaaa', title: 'One', artist: 'Band', duration: 10 })
  const mixtapeId = library().mixtapes[0].id
  actions.toggleMixtapeTrack(mixtapeId, { id: 'gone', title: 'Gone', artist: '', duration: 0, unavailable: true })
  actions.toggleMixtapeTrack(mixtapeId, { id: 'bbbbbbbbbbb', title: 'Two', artist: 'Band', duration: 10 })
  actions.openYouTubeExport(mixtapeId)
}

describe('saving a mixtape to YouTube (desktop build)', () => {
  beforeEach(() => {
    resetStores()
    vi.mocked(invoke).mockReset()
    vi.mocked(listen).mockReset().mockResolvedValue(() => {})
  })

  it('opens on the playable videos, unlisted, without contacting YouTube', () => {
    authStatus.set(signedIn)
    openExportForNewMixtape()
    expect(youtubeExport()).toEqual({
      name: 'Road trip',
      videoIds: ['aaaaaaaaaaa', 'bbbbbbbbbbb'],
      privacy: 'unlisted',
      phase: 'confirm',
      done: 0,
    })
    expect(commandsCalled().filter((command) => command !== 'save_library')).toEqual([])
  })

  it('asks Google for the playlist permission the first time, then creates the playlist', async () => {
    authStatus.set(signedIn)
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'grant_youtube_access') return withYouTube
      if (command === 'create_youtube_playlist') return saved
      return undefined
    })
    openExportForNewMixtape()
    actions.setYouTubeExportPrivacy('public')
    await actions.confirmYouTubeExport()

    expect(commandsCalled().filter((command) => command !== 'save_library')).toEqual([
      'grant_youtube_access',
      'create_youtube_playlist',
    ])
    expect(invoke).toHaveBeenCalledWith('create_youtube_playlist', {
      title: 'Road trip',
      videoIds: ['aaaaaaaaaaa', 'bbbbbbbbbbb'],
      privacy: 'public',
    })
    expect(authStatus()?.youtubeAccess).toBe(true)
    expect(youtubeExport()).toMatchObject({ phase: 'done', result: saved })
  })

  it('skips the permission step once granted and reports progress while saving', async () => {
    authStatus.set(withYouTube)
    let report: ((event: { payload: { done: number; total: number } }) => void) | undefined
    vi.mocked(listen).mockImplementation(async (_event, handler) => {
      report = handler as typeof report
      return () => {}
    })
    let finish: (value: typeof saved) => void = () => {}
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'create_youtube_playlist') return new Promise((resolve) => (finish = resolve))
      return Promise.resolve(undefined)
    })
    openExportForNewMixtape()
    const exporting = actions.confirmYouTubeExport()

    await vi.waitFor(() => expect(youtubeExport()?.phase).toBe('saving'))
    expect(commandsCalled()).not.toContain('grant_youtube_access')
    report?.({ payload: { done: 1, total: 2 } })
    expect(youtubeExport()?.done).toBe(1)
    // Can't be dismissed mid-save: the result needs somewhere to land.
    actions.closeYouTubeExport()
    expect(youtubeExport()?.phase).toBe('saving')

    finish(saved)
    await exporting
    expect(youtubeExport()?.phase).toBe('done')
    actions.closeYouTubeExport()
    expect(youtubeExport()).toBeNull()
  })

  it('asks again when the permission was withdrawn since the last launch', async () => {
    authStatus.set(withYouTube)
    let attempts = 0
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'grant_youtube_access') return withYouTube
      if (command === 'create_youtube_playlist') {
        attempts += 1
        if (attempts === 1) throw { code: 'YOUTUBE_ACCESS_REQUIRED', message: 'Permission needed.' }
        return saved
      }
      return undefined
    })
    openExportForNewMixtape()
    await actions.confirmYouTubeExport()

    expect(commandsCalled().filter((command) => command !== 'save_library')).toEqual([
      'create_youtube_playlist',
      'grant_youtube_access',
      'create_youtube_playlist',
    ])
    expect(youtubeExport()?.phase).toBe('done')
  })

  it('creates nothing when the dialog is closed while Google is asking', async () => {
    authStatus.set(signedIn)
    let grant: (value: typeof withYouTube) => void = () => {}
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'grant_youtube_access') return new Promise((resolve) => (grant = resolve))
      return Promise.resolve(command === 'create_youtube_playlist' ? saved : undefined)
    })
    openExportForNewMixtape()
    const exporting = actions.confirmYouTubeExport()
    await vi.waitFor(() => expect(youtubeExport()?.phase).toBe('authorizing'))

    actions.closeYouTubeExport()
    expect(youtubeExport()).toBeNull()
    grant(withYouTube)
    await exporting

    expect(commandsCalled()).not.toContain('create_youtube_playlist')
    expect(youtubeExport()).toBeNull()
    // The permission itself was still granted, so the next save won't ask.
    expect(authStatus()?.youtubeAccess).toBe(true)
  })

  it('shows why it failed and can be retried', async () => {
    authStatus.set(signedIn)
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'grant_youtube_access') {
        throw { code: 'GOOGLE_AUTH_CANCELLED', message: 'Google sign-in was cancelled.' }
      }
      return undefined
    })
    openExportForNewMixtape()
    await actions.confirmYouTubeExport()
    expect(youtubeExport()).toMatchObject({ phase: 'error', error: 'Google sign-in was cancelled.' })
    expect(commandsCalled()).not.toContain('create_youtube_playlist')

    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'grant_youtube_access') return withYouTube
      if (command === 'create_youtube_playlist') return saved
      return undefined
    })
    await actions.confirmYouTubeExport()
    expect(youtubeExport()).toMatchObject({ phase: 'done', error: undefined })
  })
})
