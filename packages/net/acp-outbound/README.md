# coding-acp-outbound

ACP 渠道的 Host 侧无状态出站解析库。接入方应复用模型渠道出站设置与 [`OutboundSelect`](../../client/ui-primitives/src/OutboundSelect.tsx)，为每个渠道提供独立选择；本包不创建新的设置分区，不注册服务、不读取进程环境、不自行发起连接。

## 配置与路线

`AcpOutboundConfig` 复用 [代理池的 `OutboundConfig`](../proxy-pool/README.md#共享出站契约) 并增加 `system`。`parseAcpOutboundConfig(input)` 用共享 schema 校验三种既有模式，未提供配置或模式时仅 ACP 选择 `system`；其他渠道的缺省 `direct` 不变。`direct` 和 `pool` 的闲置 `customUrl` 会被丢弃。

`custom` 的 `customUrl` 只接受无用户名、密码、路径、查询串和片段的 HTTP、HTTPS 或 SOCKS5 代理地址。未知配置字段与不合法的地址均会被拒绝；不得在配置中放置代理凭据。

`resolveAcpOutbound({ targetUrl, config, purpose }, dependencies)` 对每个 HTTP(S) 或 WS(S) 目标返回带 `source` 的非空有序 `routes`。`purpose` 是 `request`（缺省）或 `oauth-callback`。localhost、`.localhost` 子域、回环 IP 和未指定本地 IP 无条件直连；OAuth 回调必须指向上述本机地址，否则请求被拒绝。其他主机不会通过 DNS 查询判定是否回环。

- `system`：每次将完整目标 URL 交给注入的 `resolveSystemProxy`，再用 `parseSystemProxyResult` 解析其 Chromium 风格结果，例如 `PROXY proxy.example:8080; DIRECT`。支持 HTTP、HTTPS、SOCKS4、SOCKS5 和显式 DIRECT，保留候选顺序；不支持或非法的指令使整次解析失败。只有原生结果显式包含 DIRECT 才能按其位置回落直连。
- `direct`：通过共享 `resolveOutboundURL` 返回明确的直连路线。
- `pool`：共享 `resolveOutboundURL` 调用注入的 `ProxyPoolResolver.proxyURL({ kind: 'pool' })`；池返回 `undefined` 表示池明确选择直连，池不可用或失败则报错。
- `custom`：HTTP(S) 使用共享解析，只使用本渠道的地址，不受池配置影响。共享解析不支持 SOCKS5，ACP 将其地址交给消费方传输适配器，不能作为直连回退。

解析失败抛出带稳定 `code` 的 `AcpOutboundError`，错误不包含原始目标、代理地址或底层异常。原生解析器不得把目标 URL、结果或异常中的机密写入日志。调用方不得把返回的代理地址作为凭据存储，也不得将路线对象写入公开日志。

## 消费方责任

原生适配器需要读取实际系统代理设置并按目标 URL 执行系统 PAC／绕过规则，返回 Chromium 风格指令字符串；系统不可用、计算失败或不支持的结果不得改写为 DIRECT。调用方必须逐目标（包括重定向后的目标）重新解析，并在自己的网络传输中显式执行路线和严格遵循候选顺序；必须防止继承的环境代理覆盖直连。解析结果本身不会配置子进程、HTTP 客户端或透明代理桥。

## Model Experience

### 代理路线解析

#### 模型看到的内容

无；本包不创建模型请求或向模型追加上下文。

#### Token 影响

无；本包不修改请求内容。

#### KV Cache 影响

无；本包只决定出站路线。

## Known Limitations and Deferred Work

- **没有原生系统适配器或 PAC 实现**：必须注入真实平台解析器；缺席时系统模式明确失败，不会读取环境变量或假装直连成功。
- **没有代理传输与桥接**：消费方尚须为相应协议实现或复用出站传输，明确处理候选顺序、失败回退、显式直连和生命周期；不支持的 SOCKS 路线不得静默改成直连。
- **没有认证代理**：配置和原生代理结果不接受 URL 内的凭据；需要认证时须另接凭据管理和隔离传输，不将机密写入配置或日志。
