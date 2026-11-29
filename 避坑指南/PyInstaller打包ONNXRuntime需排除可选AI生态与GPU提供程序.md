# PyInstaller 打包 ONNX Runtime 需排除可选 AI 生态与 GPU 提供程序

## 问题现象

在安装了 Torch、Transformers、Pandas、PyArrow 等大量开发包的 Python 环境中，只要 PyInstaller 分析 `onnxruntime`，就可能沿着 ONNX Runtime 的可选调试和 Transformers 引用扫描整套 AI 生态。表现为：

- 构建从几十秒拖到两分钟以上；
- 日志出现大量 Torch、Transformers、SciPy、Pandas 模块；
- 分析子进程在导入 `pyarrow.parquet` 时崩溃；
- 即使业务固定使用 CPU，构建器仍收集约 298 MB 的 `onnxruntime_providers_cuda.dll` 和 TensorRT DLL；
- 安装态体积无意义增大，并出现 CUDA/cuDNN 缺失警告。

## 本项目解决方式

1. 在 `canvas-backend.spec` 的 `excludes` 中明确排除 DWPose 不使用的可选生态：Torch、Transformers、ONNX Runtime Experimental/Transformers、Pandas、PyArrow、SciPy、Matplotlib、Numba、TensorFlow、TensorBoard。
2. 保留 `onnxruntime`、`onnxruntime.capi._pybind_state`、NumPy 和 OpenCV 的必要隐藏导入。
3. `Analysis` 完成后从最终二进制清单中仅剔除 `onnxruntime_providers_cuda.dll` 和 `onnxruntime_providers_tensorrt.dll`。
4. 必须保留 `onnxruntime.dll`、`onnxruntime_pybind11_state.pyd` 和 `onnxruntime_providers_shared.dll`，否则 CPUExecutionProvider 可能无法加载。
5. 构建后不要只检查启动；必须用打包后的 `canvas-backend.exe` 加载真实 ONNX 模型并完成一次推理。

## 已验证结果

- 排除前后端目录约 `545,602,140` 字节。
- 排除后后端目录约 `232,145,956` 字节。
- 打包后端在空数据目录中成功通过腾讯国内镜像自动下载两模型。
- 打包后端使用 CPUExecutionProvider 对真实人物图推理成功并正常退出。

## 后续注意

升级 ONNX Runtime 后，先检查 `onnxruntime/capi` 文件名是否变化。如果 CPU 核心库名称发生变化，应同步更新构建规格并重复真实模型推理，不能仅依据 PyInstaller 构建成功判断可用。

2026-09-17 接入 SAM 抠像后，主后端已实际使用 Torch 和 Transformers，不能再整体排除这两项。保留 ONNX 可选模块及无关训练/音视频依赖的排除规则；SAM 的权重文件名和冻结推理验证见 [SAM 抠像源码正常但安装版失败](SAM抠像源码正常但安装版失败.md)。
