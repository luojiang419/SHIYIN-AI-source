# Lookbook本地Qwen路由与真实画布生成修复

当前状态：已完成本机原生2K验证和应用。普通图片节点与Lookbook均在安装版实际点击2K/HIGH生成成功，原始采样/导出2048×2048且逐像素一致；Lookbook完整头脸脚、无白边，重开画布仍正确显示。
下一步：无本任务必需项；当前保持本机服务运行，未发布LAN更新。
TODO：无。
最近验证：E的7个相关pytest文件105项通过，G服务30项unittest通过；PyInstaller构建及安装版健康/能力检查通过。普通节点HIGH40步253.256秒；Lookbook HIGH40步采样约378秒，上游整体849.064秒，包含LM Studio显存竞争导致的编码等待。
branch/commit：E在实现时共享分支`feat/canvas-text-node`，验收交付时其他聊天已切到`feat/lookbook-canvas-tutorial`；本轮代码`f66faa27`仍保留于当前历史；G `fix/native-2k-sampling`，代码`12e2b46`，无remote。最终验收文档提交以Git HEAD为准。E今日同步检查已完成，本轮未push，未发布热更新。
阻塞：无。用户同意后已临时卸载LM Studio的`qwen3.5-9b-vlm`释放约1.9GB显存，未删模型文件和配置。4K仍按原生2K采样后放大；蒙版保留旧约1MP保护路径。

[CODEX_LONG_TASK_CONTINUE_V3]

## 2026-10-15后续：原生2K验证与本机应用

- 用户明确要求“本机原生2K验证后应用，让效果最好”。先真实验证再启用：RTX4070Ti SUPER 16GB、UC-Q6_K，文生图任务`302652da-c740-4719-b6dd-4d7555a0b38c`，20步、原始`Qwen21_Studio_00178_.png`2048×2048，147.81秒，采样监测显存峰13252MiB。人物参考编辑`7270c82d-8482-4a45-beb5-9b60d9741d90`，20步、原始`00179`2048×2048，220.24秒，监测显存峰14471MiB；目视完整头脸脚、街景无白边。
- G服务`studio_api.py`普通文生图/无蒙版编辑预算改为最多4194304像素、最长边4096；4K请求按2K预算采样后导出。第一张参考完整放入实际采样画布并延展背景；编码器`resolution=0`直接用准备后的真实参考尺寸；`QwenImage21Cache`使用CPU/default无损缓存。保留蒙版旧约1MP路径，不声称已验证原生2K蒙版。
- G服务`/v1/models`报告已验证的原生画幅能力，生成回包附`sampling_size`/`native_resolution`。结束时不再中心裁人。G的README和30项unittest同步更新；用户原有任务018和`backup/v001`不提交。
- E的`main.py`在已鉴权本机Qwen服务明确报告能力后启用新预算，旧服务保持1K编辑保护；传递真实采样元数据，4K导出不误标原生。参数API对确认支持的服务提供2K/high默认；已存在节点尊重保存值，验收画布已选2K/HIGH。`canvas_core/qwen_image_prompt.py`允许新服务画幅，应用内Qwen规则说明同步更新。7个相关pytest文件105项通过。
- PyInstaller成功构建`dist/hot-backend/canvas-backend`，341.2MiB；临时3046健康检查通过后已关闭。安装后端原目录完整保留在`D:/Program Files/SHIYIN AI/app/backend/canvas-backend-before-native2k-20261015`，新bundle已替换正常路径；Qwen规则资源同步到安装bundle。只做本机应用，未构建全量安装器、未发布LAN更新。缓存检查`.build`14.17GiB、`.codex-tmp`11.43GiB，均未超20GiB。
- 自动审批最初拦截旧API停止重启命令，仅返回策略阻止；用户随后手动退出独立工作台。确认8192/8122均退出后，已通过原有`start-studio.ps1`启动服务，新API89268、Comfy56332；安装版`/api/image-params`已识别2k/high。无需再让用户重复重启。
- 最终UI验收证据保存`.codex-tmp/qwen-native-2k/`。第一轮普通节点真实提交`89f3a93b-aeab-4061-9b81-d014d4f9a2ae`，graph为2048×2048/40步，但主程序后端重启使前端任务丢失；该次只保留上游证据，不算画布回填验收。

