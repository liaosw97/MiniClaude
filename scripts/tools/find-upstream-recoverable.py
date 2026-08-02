import os
import re

UPSTREAM = r"D:\Code\AI\ClaudeCode\claude_code_src\src"
LOCAL = r"D:\Code\AI\ClaudeCode\MiniClaude\src"

# 从最新 tsc 输出提取所有被引用但缺失的模块路径
tsc_path = r"D:\Code\AI\ClaudeCode\MiniClaude\tsc-ts2307-latest.txt"
missing_modules = set()

with open(tsc_path, "r", encoding="utf-16", errors="replace") as f:
    for line in f:
        m = re.search(r"Cannot find module '([^']+)'", line)
        if m:
            missing_modules.add(m.group(1))

# 解析 import 路径对应的源文件（去掉 .js 后缀，解析相对/绝对）
# 对于 tsc 无法解析的模块，尝试在上游直接找同名文件
print("=== 本地缺失但上游存在的模块（可恢复） ===")
recoverable = []
for mod in sorted(missing_modules):
    # 转成相对 src 的候选路径
    rel = mod.replace("./", "").replace("../", "").replace(".js", "").replace(".ts", "")
    # 尝试多种拼接
    candidates = []
    for ext in (".ts", ".tsx"):
        candidates.append(os.path.join(UPSTREAM, rel + ext))
    # 也尝试直接对应路径（去掉 src 前缀）
    if rel.startswith("src/"):
        for ext in (".ts", ".tsx"):
            candidates.append(os.path.join(UPSTREAM, rel[4:] + ext))
    found = [c for c in candidates if os.path.exists(c)]
    if found:
        recoverable.append((mod, found[0]))

for mod, path in recoverable:
    print(f"  {mod}")
    print(f"    -> {path}")

print(f"\n共 {len(recoverable)} 个可恢复模块")