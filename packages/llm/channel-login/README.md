# 渠道控制台登录

`coding-channel-login` 让设置页的「登录渠道」用内置浏览器登录 **New API** 与 **Sub2API** 的控制台，登录后在该控制台创建一把名为 `coding` 的推理 key、列出可绑定的分组与模型目录，并按保存的续期凭据在后台续期控制台会话。

本包只在 Host 侧做两件事：在设置页专用浏览器身份的活动页里探测登录态并读出凭据；用这些凭据调用网关控制台。渠道 profile、推理 key 与控制台会话都由设置页按用户确认后的结果落盘——本包不写会话日志，也不参与设置与凭据的写入时序。

## 网关接口

两种网关的控制台鉴权形态不同，因此探测与续期分别实现。接口形态对照 `../new-api` 与 `../sub2api` 的源码。

| | New API | Sub2API |
| --- | --- | --- |
| 访问令牌 | v2：响应体 `data.access_token`，放 `Authorization: Bearer`；v1 系分支：浏览器会话 cookie `session` | JWT，页面存在 `localStorage.auth_token` |
| 用户标识 | `New-Api-User: <user_id>` 头 | 不需要 |
| 续期凭据 | HttpOnly cookie `new_api_refresh` | `localStorage.refresh_token`，放请求体 |
| 续期 | `POST /api/user/auth/refresh`（读 cookie，写轮换后的 cookie） | `POST /api/v1/auth/refresh` |
| 当前用户 | `GET /api/user/self` | `GET /api/v1/user/profile` |
| 分组 | `GET /api/user/self/groups` → `{名: {ratio, desc}}` | `GET /api/v1/groups/available` → `[{id, name, ...}]` |
| 已有 key | `GET /api/token/?p=1&page_size=100`，完整值经 `POST /api/token/:id/key` 取 | `GET /api/v1/keys?page=1&page_size=100`，响应直接带 `key` |
| 新建 key | `POST /api/token/`，body 带 `name`/`group`/`unlimited_quota` | `POST /api/v1/keys`，body 带 `name`/`group_id` |
| 改绑分组 | `PUT /api/token/` | `PUT /api/v1/keys/:id` |
| 模型目录 | `GET /v1/models`（带推理 key） | `GET /v1/models`（带推理 key） |

New API 家族的两代分支鉴权方式不同，本包都支持，并允许调用方直接指定版本：请求体带 `apiVersion: 'v1' | 'v2'` 就只走对应那条路；不带时先试 v2 的续期交换，失败再回退 v1 的会话 cookie。控制台类型的默认选项就是「自动检测」：按 New API V2、New API V1、Sub2API 的顺序逐个试，第一个登录成功的就是要用的网关；也可以显式指定 `New API V1` / `New API V2` / `Sub2API`，这时不再自动猜。

v2 用 JWT 访问令牌加 `new_api_refresh` 续期 cookie；v1 系分支（`../osca-ai` 这类分支）没有续期接口，登录态是 gin sessions 下发的 `session` cookie，且要求 `New-Api-User` 与登录用户一致，因此 Host 侧改带该 cookie、用户 id 取自页面里的 `localStorage.user`。这类会话没有可续期的令牌，后台续期会跳过它，cookie 过期后重新登录即可。

模型目录一律走网关侧的 `/v1/models` 并带上推理 key，而不是控制台侧的目录接口：它反映的是这把 key 实际能调用的模型，与真正发起对话时的判定一致。

`provision` 也可以完全不用浏览器：请求体带上 `credentials` 就直接用这组认证信息问一次控制台。它接受 `accessToken`（New API v2 与 Sub2API）、`sessionCookie`（v1 系分支的会话 cookie）、可选的 `refreshToken` 与 `userId`（用会话 cookie 时必填，控制台要核对它与登录用户一致）。这给自建、加了二次验证、或站点不方便在嵌入页里登录的部署留了一条出口。

向导按秒轮询 `signedIn`，只在它报「已登录」之后调用一次 `provision`。判断与读取刻意分开：两种网关都对续期接口限流（New API 默认同一 IP 20 分钟 20 次），把凭证交换放进轮询会在半分钟内把用户刚完成的登录打成 429。

两种网关的续期凭据都是一次性的：New API 每次续期都轮换 `new_api_refresh`，旧值在 30 秒宽限期外重放会撤销整个登录会话；Sub2API 原子消费旧 refresh token，重复使用直接无效。因此登录探测绝不发起续期——向导会连续轮询，同一条凭据被换两次就会把用户刚完成的登录撤销掉。New API 的访问令牌由页面自己用浏览器的登录态换出，续期凭据取自浏览器当前的 cookie；Sub2API 直接读页面存储。续期只由后台循环在访问令牌快到期时做一次，并立刻把轮换后的新凭据落盘。

New API 的 cookie 是 `SameSite=Strict`，但后台续期请求由 Host 直接构造 `Cookie` 头，不经过浏览器，因此不受同站限制。

## 服务