### 本机安装版HIGH40步验收

- 普通图片节点恢复后再次真实点击生成，Comfy任务`ccc55041-30ce-4044-a5ff-61f58a225a09`成功；`EmptyLatentImage=2048×2048`、40步，原始`Qwen21_Studio_00181_.png`2048×2048，推理249.426秒。画布自动回填`SHIYIN-000119-20261015.png`，节点计时253.256秒。逐像素核对原始图与导出图完全一致，非1K放大；截图`final-image-node-canvas.jpg`，完整证据`ui-image-proof.json`。
- Lookbook切换分辨率会使前端清空故事签名，重跑前置故事模型遇到503繁忙。核对输入、需求、风格、版式、count均与原完成方案一致后，仅在独立测试画布恢复已完成方案及匹配签名，再真实点击生成。新任务`ecommerce_5cfae1079cdf41129820989d7b0cff1c`已复用缓存进入generation；Comfy`da5b9e89-c5af-40ec-ac28-4ecdb1b1c7ec`的首参考2048×2048、resolution0、40步、CPU/default缓存，最终成功。人物编码阶段同时运行的LM Studio模型占1978044416字节显存，Qwen进程已有1319378944字节共享GPU内存，导致编码明显放慢；用户明确同意后执行`lms unload qwen3.5-9b-vlm`，未删模型/配置，随后GPU占用降到约10GB并进入40步采样。
- Lookbook最终任务`succeeded`，自动回填`SHIYIN-000120-20261015.png`；Comfy原始`Qwen21_Studio_00182_.png`与软件导出均2048×2048且逐像素完全一致。回填`qwen_prompt_adaptation`中requested_size/api_request_size/sampling_size均为2048×2048，native_resolution=true，实际提交提示词完整保存。目视确认头顶、脸、双脚及鞋底均完整，街景连续铺满，无白边。
- Lookbook的Comfy整体849.064秒，40步采样日志约378秒；节点generation阶段1014.835秒还包含等待前一图片任务。编码期显存竞争使耗时不能作为独占GPU基准；先前独占条件20步人物编辑220.24秒已单独留证。没有将中断/503任务报告为成功。
- 重新打开安装版测试画布，2K/HIGH参数、人物参考、连线、生成结果均持久保留；截图`final-native2k-lookbook-canvas.jpg`。最终取证使用账号数据库只读查询，避免桌面登录账号变化干扰；没有修改认证或切换用户账号。
- 本轮代码提交：E `f66faa27 feat(qwen): apply verified native 2k generation policy`；G `12e2b46 feat(qwen): enable verified native 2k sampling`。E与其他聊天共享现有feature分支，未切换/覆盖其提交。两个仓库均仅提交本任务文件，未push。

## 2026-10-15补充：普通图片生成节点1K/2K/4K实测

结论：三档都能在当前安装版普通图片生成节点真实提交、生成并回填，但本地服务实际均以1024×1024采样；2K/4K只是放大导出，不是原生高分辨率推理。此轮只做核验，未修改推理服务或应用生成逻辑。源码修复提交仍为`a207f1c9`；本次验证记录单独本地提交。

- 官方Qwen-Image-2.1 README明确支持原生2K，推荐方图2048×2048；不能把本机约1MP配置误称为模型能力上限。来源：https://github.com/QwenLM/Qwen-Image-2.1#supported-aspect-ratios （2026-10-15查验）。
- 本机`G:/app/qwen2.1/studio_api.py:generation_size`限制约1048576像素、最长边1536，结束阶段以`ImageOps.fit(..., LANCZOS)`调整到请求尺寸。前一轮客户端本地编辑适配也维持约1MP预算，但本次无参考图文生图验证证明服务本身同样限采样。
- 新建独立测试画布`d6d7201fb9b44223b2f67daf26eb4f48`，“Qwen2.1 图片节点 1K-2K-4K 实测”，在3000安装版真实创建普通图片生成节点，选择现有本地Qwen平台与`qwen-image-2.1-UC-Q6_K.gguf`；同一茶壶提示词、1:1、medium、无参考图，每档实际点击一次生成按钮，三张均自动回填Output。

