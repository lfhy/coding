# Coding Host Runtime

本包仅用于部署，清单定义了 Coding 客户端随附的 Node Host 及其生产依赖。[`scripts/build-coding-runtime.ts`](../../scripts/build-coding-runtime.ts) 将它们部署到不含符号链接的预展开目录。

macOS 桌面打包使用 `pnpm run build:runtime --desktop-only`，直接将预展开目录交给打包脚本，随应用放入 `Coding.app/Contents/Resources/runtime`。此模式跳过独立单文件应用（SEA）专用的 `tar.gz` 归档、注入和签名步骤。单独运行 `pnpm run build:runtime` 仍会生成 SEA，供 Linux 终端客户端等场景使用。
