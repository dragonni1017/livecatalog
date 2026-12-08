import { describe, expect, it } from 'vitest'
import { decide, productionNeedsBuild } from '../scripts/vercel-ignore-build.mjs'

// vercel.json ignoreCommand: previews are built by GitHub CI instead; production
// skips only changes that can't affect the site; anything odd builds.

const diffOf = (files: string[]) => () => files
const boom = () => { throw new Error('bad revision') }

describe('productionNeedsBuild', () => {
  it('skips tests, docs, scripts, migrations and CI config only', () => {
    expect(productionNeedsBuild(['tests/a.test.ts', 'docs/memory/x.md', 'scripts/x.mjs', 'supabase/migrations/0106_x.sql', '.github/workflows/ci.yml', 'CLAUDE.md', 'vitest.config.ts'])).toBe(false)
  })
  it('builds when anything else changed', () => {
    for (const f of ['app/page.tsx', 'lib/x.ts', 'components/a.tsx', 'package.json', 'package-lock.json', 'vercel.json', 'next.config.ts', 'middleware.ts', 'public/logo.png']) {
      expect(productionNeedsBuild(['tests/a.test.ts', f]), f).toBe(true)
    }
  })
  it('builds when it cannot tell', () => {
    expect(productionNeedsBuild([])).toBe(true)
    expect(productionNeedsBuild(['', '  '])).toBe(true)
  })
})

describe('decide', () => {
  it('skips previews unless the commit asks for one', () => {
    expect(decide({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_MESSAGE: 'Fix cart' }, diffOf(['app/a.tsx']))).toBe('skip')
    expect(decide({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_MESSAGE: 'Try layout [preview]' }, diffOf(['app/a.tsx']))).toBe('build')
    // Only the first line counts (this PR's own body mentioned the tag and built a preview).
    expect(decide({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_MESSAGE: 'Vercel builds production only\n\nunless the message has [preview]' }, diffOf(['app/a.tsx']))).toBe('skip')
  })
  it('production: diff since the last production deploy decides', () => {
    expect(decide({ VERCEL_ENV: 'production', VERCEL_GIT_PREVIOUS_SHA: 'abc' }, diffOf(['tests/x.test.ts']))).toBe('skip')
    expect(decide({ VERCEL_ENV: 'production', VERCEL_GIT_PREVIOUS_SHA: 'abc' }, diffOf(['lib/x.ts']))).toBe('build')
  })
  it('builds if git fails or the environment is unknown', () => {
    expect(decide({ VERCEL_ENV: 'production' }, boom)).toBe('build')
    expect(decide({}, diffOf(['tests/x.test.ts']))).toBe('build')
  })
})
