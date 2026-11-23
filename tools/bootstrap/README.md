# Python 环境引导工具

[get-pip.py](get-pip.py) 是从项目根目录归档的上游 pip 引导脚本，保持内容不变。仅在目标 Python 缺少 pip 时使用：

```powershell
python tools/bootstrap/get-pip.py
```

日常依赖安装使用 `python -m pip install -r config/requirements.txt`，不重复运行引导脚本。
