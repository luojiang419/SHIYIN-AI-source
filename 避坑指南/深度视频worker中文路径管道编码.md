# 深度视频worker中文路径在管道传输后损坏

表现：深度视频文件已写入磁盘，后端却报“深度视频已生成，但无法注册输出文件”，节点没有结果。

已验证的原因：worker以`json.dumps(..., ensure_ascii=False)`打印路径，旧Windows冻结运行时可能使用GBK编码；主后端通过`encoding='utf-8', errors='replace'`读取，JSON仍能解析，但中文路径已替换为乱码。检查模型、显卡或重新推理不能解决这个传输问题。

解决：后端读取二进制stdout，先严格UTF-8解码，失败后兼容GB18030；现有固定运行时无需重发。结果文件必须限制在该任务目录；返回路径损坏时可使用该目录的固定输出名，不能扫描任意目录取最新文件。stderr应并发、有界读取，避免长视频进度填满管道。

恢复：worker在编码完成后写出的UTF-8 `run-metadata.json`可用于重启后的结果查询；结合账号目录、任务ID及非空输出验证。节点需主动查询旧失败任务，不能只恢复running状态。

验证：`tests/test_video_depth_output_recovery.py`覆盖GBK/UTF-8字节流、中文路径、Windows junction、账号上下文、路径越界与损坏记录。`tools/smoke-depth-video-recovery.py`启动冻结后端，以真实H.264视频验证恢复、Range请求、浏览器播放、保存及重开。

适用边界：192.168.0.53现场日志证明输出登记失败；编码缺陷在本地已复现，但尚无客户机原始路径字节可将其认定为现场唯一原因。

## 2026-09-24：常驻进程的输入方向也必须统一编码

在固定 CPU 运行时上实测：命令行 `infer` 可以处理中文文件名，但改用 `serve` 后，后端写入的 UTF-8 请求被系统 GBK stdin 解码，报输入文件不存在。仅兼容 stdout 解码不足以修复输入方向。

worker 的 `main()` 必须显式对 stdin/stdout/stderr 执行 UTF-8 `reconfigure`；不能仅依赖 PyInstaller 可能忽略的 `PYTHONIOENCODING`。通过应用携带的 worker overlay 同步交付，原固定运行时与权重不变。`tools/smoke-video-depth-compatibility.py` 使用带中文和空格的文件名，经主程序常驻进程进行 Small/Base 推理及 MP4 解码验证。
