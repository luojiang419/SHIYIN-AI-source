# LinkFox 真实失败原因被 Windows 路径与编码隐藏

## 问题表现

画布等待数分钟后显示截断轮询日志，没有展示上游真实 errorMsg。

## 触发条件与根本原因

安装在 D:\Program Files\SHIYIN AI，底层脚本输出 Saved full response 后跟未加引号的完整路径。适配器用不接受空格的正则提取 JSON，路径匹配失败。旧脚本又使用系统默认 GBK 写中文 JSON，适配器只用 UTF-8 读取。

## 正确解决方案

按行匹配 JSON 完整路径，包含空格；新增文件统一 UTF-8；对历史文件保留 gb18030 解码回退。提取 errorMsg 优先，附 taskId，避免 errmsg=ok 掩盖 status=FAILED。保留创建任务响应供之后查询，不记录 API Key。

## 验证方法

tests/test_linkfox_response_errors.py 覆盖空格路径、中文错误、GBK/UTF-8 和冻结/非冻结执行。
2026-09-07 安装版实测：任务 2096848468580376576 的原始错误为图片审核不通过；换用无人物产品盒后 176.68 秒成功返回 SD2.0 5 秒视频。成片完整解码 121 帧、24fps、1280×720。

## 如何避免与影响模块

不要把后台计时当成上游接受证明，核对真实 taskId、最终响应和可读媒体。不要断言用户其他失败案例必然也由审核导致。
影响 canvas_core/linkfox_video.py 与两个 LinkFox 生成脚本；源码修复需要后续重新打包才进入安装版。
