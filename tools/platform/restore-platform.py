import argparse
from pathlib import Path

from platform_backup import restore_snapshot


def main():
    parser = argparse.ArgumentParser(description="恢复 SHIYING 平台数据到空目录")
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    args = parser.parse_args()
    manifest = restore_snapshot(args.snapshot, args.data_dir)
    print(f"恢复已完成：{args.data_dir}，数据库 {len(manifest['databases'])} 个，文件 {manifest['files']} 个")


if __name__ == "__main__":
    main()