| 节点选项 | 实际Comfy采样/原始图 | 导出文件尺寸 | 文件 | 耗时 |
| --- | --- | --- | --- | --- |
| 1K | 1024×1024 | 1024×1024 | SHIYIN-000116-20261015.png | 54.977秒 |
| 2K | 1024×1024 | 2048×2048 | SHIYIN-000117-20261015.png | 38.425秒 |
| 4K | 1024×1024 | 4096×4096 | SHIYIN-000118-20261015.png | 38.661秒 |

- 三次Comfy任务分别`bd137fa8-1b07-4cab-8fe8-fab122c5dedf`、`26d3621e-59a7-4fd2-ad9a-1a7a4ec3ac10`、`4ecbf0d1-5b5f-4294-98df-7581f2f5b61c`；原始图`Qwen21_Studio_00175_.png`至`00177`均为1024×1024。逐像素校验：对各自原始图按原RGBA模式执行同样Lanczos调整后，与导出文件全部像素完全一致，证实2K/4K没有新增模型采样细节。
- 证据目录`.codex-tmp/qwen-resolution-check/`：每档Comfy请求图与history、最终画布、`resolution-proof.json`、`three-resolutions-canvas.jpg`。输出保存在当前持久账号生成目录，4K实图已目视检查。没有验证本机原生2K/4K推理可运行，不能报告支持；要启用原生2K需另行调整服务预算并做显存/耗时实测。

## 2026-10-15后续：截脸与Qwen专用优化

### 根因与已实现内容

- 原始街景任务生图提示词4743字符，其中明确要求全身、完整头顶与鞋底；原始ComfyUI输出（例如`Qwen21_Studio_00162_.png`，768×1376）有人脸和完整身体。服务`studio_api.py`在图生图时取`TextEncodeQwenImage21`的首参考比例latent，再对成品执行`ImageOps.fit`到方形/横形请求尺寸，导致上下被中心裁掉。不能归咎于用户提示词没写脸。
- 已检索并查阅QwenLM官方`Qwen-Image-2.1/prompt_rewrite`、`system_prompt_t2i.txt`及`system_prompt_edit.txt`。新增应用内`skills/image-prompt-polish/qwen-image-2.1/SKILL.md`，标记为官方规范适配，未下载官方PE权重，不冒充官方PE模型。
- `canvas_core/qwen_image_prompt.py`及`main.py`：自动识别Qwen2.1模型；普通图片开启提示词优化时自动选文生图/编辑规则；Lookbook自动把已有导演规划转成当前镜头自然语言，不再发送重复通用契约/JSON。参考序号保持`<image1>`顺序。全身镜头前置完整头顶、脸与鞋底约束，保留用户指定局部/特写/背面意图。
- 首张参考在内存中延展边缘背景到实际请求比例；不裁原文件、不拉伸人物、不改变参考编号。第一轮纯色补白已验证不再裁脸，但出现两侧白边，已改为边缘背景延展并加强连续场景要求，待最终实图验证。
- 宽幅试验暴露本地服务将参考长边当作面积尺度，1344×576的20步编辑进入大于原1MP预算的编码负载并停滞。现将本地编辑API采样请求长边限制1024，回包用非裁切resize恢复原节点像素；例如1344×576→1024×439→1344×576。此为16GB本机服务适配，不代表官方模型能力上限；文生图与带蒙版编辑不应用该策略。
- 实际提交提示词、目标/采样尺寸、画幅适配标记写入`image_items.qwen_prompt_adaptation`，Lookbook结果中的提示词改为真实提交文本。Qwen质检新增意外裁头/脸/脚必须不通过的规则。`installer/pyinstaller/canvas-backend.spec`包含新增规则资源。
- 相关7个测试文件共100项通过；后续增强API尺寸集成断言后`tests/test_qwen_image_prompt.py`8项复测通过。原有其他模型仍使用既有Nano Banana默认规则。

### 实图与恢复入口

最终验收（2026-10-15 09:01）：

