# SkillHub 与 npm 可灵 CLI 版本渠道不同

SkillHub 页面显示的 `klingai 1.1.0` 不是 npm `@klingai/cli-cn` 的版本升级。npm 官方包当前最新仍为 `0.1.3`，直接执行 `npm i -g @klingai/cli-cn@latest` 不会获得 SkillHub 的 `video --video` 参数。

处理方式：并行安装 SkillHub 运行时，不覆盖原 `kling` 命令；后端仅在视频参考场景调用 SkillHub。两个运行时凭据目录不同，不能假设旧 CLI 登录态已经迁移。

此外，Windows 本机 npm 配置的代理不可达时，npm 会出现 `ECONNREFUSED ...:7890`；先检查 `npm config get proxy` 和 `npm config get https-proxy`，不要把该网络错误误判为包不存在。
