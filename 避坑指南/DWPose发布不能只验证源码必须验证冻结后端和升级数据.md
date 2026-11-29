# DWPose 发布不能只验证源码，必须验证冻结后端和升级数据

## 现象

开发机 Python 直接推理成功，但用户安装包仍可能缺 ONNX Runtime、OpenCV DLL，或升级时重复下载/删除模型。

## 根因

PyInstaller 的模块收集、动态库裁剪、安装器目录替换和用户数据保留都不参与普通源码单元测试。构建环境还可能残留 GPU Provider，使分析日志出现 CUDA/TensorRT 依赖噪声。

## 正确做法

- 使用最终 PyInstaller 后端启动真实 HTTP 服务，以真实人物图验证鉴权、模型加载、推理、响应头和非空 PNG。
- 分别测试已有模型复用与空目录真实下载，不能只测其中一种。
- 检查最终 stage 文件，而不是根据 PyInstaller 分析日志判断；CPU 包不应包含 CUDA/TensorRT/cuDNN/cuBLAS/nvinfer。
- 用旧版安装目录执行真实覆盖升级，对比模型哈希、大小和时间戳。
- 固定已验证的核心数值/推理依赖版本。
- 发布说明修改后必须重新封装并再次运行门禁，最终 SHA-256 以最后一次安装包为准。

## 本轮基线

NumPy 2.4.4、ONNX Runtime 1.27.0、OpenCV Headless 4.13.0.92、Python 3.12.7、PyInstaller 6.19.0；最终 v1.0.154 安装包 SHA-256 为 `4903583293f1648f461a3b39bfb5f4acd48b0eeaa3b3a9919519de3b45a0c9a6`。
