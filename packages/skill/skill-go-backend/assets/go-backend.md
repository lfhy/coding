# Go 后端实现约定

用于写 Go 服务端：HTTP 接口、后台任务、数据库访问与测试。先看项目已有的做法——目录布局、路由库、日志、迁移工具——有就沿用；没有才按下面的默认。

## 布局

- 根 `main.go` 只做装配：读配置、建依赖、分发 `cmd/<name>/` 子命令、处理退出信号；不往里堆业务流程。
- `cmd/<name>/` 是一个子命令的执行目录：输入适配加调用核心能力，不重复配置加载与数据库初始化。子命令实现 `Name() string` 与 `Run(args ...string) error`（可选 `Init`），用 `RegisterCommand`／`AliasCmd` 挂到根 `FlagSet`，不在 `main` 里手写 `switch os.Args[1]`。
- `conf/` 放类型化配置、默认值与校验；解析完成后把类型化配置交给装配边界。配置文件一律 TOML，解析统一走 `github.com/lfhy/flag`，见「配置与子命令」一节。
- `core/<domain>/` 放项目自己的领域能力，按 `core/user`、`core/job` 这类真实领域分包。新项目不建 `internal/`；已有模块的 `internal/` 不为对齐本约定强行迁移，也不为「以后复用」建 `pkg/` 泛容器。
- 只在确有独立外部存储边界时才建 `storage/`。
- 带前端的项目把前端工程放在 `web/`，产物由 `go:embed` 嵌进二进制，见下一节。
- 依赖用构造函数显式传入（`NewServer(deps)`）；不建全局单例，不靠 `init()` 启动副作用。

## 常量、类型与布尔表示

- 少用魔法数字：跨包复用或表达业务含义的状态、限制、超时、大小、重试次数与默认值等数值，统一放在 `core/consts/`，按领域拆文件并使用带语义的类型化常量；`conf` 的默认值引用它，handler 与领域代码不散落裸数字。
- 同一语义只保留一种规范表示。布尔属性使用 `bool`，不要在领域模型或内部接口中混用 `0`／`1` 与 `true`／`false`；数据库或外部协议只能使用数值编码时，仅由适配层转换，其他层保持 `bool`，非法编码明确报错并测试双向映射。
- 枚举、状态和单位值使用带类型的常量，不用无名 `int` 或字符串在各处直接比较；`core/consts` 不收纳只有单处且没有业务含义的循环索引、位移量或算法局部值。

## 前端与静态资源

- 前端工程就放在 Go 模块的 `web/` 下（`web/package.json` 与 Web 构建配置），不另立平级的前端仓库目录；构建产物固定在 `web/dist`。
- 产物用 `go:embed` 交给 Go 提供访问：`web/embed.go` 里 `//go:embed all:dist` 导出 `embed.FS`，再由 `http.ServeMux` 提供静态文件，未命中的路径回退到 `index.html` 让前端路由接管。
- 前端必须真的构建得出来：跑通项目自己的前端构建命令（例如 `npm --prefix web install && npm --prefix web run build`）产出 `web/dist`，之后 `go build ./...` 才能过——`go:embed` 匹配不到文件是编译错误。
- 产物不入库时，在 README 与构建步骤里写清先构建前端再 `go build`；需要干净检出就能编译时，先提交一个 `web/dist/index.html` 占位，别让首次 `go build ./...` 直接失败。
- 交付前跑通一次真实链路：前端构建成功、`go build ./...` 成功、启动二进制后用浏览器打开首页并走一条 API 请求。

## 配置与子命令

