from __future__ import annotations

import json
import sqlite3
import uuid
from pathlib import Path

from fastapi import HTTPException

from ..accounts import AccountIdentity, AccountStore, now_ms
from .media import PREFIX, MediaBlob, PlatformMedia
from .store import PlatformStore


class AssetLibrary:
    def __init__(self, store: PlatformStore, media: PlatformMedia, accounts: AccountStore) -> None:
        self.store = store
        self.media = media
        self.accounts = accounts
        self.brand = media.config.brand_id

    def seed(self, specs: list[tuple[str, str]]) -> None:
        timestamp = now_ms()
        with self.store.write() as db:
            for sort, (key, name) in enumerate(specs):
                db.execute(
                    "INSERT INTO asset_categories(brand_id,id,spec_key,name,sort,created_at,updated_at) "
                    "VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
                    (self.brand, f"public_{key}", key, name, sort, timestamp, timestamp),
                )

    def _category(self, db, category_id: str):
        row = db.execute(
            "SELECT * FROM asset_categories WHERE brand_id=? AND id=? AND deleted_at IS NULL", (self.brand, category_id),
        ).fetchone()
        if not row:
            raise HTTPException(404, "公共分类不存在")
        return row

    def categories(self, include_archived: bool = False) -> list[dict]:
        with self.store.read() as db:
            return [dict(row) for row in db.execute(
                "SELECT * FROM asset_categories WHERE brand_id=? AND (? OR deleted_at IS NULL) ORDER BY sort,id",
                (self.brand, include_archived),
            )]

    def update_category(self, category_id: str = "", *, name: str | None = None, sort: int | None = None,
                        archived: bool = False) -> dict:
        timestamp = now_ms()
        try:
            with self.store.write() as db:
                if not category_id:
                    category_id = f"public_{uuid.uuid4().hex[:16]}"
                    row = db.execute(
                        "INSERT INTO asset_categories(brand_id,id,name,sort,created_at,updated_at) "
                        "VALUES(?,?,?,?,?,?) RETURNING *",
                        (self.brand, category_id, clean_name(name or "", "新分类"), sort or 0, timestamp, timestamp),
                    ).fetchone()
                else:
                    self._category(db, category_id)
                    row = db.execute(
                        "UPDATE asset_categories SET name=coalesce(?,name),sort=coalesce(?,sort),deleted_at=?,updated_at=? "
                        "WHERE brand_id=? AND id=? RETURNING *",
                        (clean_name(name, "分类") if name is not None else None, sort, timestamp if archived else None,
                         timestamp, self.brand, category_id),
                    ).fetchone()
        except sqlite3.IntegrityError as exc:
            raise HTTPException(409, "已存在同名公共分类") from exc
        return dict(row)

    def prepare(self, source, filename: str, mime: str = "") -> tuple[MediaBlob, str]:
        blob = self.media.store_image(source, mime)
        name = clean_name(Path(filename.replace("\\", "/")).stem, "素材")
        return blob, name

    def submit(self, parts: list[tuple[MediaBlob, str]], identity: AccountIdentity, category_id: str,
               *, note: str = "", tags: list[str] | None = None, submission_id: str = "") -> list[dict]:
        timestamp = now_ms()
        result = []
        with self.store.write() as db:
            self._category(db, category_id)
            for blob, name in parts:
                if submission_id:
                    prior = db.execute("SELECT * FROM asset_items WHERE brand_id=? AND owner_account_id=? AND submit_note=? AND media_sha=?",
                                       (self.brand, identity.account_id, note, blob.sha)).fetchone()
                    if prior:
                        result.append(self._public(prior, identity))
                        continue
                own_pending = " OR (owner_account_id=? AND category_id=? AND status='pending')" if not identity.is_admin else ""
                values = (self.brand, blob.sha, identity.account_id, category_id) if own_pending else (self.brand, blob.sha)
                existing = db.execute(
                    f"SELECT * FROM asset_items WHERE brand_id=? AND media_sha=? AND (status='approved'{own_pending}) "
                    "ORDER BY status ASC LIMIT 1", values,
                ).fetchone()
                if existing:
                    duplicate=self._public(existing, identity, owner_name=identity.display_name or identity.account
                                           if existing["owner_account_id"] == identity.account_id else None)
                    result.append({**duplicate,"duplicate":True})
                    continue
                asset_id = uuid.uuid4().hex
                status = "approved" if identity.is_admin else "pending"
                row = db.execute(
                    "INSERT INTO asset_items(id,brand_id,category_id,status,owner_account_id,media_sha,ext,width,height,bytes,"
                    "name,tags_json,meta_json,phash,submit_note,reviewed_by,reviewed_at,created_at,updated_at) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *",
                    (asset_id, self.brand, category_id, status, identity.account_id, blob.sha, blob.ext, blob.width, blob.height,
                     blob.size, name, json.dumps(tags or [], ensure_ascii=False), "{}", blob.dhash, note,
                     identity.account_id if identity.is_admin else None, timestamp if identity.is_admin else None, timestamp, timestamp),
                ).fetchone()
                self.media.add_reference(db, f"asset:{asset_id}", blob, identity.account_id,
                                         "public" if identity.is_admin else "private")
                result.append(self._public(row, identity, owner_name=identity.display_name or identity.account))
        return result

    def _public(self, row, identity: AccountIdentity, owner_name: str | None = None) -> dict:
        owner = row["owner_account_id"]
        url = f"{PREFIX}{row['media_sha']}.{row['ext']}"
        status = row["status"]
        item = {
            "id": row["id"], "category_id": row["category_id"], "name": row["name"],
            "kind": "image", "type": "image", "url": url, "thumbnail_url": url + "?w=400",
            "width": row["width"], "height": row["height"], "size": row["bytes"], "bytes": row["bytes"],
            "created_at": row["created_at"], "updated_at": row["updated_at"],
            "scope": "public" if status == "approved" else "mine", "owner_name": owner_name or "",
            "review_status": status, "tags": json.loads(row["tags_json"]),
            "can_withdraw": status == "pending" and owner == identity.account_id,
        }
        if owner == identity.account_id or identity.is_admin:
            item.update(submit_note=row["submit_note"], review_note=row["review_note"])
        if identity.is_admin:
            item["owner_account_id"] = owner
        classification = json.loads(row["meta_json"]).get("classification")
        if classification is not None:
            item["classification"] = classification
        return item

    def _owners(self) -> dict:
        return {item["id"]: item["display_name"] for item in self.accounts.list_accounts()}

    def merged(self, personal: dict, identity: AccountIdentity) -> dict:
        with self.store.read() as db:
            categories = db.execute(
                "SELECT * FROM asset_categories WHERE brand_id=? AND deleted_at IS NULL ORDER BY sort,id", (self.brand,),
            ).fetchall()
            rows = db.execute(
                "SELECT * FROM asset_items WHERE brand_id=? AND "
                "(status='approved' OR (status IN ('pending','rejected') AND owner_account_id=?)) "
                "ORDER BY created_at DESC,id DESC", (self.brand, identity.account_id),
            ).fetchall()
        names = self._owners()
        public = [
            {"id": row["id"], "spec_key": row["spec_key"], "name": row["name"], "scope": "public", "type": row["type"],
             "items": []}
            for row in categories
        ]
        by_id = {item["id"]: item["items"] for item in public}
        for row in rows:
            if row["category_id"] in by_id:
                by_id[row["category_id"]].append(self._public(row, identity, names.get(row["owner_account_id"], "已注销用户")))
        return {
            **personal, "active_library_id": "public", "categories": public,
            "libraries": [{"id": "public", "name": "公共素材库", "readonly_for_user": True, "categories": public},
                          *personal.get("libraries", [])],
        }

    def list(self, identity: AccountIdentity, *, mine=False, status: str = "", category: str = "",
             owner: str = "", cursor: str = "", limit: int = 60) -> dict:
        if not mine and not identity.is_admin:
            raise HTTPException(403, "仅管理员可以查看审核队列")
        account = identity.account_id if mine else owner
        names = self._owners()
        with self.store.read() as db:
            start = (2**63 - 1, "")
            if cursor:
                row = db.execute("SELECT created_at,id FROM asset_items WHERE brand_id=? AND id=?", (self.brand, cursor)).fetchone()
                if not row:
                    raise HTTPException(400, "分页游标无效")
                start = tuple(row)
            rows = db.execute(
                "SELECT * FROM asset_items WHERE brand_id=? AND (?='' OR owner_account_id=?) AND (?='' OR status=?) "
                "AND (?='' OR category_id=?) AND (created_at,id)<(?,?) ORDER BY created_at DESC,id DESC LIMIT ?",
                (self.brand, account, account, status, status, category, category, *start, limit + 1),
            ).fetchall()
            public = db.execute("SELECT * FROM asset_items WHERE brand_id=? AND status='approved'", (self.brand,)).fetchall() if not mine and identity.is_admin else []
        items = []
        for row in rows[:limit]:
            item = self._public(row, identity, names.get(row["owner_account_id"], "已注销用户"))
            if public and row["status"] == "pending":
                phash = int(row["phash"], 16)
                matches = [value for value in public if (phash ^ int(value["phash"], 16)).bit_count() <= 6]
                item["similar"] = [self._public(value, identity) for value in matches[:4]]
            items.append(item)
        return {"items": items, "next_cursor": rows[limit - 1]["id"] if len(rows) > limit else None}

    def pending_count(self) -> int:
        with self.store.read() as db:
            return db.execute("SELECT count(*) FROM asset_items WHERE brand_id=? AND status='pending'",
                              (self.brand,)).fetchone()[0]

    def get(self, item_id: str, identity: AccountIdentity) -> dict:
        with self.store.read() as db:
            row = db.execute("SELECT * FROM asset_items WHERE brand_id=? AND id=? AND status<>'archived'",
                             (self.brand, item_id)).fetchone()
        if not row or (row["status"] != "approved" and row["owner_account_id"] != identity.account_id and not identity.is_admin):
            raise HTTPException(404, "平台素材不存在")
        return self._public(row, identity)

    def save_classification(self, item_id: str, classification: dict) -> None:
        with self.store.write() as db:
            db.execute("UPDATE asset_items SET meta_json=json_set(meta_json,'$.classification',json(?)),updated_at=? "
                       "WHERE brand_id=? AND id=?",
                       (json.dumps(classification, ensure_ascii=False), now_ms(), self.brand, item_id))

    def replace_image(self, item_id: str, blob: MediaBlob) -> None:
        try:
            with self.store.write() as db:
                row = db.execute("UPDATE asset_items SET media_sha=?,ext=?,width=?,height=?,bytes=?,phash=?,updated_at=? "
                                 "WHERE brand_id=? AND id=? AND status<>'archived' RETURNING *",
                                 (blob.sha, blob.ext, blob.width, blob.height, blob.size, blob.dhash, now_ms(),
                                  self.brand, item_id)).fetchone()
                if not row:
                    raise HTTPException(404, "平台素材不存在")
                self.media.add_reference(db, f"asset:{item_id}", blob, row["owner_account_id"],
                                         "public" if row["status"] == "approved" else "private")
        except sqlite3.IntegrityError as exc:
            raise HTTPException(409, "裁剪后的图片已存在于公共库") from exc

    def review(self, identity: AccountIdentity, ids: list[str], action: str, *, category_id: str | None = None,
               note: str = "", tags: list[str] | None = None) -> list[dict]:
        if not identity.is_admin:
            raise HTTPException(403, "仅管理员可以审核素材")
        if not 1 <= len(ids) <= 200:
            raise HTTPException(400, "每批审核 1 到 200 条素材")
        if action == "reject" and not note.strip():
            raise HTTPException(400, "驳回时需要填写理由")
        timestamp = now_ms()
        reviewed = []
        with self.store.write() as db:
            if category_id is not None:
                self._category(db, category_id)
            for item_id in dict.fromkeys(ids):
                review_note = note
                row = db.execute("SELECT * FROM asset_items WHERE brand_id=? AND id=?", (self.brand, item_id)).fetchone()
                if not row or row["status"] != "pending":
                    raise HTTPException(409, "有素材不在待审核状态")
                status = "approved" if action == "approve" else "rejected"
                if status == "approved":
                    existing = db.execute("SELECT id FROM asset_items WHERE brand_id=? AND media_sha=? AND status='approved'",
                                          (self.brand, row["media_sha"])).fetchone()
                    if existing:
                        status = "archived"
                        review_note = "同一素材已存在于公共库"
                    else:
                        self._category(db, category_id or row["category_id"])
                saved = db.execute(
                    "UPDATE asset_items SET status=?,category_id=coalesce(?,category_id),review_note=?,"
                    "tags_json=coalesce(?,tags_json),reviewed_by=?,reviewed_at=?,updated_at=? "
                    "WHERE brand_id=? AND id=? RETURNING *",
                    (status, category_id, review_note, json.dumps(tags, ensure_ascii=False) if tags is not None else None,
                     identity.account_id, timestamp, timestamp, self.brand, item_id),
                ).fetchone()
                db.execute("UPDATE platform_media_refs SET visibility=? WHERE brand_id=? AND subject_id=?",
                           ("public" if status=="approved" else "private", self.brand, f"asset:{item_id}"))
                db.execute(
                    "INSERT INTO notifications(brand_id,account_id,kind,title,body,link,created_at) VALUES(?,?,?,?,?,?,?)",
                    (self.brand, row["owner_account_id"], "asset_review", "素材审核结果", review_note or "素材已通过审核",
                     "/static/asset-manager.html", timestamp),
                )
                reviewed.append(self._public(saved, identity))
        return reviewed

    def update_items(self, ids: list[str], *, name: str | None = None, category_id: str | None = None,
                     tags: list[str] | None = None) -> int:
        with self.store.write() as db:
            if category_id:
                self._category(db, category_id)
            count = 0
            for item_id in dict.fromkeys(ids):
                count += db.execute(
                    "UPDATE asset_items SET name=coalesce(?,name),category_id=coalesce(?,category_id),"
                    "tags_json=coalesce(?,tags_json),updated_at=? WHERE brand_id=? AND id=? AND status<>'archived'",
                    (clean_name(name, "素材") if name is not None else None, category_id,
                     json.dumps(tags, ensure_ascii=False) if tags is not None else None, now_ms(), self.brand, item_id),
                ).rowcount
            return count

    def archive(self, ids: list[str], identity: AccountIdentity) -> None:
        with self.store.write() as db:
            for item_id in dict.fromkeys(ids):
                row = db.execute("SELECT * FROM asset_items WHERE brand_id=? AND id=?", (self.brand, item_id)).fetchone()
                if not row:
                    raise HTTPException(404, "素材不存在")
                if not identity.is_admin and (row["owner_account_id"] != identity.account_id or row["status"] != "pending"):
                    raise HTTPException(403, "只能撤回本人待审核的素材")
                db.execute("UPDATE asset_items SET status='archived',updated_at=? WHERE brand_id=? AND id=?",
                           (now_ms(), self.brand, item_id))
                db.execute("UPDATE platform_media_refs SET visibility='private' WHERE brand_id=? AND subject_id=?",
                           (self.brand, f"asset:{item_id}"))


def clean_name(value: str, fallback: str) -> str:
    return ("".join(character for character in value if character.isprintable()).strip() or fallback)[:80]
