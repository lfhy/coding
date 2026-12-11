/** 受管程序发行包目前仅固定 macOS arm64。 */
export function isSupportedPlatform(): boolean {
  return process.platform === 'darwin' && process.arch === 'arm64'
}
