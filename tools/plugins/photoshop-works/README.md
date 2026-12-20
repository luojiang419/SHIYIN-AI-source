# SHIYING Photoshop 作品与拆层

## 安装与使用

Windows 版采用 CEP 9 及以上、Photoshop 21.0 及以上宿主声明，目标为 Photoshop 2020 至仍支持 CEP 的版本。当前实测宿主为 Photoshop 2026 27.2。与原有 UXP 资产库连接器独立。

1. 运行 SHIYING-Photoshop-Works-1.0.2.exe，安装到当前用户的 `%APPDATA%\Adobe\CEP\extensions\cn.shiying.works`。Windows 已安装应用中可卸载。ZXP 使用自签名证书，不修改 Adobe 调试注册表。
2. 启动带 Photoshop 账号联动功能的 SHIYING 桌面端，重启 Photoshop。在「窗口 → 扩展功能（旧版）」打开「SHIYING 作品与拆层」。如果没有此菜单，检查 Photoshop 的增效工具首选项中是否允许旧版扩展，并确认当前宿主支持 CEP。
3. 插件自动跟随本机桌面画布账号，右上角显示当前账号。仅需在画布登录，浏览器登录不影响插件。切换账号或退出后，面板会在下一次检查时清空原作品。可搜索、刷新、加载更多作品。双击置入当前文档，没有文档时打开原图。
4. 选作品后点「一键拆分作品」会新建分层文档。选 PS 像素层或智能对象后点「一键拆解 PS 当前图层」会在原文档建立图层组，保留并隐藏源层。提交后请保持文档和选中层不变。按需保存为 PSD。

## 数据与限制

画布桌面启动时在当前 Windows 用户的 %LOCALAPPDATA%/SHIYING/PhotoshopWorks/connection.json 发布端口和进程级插件凭据。插件只访问本机回环地址，由画布核对当前桌面身份。不要分享这个文件。插件无需读取登录 Cookie，连接仅开放作品、预览、运行时模型目录和香蕉 3 专用拆层等必要接口。模型密钥留在画布。默认 SHIYING gemini-nano-banana-3-c，可选 Grsai nano-banana-3。每次拆解提交一次整幅图片，按平台计费。模型异常或缺少有效透明像素时停止，不自动切换计费平台。

使用完整画幅对齐，当前支持最多 16777216 像素。普通背景采用边界颜色扩散，复杂纹理和被遮挡内容可能无法还原。透明底不额外补背景。真实 Alpha 的连通主体最多分为 32 组，接触的物体可能合并。生成结果为像素层，智能对象本身和滤镜由原层保留。

## 构建与验收

使用 Python 3、Inno Setup 6 和 Adobe ZXPSignCmd，后两者放入 PATH，或通过 ZXP_SIGN_CMD 指定签名工具绝对路径。运行 `python tools/plugins/photoshop-works/build.py`，输出到本地资料/Photoshop插件。默认使用一次性自签名证书，指定 ZXP_CERT 与 ZXP_PASSWORD 可用自有证书。构建会提取重构视界 split.js 的 separate 函数，并验证包和解压目录签名。安装器不含画布后端，目标机器需有匹配的画布版本。

验收时先用隔离账号加载自制样图，检查缩略图、置入与拆分，确认图层组数量、位置、原层可见性，移动一个对象并读回坐标。拒绝不透明结果时原图应保持不变。实测记录见[任务 368](../../../开发任务/368-Photoshop作品与原生拆层.md)。
