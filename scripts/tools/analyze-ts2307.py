import re
from collections import Counter, defaultdict

for enc in ("utf-16", "utf-8-sig", "utf-8"):
    try:
        with open(
            r"D:\Code\AI\ClaudeCode\MiniClaude\tsc-ts2307-latest.txt",
            "r",
            encoding=enc,
        ) as f:
            lines = f.readlines()
        break
    except (UnicodeDecodeError, UnicodeError):
        continue

module_to_sources = defaultdict(set)
module_counts = Counter()

for line in lines:
    m = re.search(r"Could not find a declaration file for module '([^']+)'", line)
    if m:
        module = m.group(1)
        module_counts[module] += 1
        src = line.split("(")[0].replace("\\", "/")
        module_to_sources[module].add(src)
        continue
    m = re.search(r"Cannot find module '([^']+)'", line)
    if m:
        module = m.group(1)
        module_counts[module] += 1
        src = line.split("(")[0].replace("\\", "/")
        module_to_sources[module].add(src)
        continue

print(f"Total TS2307 error lines: {len(lines)}")
print(f"Unique missing modules: {len(module_counts)}\n")

for module, count in module_counts.most_common():
    sources = sorted(module_to_sources[module])
    print(f"{count:3d}x  {module}")
    for s in sources[:5]:
        print(f"         <- {s}")