# 平台组 · 实时顺序隔离演示

启动：`powershell -ExecutionPolicy Bypass -File tools/group-order-lab/start.ps1`。
打开 <http://127.0.0.1:3027/>，点击“查看全图”。
API验证：服务运行时执行 `python tools/group-order-lab/verify.py`；报告在 `本地资料/产出/验证输出/group-order-lab-verification/`。

- 直接加载正式无限画布页面、节点、平台组与动效模块，演示只额外提供顶部操作说明和独立数据。
- 六张样例图片从旧 Output 数据自动转成平台组；向左右或上下拖动，组内右上角编号及两个下游缩略图立即同步，松手自动回到网格。
- 拖动时图片轻抬并显示微光，其余卡片以贝塞尔缓动和轻微动态模糊让位；顶部可切换暖浅色、深色、纯白和跟随系统。系统减少动态效果时保留即时排序和静态标识。
- 多个节点独立连接时，可直接在功能节点内部拖动缩略图排序，带相同的微光/让位/归位动效；Escape或拖出列表松手取消。顶部“独立输入演示”提供八图独立连接样例。
- 组外图片没有编号；可拖入组、移出组、使用 Ctrl+G 编组、新建空平台组，或从组右侧端口连接新的生成节点。
- Ctrl+Z / Ctrl+Shift+Z 撤销重做，刷新恢复演示。重置会打开一个新的演示画布ID，保留原演示数据。
- 上传仅保存在 `本地资料/产出/验证输出/group-order-lab-data/media/`，画布仅保存在同目录的 `canvases/`。演示端口的 localStorage 与正式软件隔离。
- 默认禁用在线生成，不调用收费服务、不加载正式账号和画布。功能已接入正式源码，演示入口仅用于隔离回归。

旧Output在数据层保留任务协议，呈现为平台组；稳定媒体标识支持追加、替换、移出/删除与复制。任务API专项可使用独立端口和数据目录启动 `python tools/group-order-lab/server.py --port 3028 --mock-generation --data-dir 本地资料/产出/验证输出/platform-production-test-data`。该开关只模拟本地任务与素材，绝不调用外部生成服务，不应用于生产服务。
