import argparse
from pathlib import Path

from platform_backup import create_snapshot


def main():
    parser = argparse.ArgumentParser(description="备份 SHIYING 平台数据")
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--backup-dir", type=Path, required=True)
    parser.add_argument("--retain", type=int, default=14)
    args = parser.parse_args()
    snapshot, manifest = create_snapshot(args.data_dir, args.backup_dir, args.retain)
    print(f"备份已完成：{snapshot}，数据库 {len(manifest['databases'])} 个，文件 {manifest['files']} 个")


if __name__ == "__main__":
    main()
