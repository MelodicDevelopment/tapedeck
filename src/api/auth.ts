import { invoke, isTauri } from '@tauri-apps/api/core'

export type GoogleUser = {
  name: string
  email: string
  picture?: string
}

export type AuthStatus = {
  configured: boolean
  authenticated: boolean
  user?: GoogleUser
  /** The login may create playlists on the user's YouTube account. */
  youtubeAccess?: boolean
}

type CommandError = {
  code?: string
  message?: string
}

export class DesktopCommandError extends Error {
  code: string

  constructor(message: string, code = 'DESKTOP_COMMAND_FAILED') {
    super(message)
    this.name = 'DesktopCommandError'
    this.code = code
  }
}

export function isDesktopApp() {
  const packagedDesktopOrigin = window.location.hostname === 'localhost' && window.location.port === '14321'
  return isTauri()
    || packagedDesktopOrigin
    || new URLSearchParams(window.location.search).get('desktop') === '1'
}

export function normalizeCommandError(error: unknown, fallback: string) {
  if (typeof error === 'object' && error !== null) {
    const commandError = error as CommandError
    return new DesktopCommandError(commandError.message ?? fallback, commandError.code)
  }
  if (typeof error === 'string' && error) return new DesktopCommandError(error)
  return new DesktopCommandError(fallback)
}

export async function getGoogleAuthStatus() {
  try {
    return await invoke<AuthStatus>('google_auth_status')
  } catch (error) {
    throw normalizeCommandError(error, 'Tapedeck could not check your Google sign-in.')
  }
}

export async function signInWithGoogle() {
  try {
    return await invoke<AuthStatus>('sign_in_with_google')
  } catch (error) {
    throw normalizeCommandError(error, 'Tapedeck could not complete Google sign-in.')
  }
}

/** Asks Google for permission to create playlists on the user's YouTube
 *  account (signing in first if needed). Opens the system browser. */
export async function grantYouTubeAccess() {
  try {
    return await invoke<AuthStatus>('grant_youtube_access')
  } catch (error) {
    throw normalizeCommandError(error, 'Tapedeck could not get permission to save to YouTube.')
  }
}

export async function signOutGoogle() {
  try {
    return await invoke<AuthStatus>('sign_out_google')
  } catch (error) {
    throw normalizeCommandError(error, 'Tapedeck could not sign out of Google.')
  }
}
