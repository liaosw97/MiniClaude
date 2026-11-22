# provider 错误样本 fixture

这些文件是**真实网关**对特定失败请求的响应原文（已脱敏、已截断），用于编写
`src/services/api/protocol/error-classify.ts`。计划文档 §6.2 的硬性要求：分类规则
必须来自这些样本，**不允许**照抄 Anthropic / OpenAI 官方措辞去猜。

## 怎么生成的

```bash
# 先看计划（不发请求）
bun run probe:provider-errors --provider keketoken

# 真发请求：control_invalid_model / context_length / many_images
bun run probe:provider-errors --provider keketoken --yes

# Anthropic 协议路由
bun run probe:provider-errors --provider keketoken-claude --yes

# 连探索性场景（单图超大）一起
bun run probe:provider-errors --provider keketoken --all --yes
```

脚本从 `~/.claude/settings.json` 的 `providers.<name>.env` 取端点和密钥，
支持任意 OpenAI 兼容 / Anthropic 兼容 provider。

## 脱敏规则

| 项 | 处理 |
|---|---|
| 请求正文（含 prompt） | **从不落盘**，只存消息数 / 内容类型 / 字节数 / `bodySha256_8` |
| API key | 不写、不打印 |
| 响应头 | 只保留 `content-type` / `content-length` / `request-id` / `cf-ray` / `server` 等排障项 |
| 响应正文 | 过 `src/utils/logRedaction.ts#redactSecrets`，再按 8192 字符截断（与 `RAW_BODY_MAX_CHARS` 同口径） |

## 文件命名与字段

`<provider>__<scenario>.json`，`schemaVersion: 1`：

- `status` / `outcome`：`rejected`（≥400）/ `accepted`（200，说明该网关**没有**这个限制）/ `network_error`
- `parsedError`：从错误体里抠出的 `type` / `code` / `message`
- `rawText`：脱敏+截断后的原文，**分类词表只能从这里来**
- `requestShape`：可复现请求规模（token/字节估算），不含内容

## 注意

- 这些文件入库意味着响应原文会进版本库；`rawText` 里若出现内部 URL/主机名，请手工删除该段再提交。
- `context_length` 场景按 provider 的 `adapterConfig.contextWindow` 计算，若网关实际窗口更小会提前报错——这正是我们要的样本；若被接受（200），说明本地窗口配置高估了，需同步修正（README 的 OpenAI 兼容说明也提到这一点）。
- 重跑会覆盖同名文件（同 provider + 同场景）；对比新旧样本时先 `git stash` 或换 `--out` 目录。
