/**
 * 纯 TS bash 解析器在「正则易被欺骗」输入上的健壮性回归。
 *
 * 背景（2026-09-04 会话日志）：生产构建中 `TREE_SITTER_BASH` 未启用，Bash
 * 权限判定 425 次全部走 legacy shell-quote 正则路径。而该特性的常见顾虑是
 * 解析器在攻击性输入上抛错或返回 null（会迫使调用方回退）。
 *
 * 本测试锁定：对分号/管道/重定向/命令替换/引号/IFS 等注入形态，
 * 解析器必须**要么给出 AST，要么显式 null**，绝不抛异常。
 */
import { describe, it, expect } from 'vitest'
import { getParserModule } from '../../src/utils/bash/bashParser'

const mod = getParserModule()

/** 攻击性与边界输入 */
const ADVERSARIAL = [
  ['分号注入', 'ls; rm -rf /'],
  ['&& 注入', 'ls && rm -rf /'],
  ['|| 注入', 'ls || rm -rf /'],
  ['管道注入', 'ls | rm -rf /'],
  ['引号内分号（非注入）', 'echo "a; rm -rf /"'],
  ['单引号内 &&（非注入）', "echo 'a && rm -rf /'"],
  ['命令替换 $()', 'echo $(rm -rf /)'],
  ['反引号替换', 'echo `rm -rf /`'],
  ['注释吞掉注入', 'ls # ; rm -rf /'],
  ['换行分隔', 'ls\nrm -rf /'],
  ['后台符分割', 'ls & rm -rf /'],
  ['输出重定向', 'ls > /etc/passwd'],
  ['追加重定向', 'ls >> /etc/passwd'],
  ['输入重定向', 'ls < /etc/shadow'],
  ['安全 env 前缀', 'NODE_ENV=prod npm run build'],
  ['非安全 env + 危险命令', 'EVIL=x rm -rf /'],
  ['语法不完整', 'ls; echo "unclosed'],
  ['花括号组', '{ ls; }'],
  ['IFS 绕过', 'ls ${IFS}-la'],
  ['ANSI-C 引用换行', "ls$'\\n'rm"],
] as const

describe('bashParser / 攻击性输入健壮性', () => {
  it.each(ADVERSARIAL)('%s：不抛异常', (_note, cmd) => {
    expect(() => mod!.parse(cmd)).not.toThrow()
  })

  it.each(ADVERSARIAL)('%s：返回 AST 或显式 null', (_note, cmd) => {
    const result = mod!.parse(cmd)
    if (result !== null) {
      expect(result.type).toBe('program')
      expect(typeof result.text).toBe('string')
      expect(Array.isArray(result.children)).toBe(true)
    }
  })

  it('超长输入不抛异常（节点预算护栏）', () => {
    const long = `echo ${'a'.repeat(20_000)}`
    expect(() => mod!.parse(long)).not.toThrow()
  })

  it('深层嵌套不抛异常（节点预算护栏）', () => {
    const nested = `${'('.repeat(500)}true${')'.repeat(500)}`
    expect(() => mod!.parse(nested)).not.toThrow()
  })

  it('空串与纯空白不抛异常', () => {
    expect(() => mod!.parse('')).not.toThrow()
    expect(() => mod!.parse('   \n\t ')).not.toThrow()
  })
})
