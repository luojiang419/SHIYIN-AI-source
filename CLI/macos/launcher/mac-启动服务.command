#!/bin/bash
# 修复权限并启动服务
# 双击运行即可

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
cd "$ROOT_DIR"

echo "============================================"
echo "   ComfyUI-API-Modelscope"
echo "============================================"
echo ""
echo "修复权限中..."

# 移除安全限制（只针对实际存在的文件类型）
xattr -r -d com.apple.quarantine CLI/macos/launcher/*.command CLI/macos/jimeng/*.command 2>/dev/null
xattr -r -d com.apple.quarantine main.py 2>/dev/null

# 设置执行权限（修正：原脚本引用了不存在的 启动服务.command/启动服务.py）
chmod +x CLI/macos/launcher/*.command CLI/macos/jimeng/*.command 2>/dev/null
chmod +x main.py 2>/dev/null

echo "权限已修复！"
echo ""

PORT="${CANVAS_PORT:-7777}"

echo "正在启动服务..."
echo "本机访问： http://127.0.0.1:$PORT/"
echo "============================================"
echo ""

# 优先使用 Homebrew Python，避免部分工具管理的 Python 签名问题
if [ -x /opt/homebrew/bin/python3 ]; then
    /opt/homebrew/bin/python3 main.py --port "$PORT"
elif [ -x /usr/local/bin/python3 ]; then
    /usr/local/bin/python3 main.py --port "$PORT"
elif command -v python3 >/dev/null 2>&1; then
    python3 main.py --port "$PORT"
else
    echo "错误：找不到 Python3，请先安装 Python 3.10+："
    echo "https://www.python.org/downloads/"
    read -p "按 Enter 键退出..."
    exit 1
fi
