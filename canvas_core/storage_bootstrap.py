from pathlib import Path

from .data_layout import DataLayout
from .database import CanvasDatabase
from .storage_upgrade import compact_pending_databases
from .accounts import AccountStore
from .account_storage import AccountStorageRegistry, ScopedDataLayoutProxy, ScopedDatabaseProxy
from .migration import LegacyMigrator
from .maintenance import MaintenanceManager
from .paths import APP_PATHS
from .secrets import SecretStore
from .dwpose_models import DWPoseModelManager
from .depth_models import DepthModelManager
from .person_depth_components import PersonDepthComponentManager
from .video_depth_runtime import probe_video_depth_capabilities


ADMIN_DATA_LAYOUT = DataLayout.from_app_paths(APP_PATHS)
ADMIN_DATA_LAYOUT.ensure()
# 上次运行已完成迁移的库在开始服务前整理空闲页；旧宿主不等待心跳，函数自身会跳过。
try:
    STORAGE_COMPACTION_REPORT = compact_pending_databases(APP_PATHS.data_root)
except Exception as _compaction_error:  # noqa: BLE001 - 整理失败不能阻止启动
    STORAGE_COMPACTION_REPORT = [{"error": str(_compaction_error)[:300]}]
    print(f"数据库空间整理失败，已跳过：{_compaction_error}", flush=True)

MAINTENANCE = MaintenanceManager(ADMIN_DATA_LAYOUT)
MAINTENANCE_REPORT = MAINTENANCE.latest_report()
MAINTENANCE.start()

SQLITE_CONNECTION_REUSE_ENABLED = True
ADMIN_DATABASE = CanvasDatabase(ADMIN_DATA_LAYOUT.database_file, reuse_connections=SQLITE_CONNECTION_REUSE_ENABLED)
ADMIN_DATABASE.initialize()

MIGRATION_REPORT = LegacyMigrator(APP_PATHS, ADMIN_DATA_LAYOUT, ADMIN_DATABASE).run()

SECRET_STORE = SecretStore(ADMIN_DATABASE)
_legacy_secret_files = sorted(ADMIN_DATA_LAYOUT.backups.glob("migration-*/legacy-root/API/.env"))
_legacy_secret_files.append(ADMIN_DATA_LAYOUT.secret_env)
SECRET_MIGRATION_REPORT = SECRET_STORE.import_env_files(_legacy_secret_files)
SECRET_STORE.load_into_environ()

ACCOUNT_STORE = AccountStore(APP_PATHS.data_root)
ACCOUNT_STORE.initialize()
DWPOSE_MODEL_MANAGER = DWPoseModelManager(ACCOUNT_STORE.system_root / "models" / "dwpose")
DEPTH_MODEL_MANAGER = DepthModelManager(ACCOUNT_STORE.system_root / "models" / "depth")
PERSON_DEPTH_COMPONENT_MANAGER = PersonDepthComponentManager(
    ACCOUNT_STORE.system_root / "components" / "person-depth"
)
VIDEO_DEPTH_MODEL_MANAGER = PersonDepthComponentManager(
    ACCOUNT_STORE.system_root / "components" / "video-depth",
    manifest_path=Path(__file__).with_name("video_depth_manifest.json"),
    component_name="video-depth",
    display_name="深度视频模型",
    lan_path="video-depth",
    smoke_runner=lambda _command, _root: None,
)
VIDEO_DEPTH_RUNTIME_MANAGER = PersonDepthComponentManager(
    ACCOUNT_STORE.system_root / "components" / "video-depth-runtime",
    manifest_path=Path(__file__).with_name("video_depth_runtime_manifest.json"),
    component_name="video-depth-runtime",
    display_name="深度视频运行时",
    lan_path="video-depth-runtime",
    capability_provider=probe_video_depth_capabilities,
    smoke_runner=lambda command, root: __import__(
        "canvas_core.video_depth", fromlist=["smoke_video_depth_runtime"]
    ).smoke_video_depth_runtime(command, root, VIDEO_DEPTH_RUNTIME_MANAGER.capabilities),
)
CUTOUT_RUNTIME_MANAGER = PersonDepthComponentManager(
    ACCOUNT_STORE.system_root / "components" / "cutout-runtime",
    manifest_path=Path(__file__).with_name("cutout_runtime_manifest.json"),
    component_name="cutout-runtime",
    display_name="透明图片抠图运行时",
    lan_path="cutout-runtime",
    smoke_runner=lambda _command, _root: None,
)
ACCOUNT_STORAGE = AccountStorageRegistry(ACCOUNT_STORE, ADMIN_DATA_LAYOUT, ADMIN_DATABASE, reuse_connections=SQLITE_CONNECTION_REUSE_ENABLED)
DATA_LAYOUT = ScopedDataLayoutProxy(ACCOUNT_STORAGE)
DATABASE = ScopedDatabaseProxy(ACCOUNT_STORAGE)
