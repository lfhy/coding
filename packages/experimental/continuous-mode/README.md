# coding-continuous-mode

Coding 内置的持续质量模式。它把模型选择器的推理强度滑杆与独立的 `∞` 持续开关结合起来，持续模式会提升当前会话推理档位、创建原生 Goal、按轮次推进，并通过独立只读复核返回质量结论。

该能力基于 MIT 许可的 [`dsh-continuous-mode`](https://github.com/KaFuuChino2006/dsh-continuous-mode) 参考实现，已改写为本仓库的内置包，默认随 base bundle 装配，不需要用户安装外部插件。
