/**
 * 首批受管程序的 npm 发行包清单；摘要来自对应版本的 registry 元数据。
 * 平台包必须单独固定，不能依赖 npm 的 optionalDependencies 或安装脚本。
 */
export const RELEASES = Object.freeze({
  opencode: Object.freeze({
    name: 'opencode-darwin-arm64',
    version: '1.19.6',
    url: 'https://registry.npmjs.org/opencode-darwin-arm64/-/opencode-darwin-arm64-1.19.6.tgz',
    integrity: 'sha512-GZjEsOTlr/e8fUF+lsFtTJGNIyHfUZcN9+iN6uXAbsH6t1PJABZrWE+5Lu2raX7g/EUXXCCB9NJ9L0AyMcWkKA==',
  }),
  codexAcp: Object.freeze({
    name: '@agentclientprotocol/codex-acp',
    version: '2.13.0',
    url: 'https://registry.npmjs.org/@agentclientprotocol/codex-acp/-/codex-acp-2.13.0.tgz',
    integrity: 'sha512-qOQd2/H2o7vILcjkSome6njdXgBym5wg8csZCucDuPzgyuy4zkLpuGjrgM+XvpkLEt7zEizXg8bMKOhXhsV4ZQ==',
  }),
  codex: Object.freeze({
    name: '@openai/codex',
    version: '0.172.0',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.172.0.tgz',
    integrity: 'sha512-yHf/6wbw4Zvha2M2ylDhDrU9FgfKLYgV6xSzSjlz3gxQNsiVLkXo+fPGwBqvP0A5geLtZs9wAbq+1v7+ZVWJ0g==',
  }),
  codexDarwinArm64: Object.freeze({
    name: '@openai/codex',
    version: '0.172.0-darwin-arm64',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-darwin-arm64.tgz',
    integrity: 'sha512-B239wE7pGeOmjylfqLymDIwuL4QgQR7pQZc5phHpZ3t8UVkno9AS3dNPEprm7AzZHw3kf2I6Uf+uOFfjGegELQ==',
  }),
} as const)