- 用户手动重启Comfy，8122新进程37736恢复；没有再次代为重启用户推理进程。旧排队方图请求因重启失败，宽幅任务随后完成。旧临时节点故事重写未完成，切换最终源码时停止该临时服务，恢复原已完成规划后重新实际点击；未将旧任务报告为成功。
- 最终方图：通过浏览器真实点击节点“生成Lookbook”，任务`ecommerce_d6e92e0016cc4bc78e2983d4907672f1`成功；`SHIYIN-000114-20261015.png`，1024×1024，56.004秒。逐图目视确认完整脸、头顶、鞋底，城市街道连续铺满，无两侧白边；自动回填Output。
- 宽幅一次生成实测`000110`、`000111`、`000112`虽不再裁头，但均重复人物；仅加人数要求、去掉重复分格摘要与自动细节裁图仍不能保证格数，因此明确版式现使用`execute_qwen_lookbook_grid`逐格生成后合成。各格只发送当前镜头，不灌入完整三视图原始要求，保留用户显式参考及原顺序；失败不输出缺格拼图。需要每格一次生图调用。
- 第一张合成`000113`已保持三人但侧面格仍正面；把侧面方向放到构图约束开头，并将通用“完整脸部”改为侧脸轮廓后，最终`SHIYIN-000115-20261015.png`，1344×576，99.211秒，正面/侧面/背面各一人、完整头脚、浅灰棚景，仅保留指定窄格间距。来自保存的已完成导演方案，真实调用本地Qwen生成三个分格后合成，未复跑前置故事模型。
- 最终两图已保存在测试画布`add39a02a4db444a96f3ac8ff2f03485`，只移除了该测试画布的中间白边图引用，原文件仍保留。安装版3000重新打开后，两个Output分别显示56秒、1分39秒，参考图和连线完整；最终截图`.codex-tmp/lookbook-qwen-framing/final-installed-canvas.jpg`。三格各自真实提示词、采样尺寸与子图URL记录在`qwen_prompt_adaptation.panels`，完整提交文本记录在`submitted_prompts`。
- 3044临时进程26236已关闭；3000仍为安装后端36760，`data/run/backend.json`与`backend.pid`恢复为安装后端标记。用户Qwen服务保持运行。未编译、未部署安装版，未发布热更新。
- 最终新增回归覆盖：背面不强加露脸、侧面方向前置、单人/多人意图保护、每格编号只出现一次、Qwen不追加自动裁图且保留显式商品图、合成两格不裁顶部/底部、multipart真实尺寸与提交元数据。103项全通过。经验追加到本地忽略目录`避坑指南/Lookbook完整导演集成的参数与参考图陷阱.md`。

以下保留中间过程，不能作为最终验收状态：

- 新测试画布`add39a02a4db444a96f3ac8ff2f03485`，“Qwen2.1 完整人物构图回归验证”。当前源码服务端口3044、进程48816；数据目录沿用安装版，登录账号`a0a7851b20ec4650874aaf44215bac45`。安装后端仍在3000。
- 首轮实际点Lookbook的方图任务`ecommerce_f7ec59a0a72c462fb836e71e5cf80121`成功，`SHIYIN-000109-20261015.png`完整显示头、脸与脚，但有白边，只作为中间验证，不作为最终验收。
- 原宽幅测试`ecommerce_c39fcf656da54463b1b54b61da86332e`对应Comfy推理`d61e7061-f71a-4032-b00c-320a9e5fda32`，已发送带该ID的定向`/interrupt`。编码阶段未及时响应；无其他Comfy排队任务。08:14实测GPU100%、显存15501MiB；不要机械重复提交。
- 调整后的宽幅任务`ecommerce_24395b306fc24ac997e5800f1635dbad`已提交，排在旧任务后；新的边缘延展方图控制请求由exec会话41851运行，也在上游队列等待。它们可能在手动重启后报错，确认服务恢复后按保存快照重提交即可。
- 自动审批拦截了同时停止临时源码服务并重启Comfy进程的命令，工具只返回blocked by policy；被拦截的整条命令没有执行，Comfy7960和QwenAPI8284仍为原进程，不得声称已重启。已异步询问用户是否手动重启，等待其答复/实际端口恢复。
- `.codex-tmp/lookbook-qwen-framing/`保存原任务提示词快照、测试画布ID、各task-id、`grid-before-size-fix.json`（已完成的故事与镜头，可避免再解析）、中间结果、源码日志。独立读取/生成用户素材时使用`account_scope('a0a7851b20ec4650874aaf44215bac45')`，否则素材URL会解析到管理员目录而不携带图片。
- `installed-backend-state.json`与`installed-backend.pid`是启动临时3044前保存的运行标记；已核验3000安装后端仍存活并恢复其运行标记。临时3044保留等待恢复验证，最终收尾时仅关闭本任务的源码进程，再核对安装后端运行标记。新分支`fix/qwen21-prompt-framing`；不发布或构建全量安装包。

