# Windows 静态媒体路由必须规范路径分隔符

表现：教程下载状态 ready、缓存文件及摘要正常，但 `/static/tutorial/assets/videos/*.mp4` 返回 404。直接请求媒体 API 的单元测试通过。

根因：Starlette StaticFiles.get_path 使用 os.path.normpath，在 Windows 上传入 get_response 的是反斜杠路径；按 URL 的正斜杠前缀匹配无法命中下载缓存。

解决：在固定清单匹配前将反斜杠规范为正斜杠。仍只允许清单内文件，不能把任意路径直接拼入缓存目录。测试必须覆盖 Windows 路径，并实际运行冻结后端的 `/static` 挂载路由，检查 Range 206。

验证：任务317，9段录像真实下载与分段响应、断网代理下重启离线复用、冻结后端及浏览器1080p播放均通过。
