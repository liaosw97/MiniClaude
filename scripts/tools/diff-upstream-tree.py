import os

UPSTREAM = r"D:\Code\AI\ClaudeCode\claude_code_src\src"
LOCAL = r"D:\Code\AI\ClaudeCode\MiniClaude\src"

up_files = set()
local_files = set()

for root, dirs, files in os.walk(UPSTREAM):
    if "node_modules" in root:
        continue
    for f in files:
        full = os.path.join(root, f)
        rel = os.path.relpath(full, UPSTREAM).replace("\\", "/")
        up_files.add(rel)

for root, dirs, files in os.walk(LOCAL):
    if "node_modules" in root:
        continue
    for f in files:
        full = os.path.join(root, f)
        rel = os.path.relpath(full, LOCAL).replace("\\", "/")
        local_files.add(rel)

missing_in_local = sorted(up_files - local_files)
extra_in_local = sorted(local_files - up_files)

print(f"上游文件总数: {len(up_files)}")
print(f"本地文件总数: {len(local_files)}")
print(f"上游有但本地缺失: {len(missing_in_local)}")
print(f"本地有但上游没有: {len(extra_in_local)}")

print("\n=== 上游有但本地缺失（按顶层目录统计） ===")
from collections import Counter
stat = Counter(m.split("/")[0] for m in missing_in_local)
for k, v in stat.most_common():
    print(f"  {v:4d}  {k}/")

print("\n=== 缺失文件完整清单 ===")
for f in missing_in_local:
    print(f"  {f}")