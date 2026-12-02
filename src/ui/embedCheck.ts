import { loadIframeApi } from './youtubeIframeApi'

/** Give up after this long and assume the video is fine: hiding a good
 *  suggestion on a slow connection is worse than showing one that fails. */
const CHECK_TIMEOUT_MS = 5000
/** Hidden players checking at once. Each is a full YouTube iframe, so a few
 *  reused players are far lighter on the app than one fresh iframe per video. */
const WORKERS = 2
/** Tear the hidden players down after this long with nothing to check. */
const IDLE_MS = 30_000

const verdicts = new Map<string, Promise<boolean>>()
const queue: { videoId: string; resolve: (playable: boolean) => void }[] = []
const workers: Worker[] = []
let idleTimer: number | undefined

/**
 * Whether a video will actually play in Tapedeck's embedded player. Neither
 * the Data API (which reports many label uploads as embeddable) nor any
 * server-side endpoint can tell, because owners can block playback on other
 * sites per video. So this does what the real player would: loads the video
 * muted in a hidden player and waits for it to start playing (playable) or
 * report an error (blocked). Answers are remembered for the session.
 */
export function checkEmbeddable(videoId: string): Promise<boolean> {
  let verdict = verdicts.get(videoId)
  if (!verdict) {
    verdict =
      typeof document === 'undefined'
        ? Promise.resolve(true)
        : new Promise<boolean>((resolve) => {
            queue.push({ videoId, resolve })
            pump()
          })
    verdicts.set(videoId, verdict)
  }
  return verdict
}

function pump(): void {
  window.clearTimeout(idleTimer)
  while (workers.length < WORKERS && workers.length < queue.length) workers.push(new Worker())
  for (const worker of workers) worker.next()
  if (queue.length === 0 && workers.every((worker) => !worker.busy)) {
    idleTimer = window.setTimeout(() => {
      for (const worker of workers.splice(0)) worker.dispose()
    }, IDLE_MS)
  }
}

/** One reusable hidden player that checks queued videos one at a time. */
class Worker {
  busy = false
  private host: HTMLDivElement
  private player: YT.Player | null = null
  private ready: Promise<YT.Player>
  private settle: ((playable: boolean) => void) | null = null
  private videoId = ''

  constructor() {
    this.host = document.createElement('div')
    this.host.setAttribute('aria-hidden', 'true')
    this.host.style.cssText =
      'position:fixed;left:-10000px;top:0;width:200px;height:113px;opacity:0;pointer-events:none;'
    const mount = document.createElement('div')
    this.host.appendChild(mount)
    document.body.appendChild(this.host)
    this.ready = loadIframeApi().then(
      () =>
        new Promise<YT.Player>((resolve) => {
          this.player = new window.YT.Player(mount, {
            width: '200',
            height: '113',
            playerVars: {
              autoplay: 0,
              mute: 1,
              controls: 0,
              playsinline: 1,
              ...(window.location.protocol === 'http:' || window.location.protocol === 'https:'
                ? { origin: window.location.origin }
                : {}),
            },
            events: {
              onReady: (event) => {
                event.target.mute()
                resolve(event.target)
              },
              onStateChange: (event) => {
                // Only real playback counts: a reused player reports BUFFERING
                // as soon as a video is loaded, before any block error arrives.
                const started = event.data === window.YT.PlayerState.PLAYING
                // Ignore a late event from the previous video.
                if (started && currentVideoId(event.target) === this.videoId) this.settle?.(true)
              },
              onError: () => this.settle?.(false),
            },
          })
        }),
    )
  }

  next(): void {
    if (this.busy) return
    const job = queue.shift()
    if (!job) return
    this.busy = true
    void this.ready.then((player) => {
      let done = false
      const timer = window.setTimeout(() => finish(true), CHECK_TIMEOUT_MS)
      const finish = (playable: boolean) => {
        if (done) return
        done = true
        window.clearTimeout(timer)
        this.settle = null
        try {
          player.stopVideo()
        } catch {
          // The player may already be in an error state.
        }
        job.resolve(playable)
        this.busy = false
        pump()
      }
      this.settle = finish
      this.videoId = job.videoId
      player.mute()
      player.loadVideoById(job.videoId)
    })
  }

  dispose(): void {
    try {
      this.player?.destroy()
    } catch {
      // Already gone.
    }
    this.host.remove()
  }
}

function currentVideoId(player: YT.Player): string | undefined {
  return (player as YT.Player & { getVideoData?: () => { video_id?: string } }).getVideoData?.().video_id
}
