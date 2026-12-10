/** Read-only inventory of Task Hub data and the worktrees its records reference. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const RETIRED_DRAFT_GRACE_MS = 24 * 60 * 60_000

async function readJson(file) {
  try {
    if (!(await lstat(file)).isFile()) return null
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

async function statIfPresent(file) {
  try {
    return await lstat(file)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

async function directories(root) {
  if (!(await statIfPresent(root))?.isDirectory()) return []
  return (await readEntries(root)).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

async function readEntries(root) {
  try {
    return await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
    throw error
  }
}

async function diskBytes(file, skip = '') {
  const stat = await statIfPresent(file)
  if (!stat) return 0
  let bytes = stat.blocks * 512
  if (stat.isDirectory()) {
    for (const { name } of await readEntries(file)) {
      if (name !== skip) bytes += await diskBytes(path.join(file, name))
    }
  }
  return bytes
}

async function fingerprint(root, paths) {
  if (!Array.isArray(paths) || !paths.length || !(await statIfPresent(root))?.isDirectory()) return null
  const signature = createHash('sha256')
  const rootPath = await realpath(root).catch(() => null)
  if (!rootPath) return null
  for (const relative of [...new Set(paths)].sort()) {
    if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.split('/').includes('..')) return null
    const file = path.resolve(rootPath, relative)
    if (!file.startsWith(rootPath + path.sep)) return null
    const stat = await statIfPresent(file)
    // A nested symbolic link can point outside the recorded backup.
    if (!stat?.isFile() || await realpath(file).catch(() => null) !== file) return null
    const digest = createHash('sha256')
    try {
      for await (const chunk of createReadStream(file)) digest.update(chunk)
    } catch {
      return null
    }
    signature.update(JSON.stringify([relative, stat.mode, stat.size, digest.digest('hex')]))
  }
  return signature.digest('hex')
}

async function backupRows(root, records, workspacePaths) {
  const rows = []
  for (const name of await directories(root)) {
    const directory = path.join(root, name)
    const manifest = await readJson(path.join(directory, 'manifest.json'))
    const references = records.filter(({ record }) => record.backupDir === directory)
    const repo = typeof manifest?.repoRoot === 'string' ? manifest.repoRoot : ''
    const hash = await fingerprint(path.join(directory, 'files'), manifest?.files)
    rows.push({
      directory, repo, hash,
      branch: references.find(({ record }) => typeof record.branch === 'string' && record.branch)?.record.branch ?? '',
      date: manifest?.createdAt ?? '',
      label: manifest?.label ?? name,
      bytes: await diskBytes(directory),
      complete: hash !== null,
      currentReferences: references.filter(({ current }) => current).length,
      historyReferences: references.filter(({ current }) => !current).length,
      workspaceRegistered: repo && workspacePaths ? workspacePaths.has(repo) : null,
    })
  }
  rows.sort((a, b) => a.repo.localeCompare(b.repo) || String(b.date).localeCompare(String(a.date)))
  const duplicateGroups = new Map()
  const newest = new Set()
  for (const row of rows) {
    row.latest = Boolean(row.repo && row.date && !newest.has(row.repo))
    if (row.latest) newest.add(row.repo)
    if (!row.repo || !row.hash) continue
    const key = JSON.stringify([row.repo, row.hash])
    if (!duplicateGroups.has(key)) duplicateGroups.set(key, [])
    duplicateGroups.get(key).push(row)
  }
  let groupNumber = 0
  for (const group of duplicateGroups.values()) {
    if (group.length < 2) continue
    groupNumber += 1
    for (const row of group) row.duplicateGroup = groupNumber
  }
  rows.sort((a, b) => a.repo.localeCompare(b.repo) || a.branch.localeCompare(b.branch) || String(b.date).localeCompare(String(a.date)))
  return rows.map(({ hash, ...row }) => row)
}

function activeVersion(record, rootManifest, versions) {
  if (!record && rootManifest?.projectSession === true && rootManifest.activeDraftId === null) return null
  if (!record?.draft || record.pendingDraft || record.draftPending || !Object.hasOwn(record, 'activeDraftId')) return undefined
  const id = record.activeDraftId
  if ((id !== null && (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))) || (record.draft.draftId ?? null) !== id) return undefined
  if (record.draft.assets?.length && !versions.some((version) => version.id === id && version.manifest)) return undefined
  return id
}

function cleanupReason({ id, kind, record, active, session, now }) {
  if (kind === 'unknown') return 'invalid-manifest'
  if (record?.pendingDraft || record?.draftPending) return 'pending-activation'
  if (active === undefined) return 'active-unknown'
  if (id === active) return 'active'
  if (id === null) return 'root'
  const retiredAt = record?.retiredDrafts?.[id]
  if (!Number.isFinite(retiredAt) || retiredAt <= 0) return 'retirement-unknown'
  // Only use positive host evidence. Paginated, archived or failed lookups can omit a session.
  if (session?.running !== false) return session?.running === true ? 'running' : 'session-unknown'
  return now - retiredAt >= RETIRED_DRAFT_GRACE_MS ? 'candidate' : 'grace-period'
}

async function draftRows(root, records, sessions, now) {
  const rows = []
  for (const sessionId of await directories(root)) {
    const dir = path.join(root, sessionId)
    const readManifest = async (directory) => {
      const manifest = await readJson(path.join(directory, 'manifest.json'))
      return manifest?.sessionId === sessionId && Array.isArray(manifest.items) ? manifest : null
    }
    const rootManifest = await readManifest(dir)
    const revisions = await directories(path.join(dir, 'revisions'))
    const versions = []
    if (rootManifest || (await readEntries(dir)).some(({ name }) => name !== 'revisions')) {
      versions.push({ id: null, directory: dir, manifest: rootManifest })
    }
    for (const id of revisions) {
      const directory = path.join(dir, 'revisions', id)
      versions.push({ id, directory, manifest: await readManifest(directory) })
    }
    const matches = records.filter(({ record }) => record.sessionId === sessionId)
    const record = matches.length === 1 ? matches[0].record : null
    const active = matches.length > 1 ? undefined : activeVersion(record, rootManifest, versions)
    for (const { id, directory, manifest } of versions) {
      const kind = !manifest ? 'unknown' : id !== null ? 'revision' : manifest.projectSession === true ? 'project' : 'dispatch'
      rows.push({
        sessionId, draftId: id, kind, date: manifest?.createdAt ?? '',
        bytes: await diskBytes(directory, id === null ? 'revisions' : ''),
        referenced: matches.some(({ record }) => record.draft?.assets?.length > 0 && (record.draft.draftId ?? null) === id),
        ...(active !== undefined && { activeDraftId: active }),
        cleanup: cleanupReason({ id, kind, record, active, session: sessions?.get(sessionId), now }),
      })
    }
  }
  return rows
}

async function git(directory, args) {
  try {
    const { stdout } = await exec('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', directory, ...args], {
      timeout: 5000, maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    })
    return stdout.trimEnd()
  } catch {
    return null
  }
}

async function worktreeRows(records) {
  const seen = new Set()
  const registrations = new Map()
  const rows = []
  for (const { record } of records) {
    const { worktreePath: directory, repoPath: repo, baseBranch: base } = record
    if (typeof directory !== 'string' || !path.isAbsolute(directory) || seen.has(directory)) continue
    seen.add(directory)
    const row = { directory, repo, base, branch: record.branch, bytes: null, registered: null }
    rows.push(row)
    if (typeof repo !== 'string' || !path.isAbsolute(repo)) continue
    if (!registrations.has(repo)) registrations.set(repo, await git(repo, ['worktree', 'list', '--porcelain', '-z']))
    const list = registrations.get(repo)
    if (list === null) continue
    const canonical = await realpath(directory).catch(() => directory)
    const entry = list.split('\0\0').map((value) => value.split('\0'))
      .find(([first]) => first === `worktree ${canonical}` || first === `worktree ${directory}`)
    row.registered = Boolean(entry)
    row.prunable = Boolean(entry?.some((line) => line === 'prunable' || line.startsWith('prunable ')))
    if (!entry || !(await statIfPresent(path.join(canonical, '.git')))?.isFile()) continue
    row.locked = entry.some((line) => line === 'locked' || line.startsWith('locked '))
    row.bytes = await diskBytes(canonical)
    const lines = (await git(canonical, ['status', '--porcelain=v2', '--branch', '--ahead-behind', '--untracked-files=normal']))?.split('\n')
    if (!lines) continue
    row.branch = lines.find((line) => line.startsWith('# branch.head '))?.slice(14) ?? row.branch
    row.dirty = lines.some((line) => /^[12u?] /.test(line))
    row.upstream = lines.find((line) => line.startsWith('# branch.upstream '))?.slice(18) ?? ''
    const divergence = lines.find((line) => line.startsWith('# branch.ab '))?.match(/\+(\d+) -(\d+)/)
    if (divergence) [row.ahead, row.behind] = divergence.slice(1).map(Number)
    if (typeof base === 'string' && base && !base.startsWith('-')) {
      const count = await git(canonical, ['rev-list', '--count', '--end-of-options', `${base}..HEAD`, '--'])
      if (count !== null && /^\d+$/.test(count)) row.unmerged = Number(count)
    }
  }
  return rows
}

async function readDispatchRecords(statePath) {
  // Read the existing snapshot directly. loadState() can create the data dir or migrate older files.
  const state = await readJson(statePath)
  return Object.values(state ?? {}).filter((record) => record && typeof record === 'object').flatMap((record) => [
    { record, current: true },
    ...(Array.isArray(record.previousSessions) ? record.previousSessions.filter(Boolean).map((previous) => ({ record: previous, current: false })) : []),
  ])
}

export async function inspectDrafts(root, { sessions = null, now = Date.now() } = {}) {
  const records = await readDispatchRecords(path.join(root, 'state.json'))
  return draftRows(path.join(root, 'drafts'), records, sessions, now)
}

export async function inspectStorage(root, workspacePaths = null, { sessions = null, now = Date.now(), draftSnapshot } = {}) {
  const statePath = path.join(root, 'state.json')
  const records = await readDispatchRecords(statePath)
  const [totalBytes, stateBytes, backups, drafts, worktrees] = await Promise.all([
    diskBytes(root), diskBytes(statePath), backupRows(path.join(root, 'backups'), records, workspacePaths),
    draftSnapshot ?? draftRows(path.join(root, 'drafts'), records, sessions, now), worktreeRows(records),
  ])
  return { totalBytes, stateBytes, backups, drafts, worktrees }
}
