# 功能插件开发索引

| 插件 | 源码与说明 | 用途 |
| --- | --- | --- |
| Blender Bridge | [blender-addon](blender-addon/README.md) | 3D 导演台，相机同步、渲染及 Windows 安装辅助 |
| Chrome 素材采集 | [chrome-local-asset-importer](chrome-local-asset-importer/README.md) | 浏览器素材导入 |
| 可灵网页桥接 | [chrome-kling-bridge](chrome-kling-bridge/README.md) | 可灵网页授权与生成桥接 |
| Photoshop 作品与拆层 | [photoshop-works](photoshop-works/README.md) | Windows CEP 安装器、作品浏览、原生图层拆分 |
| Photoshop 连接器 | [photoshop-asset-connector](photoshop-asset-connector/README.md) | Photoshop 素材与画布互联 |

源码统一放本目录；安装版仍使用 `app/connectors/chrome`、`photoshop`、`blender`，可灵的浏览器发行资源仍在 `static/extensions/`。这些是发布布局，修改插件后按对应插件说明核对发行副本，不直接移动发布布局。

调用方：`tools/build-installer.ps1`、`tools/build-macos.sh`、`installer/shiyin_ai.iss`、`canvas_core/blender_bridge.py`。源码模式与安装模式分别查找对应插件位置。

验证入口（在项目根目录运行）：

```powershell
python -m pytest tests/test_blender_installer.py tests/test_blender_director_canvas.py -q
powershell -NoProfile -ExecutionPolicy Bypass -File tests/windows/Test-SHIYINBlenderAddonInstaller.ps1
node tests/support/kling_web_bridge_extension_check.cjs
node tests/support/kling_submit_guard.cjs
```

[相关 Topaz 开发文档](../../文档/开发指南/功能插件/README.md) · [项目总索引](../../文档/README.md)
