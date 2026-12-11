/** 流程图编辑器使用客户端插件的双入口构建。 */
import { clientBundle } from '../tsdown.client.ts'

export default clientBundle('coding-client-ui-flowchart', ['lib/types/index.js', 'lib/types/invariant.js'])
