# AI片场

统一画布功能节点 `type:aiSet`，独立可编辑片场，工程保存在节点的 `aiSetProject`；语音功能按用户要求暂不开发。

## 功能和数据

- 38种场景模板与65类程序化构件（实际数量由 `core.mjs` 的 `templates/catalog` 导出为准），支持名称/分类检索、收藏、个人模板和组合库、GLB导入/导出；使用本地几何与自己的模板，不包含TapNow原版素材或引擎。
- 65×65地形网格，支持抬高、降低、平整、平滑、材质、水域笔刷和水位；动态水面、雨雪、风、昼夜与曝光。笔刷每笔形成一次撤销。
- 道路、墙体、围栏、河道逐点绘制；建筑门窗开洞、剖开屋顶、室内布置、组合拖动。支持步行和自由飞行取景，WASD移动、Q/E升降、Shift加速。
- 角色自主生活、生活地点、静态障碍A*绕行、动态人群分离，手工动线优先；站走跑坐招手跳舞指向动作；10个关节的多关键帧轨道与GLB动画输出。
- 事件排戏、对白、场次快照、按剧本拆场；相机起终点/多关键帧、手持记录/扰动、角色跟拍、依据事件和机位自动剪辑。
- 干净PNG、分镜图组、H.264 MP4、场次顺序拼接和可选对白字幕；生成图片节点，或图片→视频生成链；生成接口与模型沿用本项目配置。
- 后端账号隔离版本（每工程保留40份手动版本）、50MB内容寻址GLB资产、限时只读分享/手机控制、即时撤销。分享承载在当前软件后端，需要电脑保持运行且网络可达，不会自动发布到第三方托管平台。
- 真实街区：Photon检索地名，OSM bbox按选定经纬度读取小区域的建筑轮廓/道路；也可导入OSM/Overpass JSON。显示并在导出中保留OSM署名，API暂不可用时可离线导入。
- AI使用read/edit/template/terrain/navigate/autoEdit/finish工具，只修改草稿；预览后应用/放弃，取消与错误不改变原场景；不执行模型代码。

## 源码和协议

- `core.mjs`：向后兼容工程、原子事务与采样；`world.mjs`：地形、导航、生活、分离、插值、自动剪辑。
- `library.mjs/geometry.mjs/environment.mjs/assets.mjs/maps.mjs`：场景库、构件、水体天气、模型与地图。
- `panels.mjs/workbench.mjs`：编辑面板、录帧与宿主；`shared.mjs`：不需要登录的限时授权查看/手机控制界面。
- `canvas_core/ai_set_service.py`：`/api/ai-set/*` 继承账号鉴权；`/ai-set/public/<随机令牌>/*` 仅放行该链接授权的工程和模型，不暴露其他文件、配置或账号数据。控制指令只允许镜头和播放，队列有上限和确认。
- `static/js/ai-set-node.js`：严格同源且限定iframe来源的宿主通信；不从独立页面草稿串入其他节点。

上限：600对象、100角色动线点、48镜头、12场次、300秒成片、8MB工程、100MB视频。复杂几何、资产大小和本机GPU性能仍会影响实时帧率。动作与人群使用本地确定性预演，不声称为上游专有物理/社会模拟。

## 构建与验证

```powershell
npm run ai-set:build
npm run ai-set:test
python -m pytest tests/test_ai_set_service.py -q
node --test tests/ai-set-extended-browser.test.mjs
```

最后一项使用本机候选冻结后端，默认 `本地资料/产出/验证输出/ai-set/backend-final/canvas-backend.exe`，可设置 `AI_SET_CANDIDATE`。通过独立测试账号/data运行，不读写真实用户工程。候选可用 `tools/patch-ai-set-backend.py <当前后端> <新输出>` 构建，逐项保证原有冻结模块保留，仅增加AI片场模块和注册入口；不得替换为其他任务的旧后端。

资源构建使用固定Three.js r160 addons，来源与SHA在 `third_party/three-r160-addons/manifest.json`，MIT许可一并保留。地图服务可通过 `AI_SET_GEOCODER_URL`（Photon协议）和 `AI_SET_OVERPASS_URL`（Overpass协议）切换到自建/商业服务。检索仅按用户点击发起、缓存并限速；不做自动补全或批量扫描。

原理与验收见[任务326](../../开发任务/326-AI片场Cinemap分析与节点开发.md)。上游公开客户端证据保存在忽略的研究目录，不进入应用发布。
