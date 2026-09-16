import { describe, it, expect } from 'vitest'
import { redactSecrets, maskSecret } from '../../src/utils/logRedaction'

describe('maskSecret', () => {
  it('保留前后缀以便排查', () => {
    expect(maskSecret('weaviate-00b65c5be055688cdbf12ed31c7fb3ad')).toBe(
      'weavia…b3ad',
    )
  })

  it('短值整体替换，避免拼出原值', () => {
    expect(maskSecret('short')).toBe('***REDACTED***')
    expect(maskSecret('exactly12chr')).toBe('***REDACTED***')
  })
})

describe('redactSecrets', () => {
  it('脱敏 2026-09-04 日志中的真实泄露形态（ruleContent KEY="sk-weaviate-…"）', () => {
    const input =
      '"ruleContent": "KEY=\\"sk-weaviate-00b65c5be055688cdbf12ed31c7fb3ad\\""'
    const output = redactSecrets(input)
    expect(output).not.toContain('00b65c5be055688cdbf12ed31c7fb3ad')
    // 具名规则先命中（KEY=…），掩码作用于完整 key 值 sk-weaviate-…
    expect(output).toContain('sk-wea…b3ad')
  })

  it('脱敏 Authorization: Bearer', () => {
    const output = redactSecrets('Authorization: Bearer abcdefghijklmnop1234')
    expect(output).not.toContain('abcdefghijklmnop1234')
    expect(output).toContain('Bearer abcdef…1234')
  })

  it('脱敏 JSON 形态的 api_key', () => {
    const output = redactSecrets('{"api_key": "abcdefghijklmnop123456"}')
    expect(output).not.toContain('abcdefghijklmnop123456')
  })

  it('脱敏 env 形态的 ACCESS_TOKEN', () => {
    const output = redactSecrets('ACCESS_TOKEN=abcdefghijklmnop123456')
    expect(output).not.toContain('abcdefghijklmnop123456')
  })

  it('不误伤普通文本', () => {
    expect(redactSecrets('message deferred by 59 (2→61)')).toBe(
      'message deferred by 59 (2→61)',
    )
    expect(redactSecrets('shell: D:\\Git\\bin\\bash.exe')).toBe(
      'shell: D:\\Git\\bin\\bash.exe',
    )
  })

  it('不误伤密钥长度不足的布尔/短值', () => {
    expect(redactSecrets('KEY=true')).toBe('KEY=true')
    expect(redactSecrets('secret: none')).toBe('secret: none')
  })

  it('幂等：对已脱敏文本再次调用不变形', () => {
    const once = redactSecrets(
      '"ruleContent": "KEY=\\"sk-weaviate-00b65c5be055688cdbf12ed31c7fb3ad\\""',
    )
    expect(redactSecrets(once)).toBe(once)
  })

  it('空值与无匹配原样返回', () => {
    expect(redactSecrets('')).toBe('')
    expect(redactSecrets('plain')).toBe('plain')
  })
})