`ctx.channelLogin` 提供四个动作，全部经本机回环与同源栅栏暴露为 `/api/channel-login/*`：

| 方法 | 路由 | 作用 |
| --- | --- | --- |
| `open(baseUrl)` | `POST /api/channel-login/open` | 在设置页专用身份里打开控制台登录页 |
| `signedIn(kind)` | `POST /api/channel-login/probe` | 廉价判断控制台是否看起来已登录，不消耗任何凭证 |
| `provision(kind, baseUrl, group?, credentials?)` | `POST /api/channel-login/provision` | 读一次会话凭据，再取得（或新建）名为 `coding` 的 key，列出分组与模型 |
| `rebindGroup(session, key, group)` | `POST /api/channel-login/models` | 把 key 改绑到另一个分组并重拉模型目录 |
| `refresh(session)` | `POST /api/channel-login/refresh` | 用续期凭据换新的访问令牌 |
| — | `POST /api/channel-login/saved` | 读回某个渠道已保存的分组与可选分组，并标记会话是否失效 |
| — | `POST /api/channel-login/remember` | 渠道落盘后记下控制台会话与 key 归属 |
| `relogin(route)` | `POST /api/channel-login/relogin` | 会话过期后，把浏览器里当前的登录态换进这个渠道 |
| — | `POST /api/channel-login/open` | 在设置页专用浏览器里打开控制台 |

`/api/channel-login/remember` 只在设置页写完渠道 profile 与凭据之后调用；它只留 key 的记录 id 与凭据引用名，密钥本身不写进设置分节。

`relogin` 让会话过期的渠道原地恢复：用户在控制台页面重新登录一次，它按路由读一次会话并写回设置，不必重走「登录渠道」向导。

`/api/channel-login/saved` 供渠道详情判断这条渠道是不是登录创建的、当前绑定哪个分组，并回传控制台地址供上述恢复动作使用。它只读设置分节，不问网关要密钥：控制台连不上时仍然回答 `present: true`，只是 `groups` 为空并带 `sessionExpired`，让界面提示重新登录而不是把分组行藏起来。

`/api/channel-login/models` 只要 `{route, group}`：会话与密钥都由 Host 按路由自己取，客户端不需要持有密钥。改绑成功后会把这个分组记进设置分节，并回传可选分组。

`provision` 复用已存在的 `coding` key 而不是每次新建：重复创建会不断堆积无用 key，而这些 key 都按用户配额计费；复用也让分组切换只需要改绑既有 key。

`session(route)` 与 `keyRecord(route)` 读取设置分节里按渠道路由保存的控制台会话与 key 归属记录；`remember(route, session, record?)` 写入它们。`credentialRefName(route)` 推导该渠道推理 key 在凭据服务里的引用名（`CODING_CHANNEL_<路由>_KEY`）。

## 设置分节

命名空间 `channel-login`：

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `sessions` | `Record<路由, ChannelConsoleSession>` | `{}` | 各渠道的控制台会话，按用户要求明文保存 |
| `keys` | `Record<路由, {id, name, group?, credentialRef}>` | `{}` | 推理 key 的归属记录；密钥本身只在凭据服务里 |
| `refreshIntervalMs` | `5000`–`3600000` | `60000` | 后台续期的检查间隔 |

后台续期是唯一的后台动作。访问令牌短效（New API 15 分钟），不续期则分组切换与重新拉取模型会在十几分钟后失效。续期成功就把轮换后的新凭据落盘；续期凭据已失效时把该渠道的会话记录清掉——推理 key 与渠道本身保持可用，用户可以继续对话，只是分组切换与重新拉取模型需要重新登录。清掉而不是留着，是因为两种网关都对续期接口限流，留着它会让每一轮都去撞同一个已失效的凭据。

## 验证

从仓库根运行：

```sh
pnpm exec tsc -b packages/llm/channel-login/tsconfig.json
pnpm exec oxlint packages/llm/channel-login
pnpm exec vitest run packages/llm/channel-login/tests
```

`tests/loader-composition.spec.ts` 经真实 Loader 启动 `channel-login` 与 `browser-ego-host` 行，确认登录端点注册到真实 WebServer、卸载后随之撤销。

## Model Experience

### What the model sees

无。本包不向模型注册工具、提示词或上下文；它的全部动作都由设置页的用户操作触发，结果只写进设置与凭据。

#### Token effect

无直接 token 影响。

#### KV Cache effect

本包不修改模型请求前缀；渠道 profile 与模型目录的变更经 `llm-pi-ai` 生效，与本包无关。

## Known Limitations and Deferred Work

- 只支持 New API 与 Sub2API 两种控制台；其余网关的鉴权形态不同，需要各自实现探测与续期。
- New API 的续期凭据在 HttpOnly cookie 里，页面内读不到，因此登录探测必须经 CDP 读 cookie；这要求内置浏览器宿主在位。没有浏览器宿主时 `probe` 与 `open` 报 `browser-unavailable`。
- 渠道被删除后，设置分节里对应的会话与 key 归属记录不会被自动清理；重新登录同一路由会覆盖它们。
