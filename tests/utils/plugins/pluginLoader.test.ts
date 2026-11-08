import { lstat, mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { installFromCommand } from '../../../src/utils/plugins/pluginLoader.js'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(directory =>
      rm(directory, { recursive: true, force: true }),
    ),
  )
})

describe('installFromCommand', () => {
  it('copies the plugin directory printed by the command', async () => {
    const root = await mkdtemp(join(tmpdir(), 'miniclaude-command-source-'))
    temporaryDirectories.push(root)
    const source = join(root, 'source')
    const target = join(root, 'target')
    await mkdir(join(source, 'skills'), { recursive: true })
    await writeFile(join(source, 'skills', 'example.md'), '# Example')

    await installFromCommand(`printf '%s\\n' '${source}'`, target)

    await expect(readFile(join(target, 'skills', 'example.md'), 'utf8')).resolves.toBe(
      '# Example',
    )
  })

  it('rejects command output that is not one absolute path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'miniclaude-command-source-'))
    temporaryDirectories.push(root)
    const target = join(root, 'target')

    await expect(
      installFromCommand('printf \'relative/plugin\\n\'', target),
    ).rejects.toThrow('exactly one absolute plugin directory path')
  })

  it.runIf(process.platform !== 'win32')(
    'links top-level plugin entries in link mode',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'miniclaude-command-source-'))
      temporaryDirectories.push(root)
      const source = join(root, 'source')
      const target = join(root, 'target')
      await mkdir(join(source, '.claude-plugin'), { recursive: true })
      await writeFile(join(source, '.claude-plugin', 'plugin.json'), '{}')

      await installFromCommand(`printf '%s\\n' '${source}'`, target, {
        mode: 'link',
      })

      const targetManifest = join(target, '.claude-plugin', 'plugin.json')
      await expect(readFile(targetManifest, 'utf8')).resolves.toBe('{}')
      const linkStat = await lstat(join(target, '.claude-plugin'))
      expect(linkStat.isSymbolicLink()).toBe(true)
    },
  )
})
