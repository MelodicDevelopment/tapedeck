import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  isTauri: () => Boolean(Reflect.get(globalThis, 'isTauri')),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: vi.fn().mockResolvedValue('0.2.1'),
}))

import { invoke } from '@tauri-apps/api/core'
import { resetStores } from '../test/reset-stores'
import * as actions from './actions'
import * as player from './player'
import { library } from './state'

const playlist = {
  name: 'Fetched playlist',
  kind: 'YouTube playlist',
  description: '',
  thumbnail: '',
  sourceUrl: 'https://www.youtube.com/playlist?list=PL123',
  tracks: [
    { id: 'trackA', title: 'Track A', artist: 'Artist A', duration: 200 },
    { id: 'trackB', title: 'Track B', artist: 'Artist B', duration: 200 },
  ],
}

// Timer-driven cross-cutting effects (wired once by bootstrap, like the app).
describe('store effects', () => {
  beforeAll(async () => {
    vi.useFakeTimers()
    // A fresh Response per call — a Response body can only be read once.
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify(playlist), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
      ),
    )
    await actions.bootstrap()
  })

  afterAll(() => {
    vi.useRealTimers()
  })

  beforeEach(() => {
    window.localStorage.clear()
    resetStores()
  })

  it('persists playback settings to the library, debounced', async () => {
    await actions.handleLoad(playlist.sourceUrl)
    player.volume.set(35)
    player.shuffle.set(true)
    await vi.advanceTimersByTimeAsync(399)
    expect(library().playbackSettings.volume).toBe(70)

    await vi.advanceTimersByTimeAsync(2)
    expect(library().playbackSettings.volume).toBe(35)
    expect(library().playbackSettings.shuffle).toBe(true)
  })

  it('checkpoints the resume position every 15 seconds', async () => {
    await actions.handleLoad(playlist.sourceUrl)
    player.reportProgress(72, 200)

    await vi.advanceTimersByTimeAsync(15100)

    const source = library().sources.find((entry) => entry.url === playlist.sourceUrl)
    expect(source?.lastTrackId).toBe('trackA')
    expect(source?.lastPositionSecs).toBe(72)
  })

  it('publishes now-playing track info only when it visibly changes', async () => {
    await actions.handleLoad(playlist.sourceUrl)
    const metadataCalls = () =>
      vi.mocked(invoke).mock.calls.filter(([command]) => command === 'media_set_metadata')

    vi.mocked(invoke).mockResolvedValue(undefined)
    Reflect.set(globalThis, 'isTauri', true)
    try {
      // The player reports the real duration, replacing the playlist's.
      player.reportProgress(0.5, 232.63)
      expect(metadataCalls()).toHaveLength(1)
      expect(metadataCalls()[0][1]).toMatchObject({ title: 'Track A', durationSecs: 232.63 })

      // Progress ticks whose duration only wobbles publish nothing more.
      player.reportProgress(1, 232.61)
      player.reportProgress(1.5, 232.66)
      player.reportProgress(2, 232.63)
      expect(metadataCalls()).toHaveLength(1)

      // A different track is published straight away.
      player.selectTrack(1)
      expect(metadataCalls().at(-1)?.[1]).toMatchObject({ title: 'Track B', durationSecs: 200 })

      // And so is a real correction to the duration, exactly once.
      const beforeCorrection = metadataCalls().length
      player.reportProgress(0.5, 187.2)
      expect(metadataCalls()).toHaveLength(beforeCorrection + 1)
      expect(metadataCalls().at(-1)?.[1]).toMatchObject({ title: 'Track B', durationSecs: 187.2 })
    } finally {
      Reflect.set(globalThis, 'isTauri', false)
      vi.mocked(invoke).mockReset()
    }
  })
})
