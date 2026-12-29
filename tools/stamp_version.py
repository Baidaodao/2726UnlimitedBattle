#!/usr/bin/env python3
"""把 index.html 中的资源版本号 ?v=... 与页脚版本号替换为指定版本。

用途：部署到网页时自动给 CSS/JS 链接打上本次发布的版本号（例如 Git 提交的短 SHA），
让玩家浏览器在更新后立即加载新的样式与脚本，而不是继续使用旧缓存。

用法：
    python3 tools/stamp_version.py                 # 读取 GITHUB_SHA，取前 8 位
    python3 tools/stamp_version.py 20261229a       # 手动指定版本号
    python3 tools/stamp_version.py --file path/to/index.html 1.0.1
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description="Stamp cache-busting version into index.html")
    parser.add_argument("version", nargs="?", default=None,
                        help="版本号；默认取环境变量 GITHUB_SHA 的前 8 位")
    parser.add_argument("--file", default=None,
                        help="index.html 路径；默认使用脚本上一级目录的 index.html")
    args = parser.parse_args()

    root = Path(__file__).resolve().parent.parent
    target = Path(args.file).resolve() if args.file else root / "index.html"
    version = args.version or os.environ.get("GITHUB_SHA", "")[:8] or "1.0.0"
    # 只允许字母、数字、点、下划线与短横，避免破坏 HTML 属性
    version = re.sub(r"[^0-9A-Za-z._-]", "", version) or "1.0.0"

    if not target.is_file():
        print(f"index.html not found: {target}", file=sys.stderr)
        return 1

    html = target.read_text(encoding="utf-8")
    new_html, count = re.subn(r"\?v=[0-9A-Za-z._-]+", "?v=" + version, html)
    new_html = re.sub(r'(id="appVersion">)v[^<]*(<)', r"\g<1>v" + version + r"\g<2>", new_html)

    if new_html == html:
        print(f"no changes needed (version={version})")
        return 0

    target.write_text(new_html, encoding="utf-8")
    print(f"stamped {count} asset URLs with ?v={version} -> {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
