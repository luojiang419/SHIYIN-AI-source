# Atlas 局部编辑：参考图类型与半透明补丁读取

## data URL 素材被通用生图接口过滤

表现：任务记录里有 3 张参考图，提示词也显示参考数量为 3，但模型生成无关插画。任务状态仍为 succeeded。

根因：`main.py` 的 `execute_ai_image_batch` 会先调用 `image_references`；`is_image_reference` 优先检查 `kind/mime`，缺失时只用 URL 文件扩展名识别。data URL 没有 `.png` 后缀，且本次实验请求漏传类型，导致实际进入模型的素材数量为 0。结果 params 仍保留原始 refs，不足以证明已经传图。

解决：每张 data URL 素材明确提供 `kind="image"` 和 `mime="image/png"`。提交前用宿主过滤规则核对实际数量及图号顺序，不能仅验证 UI 输入数量。

验证：任务 `canvas_img_3bbdca8a691d439f9c7120fb150d52de` 与 `canvas_img_f5c58db3a4224d8c97f3b6a6bb5ccd2a` 有效参考为 0；修正后的 `canvas_img_d69933e1f85047db8b5e09cf87358d84` 与 `canvas_img_afe0faf9cdb74143b0da2c89be053983` 均为 3，真实参考编辑正常。

## RGBA PNG 无损，但浏览器读取会量化颜色

表现：Python 与浏览器使用相同补丁、相同蒙版和合成公式，导出后仍有 917 个边缘像素相差 1 个色阶。

根因：RGB 与 alpha 打包为 RGBA PNG 后，通过浏览器 `drawImage/getImageData` 读取，会经历预乘和反预乘，半透明边缘的原始颜色通道发生舍入。PNG 文件无损并不等于画布读回颜色数组完全不变。

解决：颜色保存为不透明 RGB PNG，蒙版保存为不透明灰度 PNG；分别解码后，将蒙版灰度写入工作数组 alpha，再由统一像素合成内核运算。持久化同样分开保存两者，不反复从半透明画布回读原始补丁。

验证：`deep-review.html` 修正前真实导出差异 917px，最大通道误差 1；修正后导出 770×884 PNG 与 Python 合成差异 0px，最大通道误差 0；真实候选交替替换 100 次无累积差异。

证据：`.codex-artifacts/atlas-local-edit-demo/deep-validation-20261015/`；任务 `开发任务/243-重构视界非破坏局部编辑方案与演示.md`。本条记录实验已验证的解法，不代表正式界面已经接入。