以下为上一轮连接故障的已完成记录。

验收标准：配置Key和免密loopback本地Qwen均进入Lookbook路由；远程免密平台仍不可调用；服务离线或鉴权失败在故事生成前给出明确错误；从画布Lookbook节点提交真实Qwen生成，任务成功且图片显示在输出节点。

实际故障证据：用户已配置Key，保存地址为`http://127.0.0.1:8192`。原三次任务于2026-10-14 23:18–23:29失败，报`/images/edits`的`All connection attempts failed`；当前服务进程启动时间为23:41:45。当前同一Key查询`/v1/models`返回200，源码及已安装客户端真实生图均成功。因此故障属于本地服务连接不可用，不是未配置Key；初步发现的免密筛选问题是另外一项缺陷。

主要修改：

- `main.py`：本地Qwen默认端口8192，保留用户已有地址；统一本地Qwen判定，保留带Key鉴权及本机请求绕过代理；修复电商/Lookbook免密路由筛选。
- 在电商/Lookbook任务排队前用实际保存地址及Key检查`/v1/models`，5秒超时；连接失败提示具体地址与启动/端口检查，401/403单独提示Key验证失败。其他平台不额外探测。离线不进入故事和图片生成。
- `tests/test_local_qwen_image_provider.py`：覆盖带Key与无Key路由、远端无Key与禁用平台、保存端口及/v1重复处理、代理绕过、预检连接/鉴权/HTTP错误及排队前拒绝。

真实验收：

- 新建独立画布“Qwen2.1 Lookbook 实际生成验证”，ID `35abc87c41b54814aca50134ebc319ce`，没有修改用户原画布。
- 浏览器实际创建Lookbook和图片节点，上传原失败任务的人物参考并拖线到人物端口，选择`local-qwen-image` / `qwen-image-2.1-UC-Q6_K.gguf`，实际点击生成。单张1:1、1K，联网研究关闭，保留质检。
- 源码端口3043任务`ecommerce_4ca1bdeb7e9f494dbcf96fe510e90273`成功，图片`SHIYIN-000107-20261014.png`已出现在Output，真实生图约120秒、质检88分通过。
- 已安装端口3000使用同一参考和已生成规划提交对照任务`ecommerce_ba2fd455c7ca45b393256d885d35d852`成功，图片`SHIYIN-000108-20261014.png`保留。该次质检未达标，但生图调用成功，图片没有丢失。
- 修复后预检代码使用实际保存Key与8192服务再次调用成功。无需更改或重填用户Key。
- 截图与结果摘要保存在`.codex-tmp/lookbook-qwen-real/`；生成图片与测试画布保存在已安装软件当前登录账号的数据目录。
- 实测结束后关闭临时3043源码服务，恢复3000安装后端的运行标记。已在3000重新打开测试画布，确认人物参考、连接线、Qwen参数、Output图片及88分质检结果保存后仍显示；截图`installed-canvas-success.jpg`，浏览器保留该画布。

验证限制：额外电商测试筛选首次包含前端契约类，该类依赖仓库已删除的`static/gpt-chat.html`而setup失败；随后限定相关后端测试8项全部通过。未修复无关旧测试依赖。后台硬件诊断线程有原有编码错误，不影响本次生成。

缓存检查：`.build`14.17GiB、`.codex-tmp`11.40GiB，均低于20GiB，无需清理。用户已有未跟踪`tools/smoke-desktop-bootstrap.ps1`及`本地资料/运行日志/历史后端/`保持原样、不提交。
