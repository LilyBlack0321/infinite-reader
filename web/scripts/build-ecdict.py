#!/usr/bin/env python3
"""Build sharded offline ECDICT JSON packs for Infinite Reader's English dictionary.

Source: https://github.com/skywind3000/ECDICT (MIT License).
Usage:
  python3 web/scripts/build-ecdict.py /path/to/ecdict.csv /path/to/LICENSE web/public/dict
"""

from __future__ import annotations

import csv
import gzip
import hashlib
import json
import os
import shutil
import sys
from pathlib import Path

PACK_ID = "ecdict-v1"
SHARD_COUNT = 128
MAX_WORD_LEN = 48
MAX_TRANS_LEN = 260
MAX_DEF_LEN = 280


def fnv1a_32(text: str) -> int:
    h = 2166136261
    for b in text.encode("utf-8"):
        h ^= b
        h = (h * 16777619) & 0xFFFFFFFF
    return h


def shard_key(word_lower: str) -> str:
    return f"{fnv1a_32(word_lower) & (SHARD_COUNT - 1):02x}"


def trim_lines(raw: str, max_lines: int, max_chars: int) -> str:
    if not raw:
        return ""
    lines = [ln.strip() for ln in raw.replace("\\n", "\n").splitlines() if ln.strip()]
    # Prefer core meanings before rare domain tags like [电] / [机] if many lines exist.
    if len(lines) > max_lines:
        primary = [ln for ln in lines if not ln.startswith("[")]
        secondary = [ln for ln in lines if ln.startswith("[")]
        lines = (primary + secondary)[:max_lines]
    out = "\n".join(lines)
    if len(out) > max_chars:
        out = out[: max_chars - 1].rstrip() + "…"
    return out


def parse_int(raw: str) -> int:
    s = (raw or "").strip()
    return int(s) if s.isdigit() else 0


def main() -> None:
    if len(sys.argv) != 4:
        raise SystemExit("Usage: build-ecdict.py <ecdict.csv> <LICENSE> <out_dir>")

    csv_path = Path(sys.argv[1]).resolve()
    license_path = Path(sys.argv[2]).resolve()
    out_dir = Path(sys.argv[3]).resolve()
    pack_dir = out_dir / PACK_ID

    if not csv_path.is_file():
        raise SystemExit(f"Missing CSV file: {csv_path}")
    if not license_path.is_file():
        raise SystemExit(f"Missing LICENSE file: {license_path}")

    source_sha256 = hashlib.sha256(csv_path.read_bytes()).hexdigest()
    buckets: dict[str, dict[str, list[object]]] = {f"{i:02x}": {} for i in range(SHARD_COUNT)}
    total_rows = 0
    kept_entries = 0

    with csv_path.open("r", encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            total_rows += 1
            word = (row.get("word") or "").strip()
            if not word or len(word) > MAX_WORD_LEN:
                continue
            tr = trim_lines((row.get("translation") or "").strip(), 5, MAX_TRANS_LEN)
            df = trim_lines((row.get("definition") or "").strip(), 3, MAX_DEF_LEN)
            if not tr and not df:
                continue

            collins = parse_int(row.get("collins") or "")
            oxford = 1 if (row.get("oxford") or "").strip() == "1" else 0
            tag = (row.get("tag") or "").strip()
            bnc = parse_int(row.get("bnc") or "")
            frq = parse_int(row.get("frq") or "")
            ph = (row.get("phonetic") or "").strip()
            ex = (row.get("exchange") or "").strip()

            has_meta = bool(collins or oxford or tag or bnc or frq)
            if " " in word or "-" in word:
                if not (has_meta or (ph and df)):
                    continue
            else:
                if not (has_meta or "0:" in ex or (ph and df)):
                    continue

            wl = word.lower()
            bucket = buckets[shard_key(wl)]
            # Tuple schema: [phonetic, translation, definition, collins, oxford, tag, bnc, frq, exchange, displayWord?]
            record: list[object] = [ph, tr, df, collins, oxford, tag, bnc, frq, ex]
            if word != wl:
                record.append(word)
            while record and record[-1] in ("", 0):
                record.pop()

            prev = bucket.get(wl)
            if prev is None:
                bucket[wl] = record
                kept_entries += 1
            else:
                # Prefer the entry with richer frequency/star metadata or longer definition.
                prev_score = (
                    (1 if len(prev) > 3 and prev[3] else 0)
                    + (1 if len(prev) > 4 and prev[4] else 0)
                    + (1 if len(prev) > 6 and prev[6] else 0)
                    + (1 if len(prev) > 7 and prev[7] else 0)
                    + (1 if len(prev) > 2 and prev[2] else 0)
                    + (1 if len(prev) > 1 and prev[1] else 0)
                )
                curr_score = (
                    (1 if collins else 0)
                    + (1 if oxford else 0)
                    + (1 if bnc else 0)
                    + (1 if frq else 0)
                    + (1 if df else 0)
                    + (1 if tr else 0)
                )
                if curr_score > prev_score or (curr_score == prev_score and len(record) > len(prev)):
                    bucket[wl] = record

    if pack_dir.exists():
        shutil.rmtree(pack_dir)
    pack_dir.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)

    raw_bytes = 0
    gz_bytes = 0
    for key in sorted(buckets.keys()):
        data = json.dumps(buckets[key], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        (pack_dir / f"{key}.json").write_bytes(data)
        raw_bytes += len(data)
        gz_bytes += len(gzip.compress(data, compresslevel=6))

    shutil.copyfile(license_path, out_dir / "LICENSE")
    manifest = {
        "packId": PACK_ID,
        "source": "skywind3000/ECDICT",
        "license": "MIT",
        "sourceSha256": source_sha256,
        "shardCount": SHARD_COUNT,
        "entries": kept_entries,
        "sourceRows": total_rows,
        "rawBytes": raw_bytes,
        "gzipBytes": gz_bytes,
        "hash": "fnv1a-32",
        "schema": ["phonetic", "translation", "definition", "collins", "oxford", "tag", "bnc", "frq", "exchange", "word"],
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(
        f"Built {PACK_ID}: {kept_entries} entries (from {total_rows} rows) across {SHARD_COUNT} shards "
        f"({raw_bytes / 1024 / 1024:.2f} MiB raw, {gz_bytes / 1024 / 1024:.2f} MiB gzip)"
    )


if __name__ == "__main__":
    main()
