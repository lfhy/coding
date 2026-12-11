import { gzipSync } from 'node:zlib'

export interface TarEntry {
  path: string
  data?: string
  type?: string
  mode?: number
  link?: string
}

function octal(header: Buffer, offset: number, length: number, value: number): void {
  header.write(value.toString(8).padStart(length - 1, '0') + '\0', offset, length, 'ascii')
}

/** 使用可控的 USTAR 条目构造攻击样本，不访问真实发行包。 */
export function tarball(entries: TarEntry[]): Buffer {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? '')
    const header = Buffer.alloc(512)
    header.write(entry.path, 0, 100, 'utf8')
    octal(header, 100, 8, entry.mode ?? 0o644)
    octal(header, 108, 8, 0)
    octal(header, 116, 8, 0)
    octal(header, 124, 12, data.length)
    octal(header, 136, 12, 0)
    header.fill(32, 148, 156)
    header.write(entry.type ?? '0', 156, 1, 'ascii')
    if (entry.link) header.write(entry.link, 157, 100, 'utf8')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    const checksum = header.reduce((sum, byte) => sum + byte, 0)
    octal(header, 148, 8, checksum)
    chunks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}
