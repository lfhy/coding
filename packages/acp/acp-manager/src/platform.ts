/** ACP manager 支持的受管发行平台。 */
export function isSupportedPlatform(): boolean {
  return process.platform === 'darwin' && process.arch === 'arm64'
}
