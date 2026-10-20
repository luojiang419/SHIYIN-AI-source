# 平台组 · 实时顺序隔离演示

启动：`powershell -ExecutionPolicy Bypass -File tools/group-order-lab/start.ps1`。
打开 <http://127.0.0.1:3027/>，点击“查看全图”。
API验证：服务运行时执行 `python tools/group-order-lab/verify.py`；报告在 `output/group-order-lab-verification/`。

- 复用正式无限画布页面、节点与引擎，服务启动时验证注入锚点。
- 六张样例图片从旧 Output 数据自动转成平台组；向左右或上下拖动，组内右上角编号及两个下游缩略图立即同步，松手自动回到网格。
- 拖动时图片轻抬并显示微光，其余卡片以贝塞尔缓动和轻微动态模糊让位；顶部可切换暖浅色、深色、纯白和跟随系统。系统减少动态效果时保留即时排序和静态标识。
- 组外图片没有编号；可拖入组、移出组、使用 Ctrl+G 编组、新建空平台组，或从组右侧端口连接新的生成节点。
- Ctrl+Z / Ctrl+Shift+Z 撤销重做，刷新恢复演示。重置会打开一个新的演示画布ID，保留原演示数据。
- 上传仅保存在 `output/group-order-lab-data/media/`，画布仅保存在同目录的 `canvases/`。演示端口的 localStorage 与正式软件隔离。
- 在线生成被禁用，不调用收费服务、不加载正式账号和画布。尚未落入正式代码，不发布更新。

此阶段用于确认交互与排序规则。正式接入时还需统一各生成器的结果写入通道、任务进度与旧输出节点迁移，不能直接把所有 output 类型替换成 group 后发布。
