# 渲染故障取证工具

用于抓取并分析"终端文字错乱"类问题的帧级证据。**只读观测**，不修改产品代码。

## 1. 录制

```bash
# 默认输出到 ~/.claude/render-trace-<时间戳>.cast
bun --preload ./tools/render-trace.ts ./src/entrypoints/cli.tsx

# 指定输出路径
MINICLAUDE_RENDER_TRACE=./trace.cast \
  bun --preload ./tools/render-trace.ts ./src/entrypoints/cli.tsx

# 限制文件大小（默认 32MB）
MINICLAUDE_RENDER_TRACE_MAX_MB=64 bun --preload ./tools/render-trace.ts ./src/entrypoints/cli.tsx
```

正常使用，直到问题复现一次，然后退出。

若使用编译后的二进制，等价方式：

```bash
MINICLAUDE_RENDER_TRACE=./trace.cast ./cli
```

（预加载只对 `bun run` 生效；二进制版本需要把探针逻辑单独挂载，或直接用源码方式运行。）

## 2. 分析

```bash
bun run ./tools/render-trace-analyze.ts ./trace.cast
```

输出内容：

| 字段 | 含义 |
| --- | --- |
| `terminal` | 录制时的终端尺寸（宽 x 高） |
| `scrolls` | 累计滚动行数 |
| `clears` | 全屏清屏次数 |
| `Anomalies` | 检测到的异常，见下表 |

异常类型：

| 类型 | 含义 | 对应的用户症状 |
| --- | --- | --- |
| `CLEAR` | 全屏清屏（`CSI 2J`） | 屏幕整体跳一下 / 闪 |
| `CLEAR_SCROLLBACK` | `CSI 3J` 清空回滚历史 | 滚回去看不到之前的内容 |
| `CURSOR_JUMP` | 单次写入内光标跨行超过 2 行且无清屏 | 文字写到错误位置 → 错位/分离 |

最后会打印终态屏幕，便于直接肉眼比对。

## 3. 回放

```bash
asciinema play ./trace.cast
```

回放可原样重现每一帧，用于判断"错乱"是渲染器写错，还是终端字体/宽度模型不一致。

## 4. 判读建议

- **`CLEAR` 频繁**（> 每秒数次）：渲染器在反复全屏重绘。检查是否处于主屏模式且有大量 scrollback 变更。
- **`CURSOR_JUMP` 与 `CLEAR` 交替**：差分引擎与终端光标模型分叉，是错位的高置信信号。
- **分析结果干净但肉眼能看到错乱**：问题多半不在渲染器输出，而在终端侧（字体宽度、Ambiguous 宽度、DPI 缩放）。此时用回放确认写入字节是否正确。

## 5. 已知限制

- 只记录 `process.stdout`。若问题源于子进程直接写终端 fd（绕开 Node 的 stream），本工具看不到——这本身也是一个有用的排除结论。
- 录制期间有轻微性能开销（每 250ms 一次同步追加写）。
- 不记录 stdin，因此无法重现按键交互路径。
