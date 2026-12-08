// Vercel "Ignored Build Step" (vercel.json ignoreCommand). Exit 0 = skip the
// build, exit 1 = build. Anything unexpected builds.
//
// Why: Build CPU minutes were ~70% of Vercel usage (2026-12-08), because every
// change was built twice: a preview while the PR was open, then production on
// merge. Nobody uses the preview URLs; their only job was catching build
// errors, which GitHub CI (.github/workflows/ci.yml, free for this public
// repo) now does with `next build` on every PR. So:
//   - preview deployments are skipped, unless the commit's first line has
//     [preview] (only the first line: a body that mentions the tag doesn't count);
//   - production builds unless the change since the last production
//     deployment touched only files that can't affect the site (tests, docs,
//     scripts, migrations, CI config).

import { execSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const NOT_SITE = [/^tests\//, /^docs\//, /^scripts\//, /^supabase\//, /^data\//, /^\.github\//, /^\.claude\//, /\.md$/, /^vitest\.config\.ts$/, /^eslint\.config\.mjs$/]

/** True when a production build is needed for these changed paths. */
export function productionNeedsBuild(changedFiles) {
  const files = changedFiles.map((f) => f.trim()).filter(Boolean)
  if (files.length === 0) return true // can't tell: build
  return files.some((f) => !NOT_SITE.some((re) => re.test(f)))
}

/** 'skip' or 'build', from Vercel's environment and the git diff. */
export function decide(env, diff) {
  if (env.VERCEL_ENV === 'preview') {
    // First line only: a commit body that merely mentions the tag must not count.
    const subject = String(env.VERCEL_GIT_COMMIT_MESSAGE ?? '').split('\n')[0]
    return /\[preview\]/i.test(subject) ? 'build' : 'skip'
  }
  if (env.VERCEL_ENV !== 'production') return 'build'
  let files
  try {
    files = diff(env.VERCEL_GIT_PREVIOUS_SHA || 'HEAD^')
  } catch {
    return 'build'
  }
  return productionNeedsBuild(files) ? 'build' : 'skip'
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const diff = (base) => execSync(`git diff --name-only ${base} HEAD`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')
  const d = decide(process.env, diff)
  console.log(d === 'skip'
    ? `Skipping the ${process.env.VERCEL_ENV} build (see scripts/vercel-ignore-build.mjs).`
    : `Building (${process.env.VERCEL_ENV}).`)
  process.exit(d === 'skip' ? 0 : 1)
}
