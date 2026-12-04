"""协商条约局面的保存与恢复（JSON 信封，含输入绑定摘要）。"""

from __future__ import annotations

import json
from datetime import datetime, timezone, timedelta
from pathlib import Path

from .engine import Session
from .model import canonical_json, digest

SAVE_FORMAT = "negotreaty-save"
SAVE_VERSION = 1
CST = timezone(timedelta(hours=8))


def now_public_iso() -> str:
    return datetime.now(CST).isoformat(timespec="seconds")


def save_session(session: Session, path: str | Path, saved_at: str | None = None) -> dict:
    envelope = session.to_save_envelope(saved_at or now_public_iso())
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(envelope, ensure_ascii=False, indent=2, sort_keys=False),
        encoding="utf-8",
    )
    return {
        "path": str(path),
        "format": SAVE_FORMAT,
        "input_hash": envelope["input_hash"],
        "record_count": len(envelope["state"]["records"]),
        "saved_at": envelope["saved_at"],
    }


def load_envelope(path: str | Path) -> dict:
    envelope = json.loads(Path(path).read_text(encoding="utf-8"))
    if envelope.get("format") != SAVE_FORMAT:
        raise ValueError(f"不是协商条约存档：{path}")
    return envelope


def load_session(path: str | Path) -> Session:
    return Session.from_save_envelope(load_envelope(path))


def verify_binding(envelope: dict) -> dict:
    """核实存档中的履约记录仍绑定原先的输入。

    三层绑定：
    1. 存档顶层 input_hash == 由内嵌 input_spec 重新计算的摘要；
    2. 每条记录的 input_hash 都等于该输入摘要；
    3. 每条记录的 record_digest 可由记录内容重新计算。
    """
    spec = envelope["input_spec"]
    expected_input_hash = digest(spec)
    state = envelope["state"]
    records = state["records"]

    checks = []

    def add(name: str, ok: bool, detail: str):
        checks.append({"check": name, "pass": bool(ok), "detail": detail})

    add(
        "envelope_input_hash",
        envelope.get("input_hash") == expected_input_hash,
        f"envelope={envelope.get('input_hash')} recomputed={expected_input_hash}",
    )
    bad_input = [r["id"] for r in records if r.get("input_hash") != expected_input_hash]
    add("records_input_binding", not bad_input, f"未绑定原输入的记录：{bad_input or '无'}")

    bad_digest = []
    for rec in records:
        stored = rec.get("record_digest")
        recomputed = digest({k: v for k, v in rec.items() if k != "record_digest"})
        if stored != recomputed:
            bad_digest.append(rec["id"])
    add("record_digest_chain", not bad_digest, f"摘要校验失败的记录：{bad_digest or '无'}")

    # 记录次序连续且与 seq 一致
    seqs = [r["seq"] for r in records]
    add("record_seq_contiguous", seqs == list(range(1, len(records) + 1)), f"seq={seqs[:5]}...")

    return {
        "ok": all(c["pass"] for c in checks),
        "input_hash": expected_input_hash,
        "record_count": len(records),
        "checks": checks,
    }


def canonical_records(records: list[dict]) -> str:
    return canonical_json(records)
