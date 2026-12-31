/** The Windows webview maps Tiller's custom scheme onto a reserved localhost origin. */
export function isNativeDesktopLocation(location: Pick<Location, 'protocol' | 'host'>, marker: unknown): boolean {
  return (location.protocol === 'tiller:' && location.host === 'app')
    || (location.protocol === 'http:' && location.host === 'tiller.localhost' && marker === true);
}

export function isNativeDesktop(): boolean {
  return typeof window !== 'undefined' && isNativeDesktopLocation(window.location, (window as Window & { __TILLER_NATIVE__?: unknown }).__TILLER_NATIVE__);
}
