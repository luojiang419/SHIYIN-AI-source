# SHIYING 平台 MCP

在管理员电脑上使用 Python 3.12 创建独立虚拟环境，并安装本目录的 `requirements.txt`。在服务端管理控制台的“智能体接入”中签发权限范围合适的个人访问令牌。将令牌存放在当前 Windows 账号可读取的文件中。

```powershell
python -m venv .venv
& .venv/Scripts/python.exe -m pip install -r requirements.txt
```

在 Codex 的 MCP 配置中指定解释器、脚本和令牌文件。以下路径需按实际工作树调整。

```toml
[mcp_servers.shiying]
command = "E:/APP/SHIYIN-AI/worktrees/SHIYIN-Platform/tools/mcp/shiying-platform-mcp/.venv/Scripts/python.exe"
args = ["E:/APP/SHIYIN-AI/worktrees/SHIYIN-Platform/tools/mcp/shiying-platform-mcp/server.py"]
env = { SHIYING_BASE_URL = "https://studio.example.com:8443", SHIYING_TOKEN_FILE = "C:/Users/<you>/.shiying/token" }
```

公司内网使用私有 CA 时，可在环境中设置 `SHIYING_CA_FILE` 指向 CA 证书。服务以 stdio 运行。连接后先调用 `platform_whoami`，确认令牌、平台名称和权限。

`SHIYING_BASE_URL` 必须指向独立管理端口；本机测试为 `http://127.0.0.1:3371`。美工端口不再提供智能体接口。管理页中的连接示例会自动使用当前管理站点地址。

接口文档位于平台的 `/api/agent/v1/openapi.json`。该端点同样需要 Bearer 令牌。操作细节见[智能体指南](AGENT_GUIDE.md)。[MCP 官方 Python SDK](https://github.com/modelcontextprotocol/python-sdk)
