let apiPromise: Promise<void> | null = null

/** Loads the YouTube IFrame API once, resolving when `window.YT.Player` exists. */
export function loadIframeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve()
  apiPromise ??= new Promise((resolve) => {
    const previousReady = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      previousReady?.()
      resolve()
    }
    if (!document.querySelector('script[data-tapedeck-youtube-api]')) {
      const script = document.createElement('script')
      script.src = 'https://www.youtube.com/iframe_api'
      script.dataset.tapedeckYoutubeApi = 'true'
      document.head.appendChild(script)
    }
  })
  return apiPromise
}