- 用 `github.com/lfhy/flag` 统一解析命令行参数、TOML 配置文件、默认值与环境变量；常用写法优先 `fs.Var(&flag.FlagVar{...})` 或 `fs.New(...).Config(...).Env(...).Int()` 等链式定义，不混用标准库 `flag`、pflag、Cobra，也不手写 `os.Args` 分支。详细 API、配置路径和错误边界参照 [go-cli-config](../../../../.agents/skills/go-cli-config/SKILL.md)；只有目标依赖版本不同或使用技能未覆盖的行为时才核对锁定版本。
- 覆盖顺序按该库实现：命令行 > 环境变量 > 配置文件 > 默认值。环境变量只给运维型配置（端口、日志级别、CI 与容器）绑定，用户会改的业务配置不绑环境变量，免得一个环境变量静默盖掉用户在设置页存的值。
- 解析在 `conf` 或根入口做一次，得到类型化配置后交给 `cmd` 与 `core`；`cmd` 不再读环境变量或配置文件，`core` 不认识参数名。
- 缺省值要能让服务不写任何配置就启动：数据目录、端口、路径自动落到默认位置并自行创建。

```go
fs := flag.NewFlagSet("app", flag.ContinueOnError)
fs.ConfigFile("config.toml") // 默认文件缺失可跳过，显式路径缺失或文件无效会报错
fs.Var(&flag.FlagVar{
    Value: &port, Name: "port", ConfigSection: "server", ConfigKey: "port",
    Env: "APP_PORT", DefaultValue: 8080, Usage: "服务端口",
})
fs.RegisterCommand(&ServeCmd{})
fs.AliasCmd("serve", "s")
if err := fs.Run(os.Args[1:]...); err != nil { /* 返回错误，交给 main 决定退出码 */ }
```

根 `Run` 在首次调用时于命令名处停止解析，把命令名后的选项交给子命令的 `Init(args ...string) error` 解析；不要先对同一根 `FlagSet` 调用可交错解析的 `Parse`。`FlagVar` 的文件键显式写明，避免依赖隐式推导。

## HTTP

- 路由用 `http.ServeMux`（Go 1.22+ 的方法加路径模式）或项目已有库；handler 只做解析、校验、调用与写响应。
- 请求体设上限（`http.MaxBytesReader`），JSON 用 `json.NewDecoder` 解码并决定未知字段策略（`DisallowUnknownFields` 用于内部接口）。
- 服务端显式设 `ReadHeaderTimeout` 与 `IdleTimeout`；慢依赖用 `context.WithTimeout` 限制，不用 `http.ListenAndServe` 裸启动。
- 错误映射集中一处：内部错误写日志，返回给用户的只说发生了什么和下一步怎么做，不带堆栈、内部路径或 SQL。

## Context 与并发

- `context.Context` 是函数第一个参数并一路往下传；不存进结构体，不用 `context.Background()` 顶替调用方传入的 ctx。
- goroutine 的生命周期要显式：`errgroup.Group` 或 `sync.WaitGroup`，关闭时能等待；通道要有明确的关闭方与缓冲策略。
- 共享状态用锁或单写者模型；`go test -race` 必须干净。

## 错误

- 用 `fmt.Errorf("...: %w", err)` 包装，判定用 `errors.Is`／`errors.As`。
- 区分可重试与终态错误；对外状态码在映射层决定，不在深层业务逻辑里直接写 HTTP 状态。

## 数据

- `database/sql` 加版本化迁移文件，每个迁移可前滚；查询用参数占位，不拼字符串。
- 事务写成 `defer tx.Rollback()` 后显式 `Commit`，失败路径不留半写状态。
- 连接池参数（`MaxOpenConns`、`MaxIdleConns`、`ConnMaxLifetime`）按实际负载设定，不改默认值蒙混。

## 测试

- 表驱动加 `t.Run`；HTTP 用 `httptest` 直接跑 handler。
- 数据库测试用临时实例或内存实现，不依赖开发者本机状态。
- 默认跑 `go vet ./...` 与 `go test ./...`；并发改动加 `-race`。
- 断言对外行为（状态码、响应体、副作用），不断言私有实现细节。

## 交付

改完跑 `gofmt`（或 `goimports`）、`go build ./...`、`go vet ./...`、`go test ./...`，必要时加 `-race`；带前端时先构建出 `web/dist` 再 `go build`。把实际执行的命令与结果写进回复，没跑的说明原因。

## 不要做的

- 没被要求就换框架、加 ORM、引入新依赖。
- 绕过 context 的超时或取消。
- 把凭据、令牌写进代码、日志或测试夹具。
