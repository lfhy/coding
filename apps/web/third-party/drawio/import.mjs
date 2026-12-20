/** 从固定版本的上游源码目录收集浏览器端原始资源，供离线构建使用。 */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'

const root = process.argv[2]
if (!root || readFileSync(join(root, 'VERSION'), 'utf8').trim() !== '33.0.3') {
  throw new Error('请提供 draw.io v33.0.3 的源码目录')
}
const webapp = join(root, 'src/main/webapp')
const files = {
  'LICENSE.txt': readFileSync(join(root, 'LICENSE')),
  'UPSTREAM.txt': readFileSync(join(root, 'README.md')),
}
for (const path of [
  'js/bootstrap.js', 'js/main.js', 'js/PreConfig.js', 'js/PostConfig.js', 'js/app.min.js',
  'js/shapes-14-6-5.min.js', 'js/stencils.min.js', 'js/extensions.min.js', 'js/orgchart.min.js',
  'js/math-print.js', 'resources/dia.txt', 'resources/dia_zh.txt', 'resources/dia_zh-tw.txt',
  'favicon.ico', 'shortcuts.svg', 'shapes/LICENSE', 'stencils/LICENSE',
]) files[path] = readFileSync(join(webapp, path))

function collect(path) {
  for (const item of readdirSync(join(webapp, path), { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const name = path + '/' + item.name
    if (item.isDirectory()) collect(name)
    else if (item.isFile()) files[name] = readFileSync(join(webapp, name))
    else throw new Error('不支持的资源类型 ' + name)
  }
}
for (const path of ['styles', 'images', 'img', 'mxgraph/css', 'mxgraph/images', 'math4', 'js/plantuml', 'js/gliffy']) {
  collect(path)
}
const archive = zipSync(files, { level: 9, mtime: new Date(2000, 0, 1) })
writeFileSync(new URL('editor.zip', import.meta.url), archive)
console.log(Object.keys(files).length, 'files, SHA-256', createHash('sha256').update(archive).digest('hex'))
