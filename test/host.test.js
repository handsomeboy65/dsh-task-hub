import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test, { after, afterEach } from 'node:test'

import { gitExec, tempRepo } from './helpers.js'

const dataHome = await mkdtemp(path.join(os.tmpdir(), 'dsh-task-hub-host-test-'))
const home = os.homedir
let host
let store
let drafts
try {
  os.homedir = () => dataHome
  host = await import('../lib/index.js')
  store = await import('../lib/store.js')
  drafts = await import('../lib/drafts.js')
} finally {
  os.homedir = home
}
after(() => rm(dataHome, { recursive: true, force: true }))
const hostDisposers = []
afterEach(() => hostDisposers.splice(0).forEach((dispose) => dispose()))

const STORY_ID = '101'
const ZENTAO_STORY = { id: 'story-101', remoteId: '101', source: 'zentao', projectId: '7', kind: 'story', name: '禅道任务' }

function trackerFetch(url) {
  const { hostname, pathname, searchParams } = new URL(url)
  const tapd = (data) => Response.json({ status: 1, data })
  if (hostname === 'api.tapd.cn') {
    if (pathname === '/stories') {
      const story = (id, status, vStatus) => ({
        Story: {
          id,
          name: 'TAPD ' + id,
          description: '<p>TAPD 需求正文</p>',
          status,
          v_status: vStatus,
          completed: status === 'closed' ? '2026-11-12' : '',
          developer: 'dev1',
          cc: 'cc1',
          effort: '3',
        },
      })
      return tapd(searchParams.has('id') ? [story(STORY_ID, 'developing', '新建(需求设计中)')] : [
        story(STORY_ID, 'developing', '新建(需求设计中)'),
        story('102', 'closed', '已上线'),
      ])
    }
    if (pathname === '/stories/get_fields_info') return tapd({
      status: { options: { developing: '研发中', testing: '测试中(Testing)', status_18: '待发布(测试通过)' } },
    })
    if (pathname === '/attachments') {
      return tapd([{ Attachment: {
        id: '9', filename: '原型.html', size: '2048', created: '2026-11-17 14:31:05', owner: '叶又财',
      } }])
    }
    if (pathname === '/comments') {
      return tapd([{ Comment: {
        id: '5', description: '配置中：去掉编辑功能', author: '叶又财', created: '2026-11-06 18:10',
      } }])
    }
    if (pathname === '/stories/custom_fields_settings' || pathname === '/iterations') return tapd([])
  } else if (hostname === 'zentao.example.test') {
    if (pathname.endsWith('/tokens')) return Response.json({ token: 'fake-zt-token' })
    if (pathname.endsWith('/user')) return Response.json({ account: 'account' })
    if (pathname.endsWith('/products/7/stories')) {
      return Response.json({
        total: 1,
        stories: [{ id: '101', title: '禅道任务', assignedTo: { account: 'account' }, status: 'active', type: 'story' }],
      })
    }
    if (pathname.endsWith('/stories/101')) {
      return Response.json({
        id: '101',
        title: '禅道任务',
        status: 'active',
        stage: 'testing',
        pri: 2,
        assignedTo: { account: 'account', realname: '负责人' },
        dueDate: '2026-11-20',
        spec: '<p>最新需求正文</p>',
        estimate: '5',
        closedDate: '2026-11-01',
        mailto: 'cc@example.test',
        parent: '100',
        files: [{
          id: '4', title: 'details.txt', extension: 'txt', size: '12', addedBy: 'admin', addedDate: '2026-11-17 12:00:00',
        }],
        actions: [{ id: '7', action: 'commented', actor: 'admin', date: '2026-11-06 18:10', comment: '评论内容' }],
      })
    }
    if (pathname.endsWith('/files/4')) return new Response('new attachment')
  }
  throw new Error('Unexpected tracker request: ' + hostname + pathname)
}

function setupHost({ secrets = {}, items = [], workspace, fileUploads, prompt, listError = false } = {}) {
  const workspaces = new Map(workspace ? [[workspace.id, workspace]] : [])
  const routes = new Map()
  const created = []
  const createCalls = []
  const renamed = []
  const behavior = { listCalls: 0, listError, attachError: false, createError: false, renameError: false }
  const services = {
    ...(fileUploads ? { fileUploads } : {}),
    connection: { fetch: { register(route) { routes.set(route.path, route.fetch) } } },
    workspaceRegistry: {
      list: () => [...workspaces.values()],
      get: (id) => workspaces.get(id),
      resolveByPath: (target) => [...workspaces.values()].find((item) => item.path === target),
      create(target, title) {
        const entry = {
          id: 'workspace-' + (workspaces.size + 1),
          title,
          path: target,
          sessionIds: [],
          async attachSession(id) {
            if (behavior.attachError) throw new Error('test attach failure')
            this.sessionIds.push(id)
          },
        }
        workspaces.set(entry.id, entry)
        return entry
      },
    },
    credentials: {
      resolve: (ref) => secrets[ref] ? { value: secrets[ref] } : undefined,
      set: (ref, value) => { secrets[ref] = value },
    },
    sessionController: {
      async list() {
        behavior.listCalls += 1
        if (behavior.listError) throw new Error('temporary listing failure')
        return { items }
      },
      async create({ workspaceId }) {
        if (behavior.createError) throw new Error('test create failure')
        createCalls.push(workspaceId)
        const id = 'new-' + (created.length + 1)
        items.push({ sessionId: id, blank: true, cwd: workspaces.get(workspaceId).path })
        created.push(id)
        return { sessionId: id }
      },
      async rename(payload) {
        if (behavior.renameError) throw new Error('test rename failure')
        renamed.push(payload)
      },
      prompt: prompt ?? (async () => assert.fail('a draft should not be sent')),
    },
  }
  const disposers = []
  const dispose = () => disposers.splice(0).forEach((cleanup) => cleanup())
  hostDisposers.push(dispose)
  host.apply({
    get: (name) => services[name],
    inject(_keys, effect) { effect(this) },
    effect(effect) {
      const cleanup = effect()
      if (typeof cleanup === 'function') disposers.push(cleanup)
    },
  })
  const request = (route, body = {}) => routes.get('/api/task-hub/' + route)(new Request('http://localhost', {
    method: 'POST', body: JSON.stringify(body),
  }))
  const call = async (route, body) => (await request(route, body)).json()
  const value = async (route, body) => {
    const result = await call(route, body)
    assert.equal(result.ok, true, result.error?.message)
    return result.value
  }
  return { behavior, created, createCalls, renamed, request, call, value, dispose }
}

test('storage preview inventories backup references, draft versions and local Git status without writes', async (t) => {
  const temp = await tempRepo()
  const repo = await realpath(temp)
  const worktree = path.join(repo, '..', `${path.basename(repo)}-linked`)
  t.after(() => Promise.all([repo, worktree].map((target) => rm(target, { recursive: true, force: true }))))
  await gitExec(repo, ['worktree', 'add', '-b', 'feature', worktree, 'main'])
  await gitExec(worktree, ['branch', '--set-upstream-to=main'])
  await gitExec(worktree, ['commit', '--allow-empty', '-m', 'feature commit'])
  await writeFile(path.join(worktree, 'a.txt'), 'unsaved work')

  const backupRoot = path.join(store.DATA_DIR, 'backups')
  const draftRoot = path.join(store.DATA_DIR, 'drafts')
  const before = await store.loadState()
  t.after(async () => {
    await store.saveState(before)
    await Promise.all([backupRoot, draftRoot].map((target) => rm(target, { recursive: true, force: true })))
  })
  const [olderBackup, newerBackup, incompleteBackup] = ['older', 'newer', 'incomplete'].map((name) => path.join(backupRoot, name))
  for (const [index, directory] of [olderBackup, newerBackup, incompleteBackup].entries()) {
    const files = path.join(directory, 'files')
    await mkdir(files, { recursive: true })
    if (directory !== incompleteBackup) await writeFile(path.join(files, 'a.txt'), 'backup contents')
    await writeFile(path.join(directory, 'manifest.json'), JSON.stringify({
      repoRoot: repo, files: ['a.txt'], createdAt: `2026-12-0${index === 2 ? 1 : index + 2}T00:00:00Z`,
    }))
  }
  const draftId = '12345678-1234-1234-1234-123456789abc'
  const files = [{ name: 'example.txt', data: Buffer.from('attachment') }]
  const assets = await drafts.saveDraftAssets({ sessionId: 'dispatch', files })
  await drafts.saveDraftAssets({ sessionId: 'dispatch', draftId, files })
  await drafts.saveDraftAssets({ sessionId: 'project', projectSession: true, files })
  await store.saveState({ story: {
    sessionId: 'dispatch', repoPath: repo, worktreePath: worktree, branch: 'feature', baseBranch: 'main', backupDir: newerBackup,
    draft: { draftId, assets }, previousSessions: [{ sessionId: 'earlier', branch: 'previous', backupDir: olderBackup }],
  } })
  const state = await readFile(store.STATE_FILE)
  const indexPath = path.resolve(worktree, (await gitExec(worktree, ['rev-parse', '--git-path', 'index'])).trim())
  const indexBefore = await stat(indexPath)
  const item = { sessionId: 'dispatch', running: false }
  const items = [item]
  const host = setupHost({ items, workspace: { id: 'repo', path: repo, sessionIds: [] } })
  const preview = await host.value('storage')

  const older = preview.backups.find((entry) => entry.directory === olderBackup)
  const newer = preview.backups.find((entry) => entry.directory === newerBackup)
  const incomplete = preview.backups.find((entry) => entry.directory === incompleteBackup)
  assert.equal(newer.complete, true)
  assert.equal(newer.workspaceRegistered, true)
  assert.equal(newer.currentReferences, 1)
  assert.equal(newer.latest, true)
  assert.equal(older.historyReferences, 1)
  assert.equal(older.branch, 'previous')
  assert.ok(newer.duplicateGroup)
  assert.equal(older.duplicateGroup, newer.duplicateGroup)
  assert.equal(incomplete.complete, false)
  assert.equal(incomplete.duplicateGroup, undefined)
  assert.deepEqual(preview.drafts.map(({ kind, draftId: id, referenced }) => [kind, id, referenced]).sort(), [
    ['dispatch', null, false], ['project', null, false], ['revision', draftId, true],
  ])
  assert.equal(preview.drafts.find((entry) => entry.draftId === draftId).cleanup, 'active-unknown')
  const project = preview.drafts.find((entry) => entry.kind === 'project')
  assert.equal(project.activeDraftId, null)
  assert.equal(project.cleanup, 'active')
  assert.equal(preview.worktrees.length, 1)
  const [{ registered, dirty, unmerged, upstream, ahead, behind }] = preview.worktrees
  assert.deepEqual({ registered, dirty, unmerged, upstream, ahead, behind }, {
    registered: true, dirty: true, unmerged: 1, upstream: 'main', ahead: 1, behind: 0,
  })
  assert.ok(preview.totalBytes >= preview.stateBytes)
  assert.deepEqual(await readFile(store.STATE_FILE), state)
  assert.equal((await stat(indexPath)).mtimeMs, indexBefore.mtimeMs)
  assert.equal(await readFile(path.join(worktree, 'a.txt'), 'utf8'), 'unsaved work')
  assert.deepEqual((await readdir(path.join(draftRoot, 'project'))).sort(), ['0.bin', 'manifest.json'])
  assert.equal(await readFile(path.join(olderBackup, 'files', 'a.txt'), 'utf8'), 'backup contents')
  assert.equal(host.created.length, 0)

  const retiredId = 'a2345678-1234-1234-1234-123456789abc'
  const recentId = 'b2345678-1234-1234-1234-123456789abc'
  const unknownId = 'c2345678-1234-1234-1234-123456789abc'
  for (const id of [retiredId, recentId, unknownId]) await drafts.saveDraftAssets({ sessionId: 'dispatch', draftId: id, files })
  const marked = {
    ...JSON.parse(state).story, activeDraftId: draftId,
    retiredDrafts: { [retiredId]: Date.now() - 48 * 60 * 60_000, [recentId]: Date.now() },
  }
  await store.saveState({ story: marked })
  const markedBytes = await readFile(store.STATE_FILE)
  const reasons = async () => Object.fromEntries((await host.value('storage', { refreshDrafts: true })).drafts
    .filter((entry) => entry.sessionId === 'dispatch').map((entry) => [entry.draftId, entry.cleanup]))
  assert.deepEqual(await reasons(), {
    null: 'root', [draftId]: 'active', [retiredId]: 'candidate', [recentId]: 'grace-period', [unknownId]: 'retirement-unknown',
  })
  item.running = true
  assert.equal((await reasons())[retiredId], 'running')
  items.length = 0
  assert.equal((await reasons())[retiredId], 'session-unknown')
  assert.deepEqual(await readFile(store.STATE_FILE), markedBytes)
  items.push({ ...item, running: false })
  await store.saveState({ story: { ...marked, pendingDraft: { draftId: unknownId } } })
  assert.equal((await reasons())[retiredId], 'pending-activation')
  assert.equal(await readFile(path.join(draftRoot, 'dispatch', 'revisions', retiredId, '0.bin'), 'utf8'), 'attachment')
})

test('session route creates a workspace session without touching dispatch state', async () => {
  const workspace = { id: 'w1', title: 'Repo', path: '/tmp/task-hub-repo', sessionIds: [] }
  const host = setupHost({ workspace })
  const before = await store.loadState()

  const value = await host.value('session', { workspaceId: 'w1', title: '  测试   会话  ' })
  assert.equal(value.sessionId, 'new-1')
  assert.equal(value.workspaceId, 'w1')
  assert.equal(value.path, workspace.path)
  assert.equal(value.title, '测试 会话')
  assert.equal(value.titleApplied, true)
  assert.deepEqual(host.created, ['new-1'])
  assert.deepEqual(host.renamed, [{ sessionId: 'new-1', title: '测试 会话' }])
  assert.deepEqual(await store.loadState(), before)
})

test('session route validates the workspace and keeps the session when rename fails', async () => {
  const host = setupHost({ workspace: { id: 'w1', title: 'Repo', path: '/tmp/task-hub-repo', sessionIds: [] } })

  const missing = await host.call('session', {})
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'session/missing-workspace')

  const unknown = await host.call('session', { workspaceId: 'missing' })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.error.code, 'session/unknown-workspace')

  host.behavior.renameError = true
  const value = await host.value('session', { workspaceId: 'w1', title: '不会生效' })
  assert.equal(value.sessionId, 'new-1')
  assert.equal(value.titleApplied, false)
  assert.deepEqual(host.created, ['new-1'])
})

test('session route reports a host create failure', async () => {
  const host = setupHost({ workspace: { id: 'w1', title: 'Repo', path: '/tmp/task-hub-repo', sessionIds: [] } })
  host.behavior.createError = true
  const result = await host.call('session', { workspaceId: 'w1' })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'session/create-failed')
  assert.match(result.error.message, /test create failure/)
})

test('task sessions include source files and screenshots without invoking Git or replacing dispatch state', async (t) => {
  const repo = await tempRepo()
  t.after(() => rm(repo, { recursive: true, force: true }))
  const root = (await gitExec(repo, ['rev-parse', '--show-toplevel'])).trim()
  await writeFile(path.join(repo, 'a.txt'), 'uncommitted change\n')
  await writeFile(path.join(repo, 'notes.txt'), 'untracked notes\n')
  const gitSnapshots = () => Promise.all([
    gitExec(repo, ['status', '--porcelain=v1']),
    gitExec(repo, ['branch', '--show-current']),
    gitExec(repo, ['stash', 'list']),
    gitExec(repo, ['worktree', 'list', '--porcelain']),
  ])
  const beforeGit = await gitSnapshots()
  const history = { 'zentao:story-101': { sessionId: 'original', branch: 'feature/original' } }
  await store.saveState(history)
  await store.saveSettings({
    zentao: { baseUrl: 'https://zentao.example.test', account: 'account', containerIds: ['7'] },
  })
  const host = setupHost({
    secrets: { TAPD_API_TOKEN: 'fake-tapd-token', ZENTAO_PASSWORD: 'fake-zt-password' },
    workspace: {
      id: 'selected', path: root, sessionIds: [],
      async attachSession(sessionId) { this.sessionIds.push(sessionId) },
    },
  })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jqFcAAAAASUVORK5CYII=', 'base64')
  const tapdData = (data) => Response.json({ status: 1, data })
  const servedBytes = new Map([
    ['/9', Buffer.from('child attachment')],
    ['/10', Buffer.from('parent attachment')],
    ['/shot.png', png],
  ])
  let failDownload = false
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { hostname, pathname, searchParams } = new URL(url)
    if (hostname === 'files.test') {
      const bytes = servedBytes.get(pathname)
      assert.ok(bytes, `unexpected asset ${pathname}`)
      return failDownload
        ? new Response(null, { status: 503 })
        : new Response(bytes, { headers: { 'content-type': pathname.endsWith('.png') ? 'image/png' : 'application/octet-stream' } })
    }
    if (hostname === 'api.tapd.cn') {
      if (pathname === '/stories' && searchParams.get('id') === STORY_ID) {
        return tapdData([{ Story: {
          id: STORY_ID, parent_id: '102', name: 'TAPD 101',
          description: '<p>TAPD 需求正文</p><img src="https://www.tapd.cn/files/get_image?image_path=shot.png">',
        } }])
      }
      if (pathname === '/stories' && searchParams.get('id') === '102') {
        return tapdData([{ Story: { id: '102', name: '父需求' } }])
      }
      if (pathname === '/attachments') {
        const parent = searchParams.get('entry_id') === '102'
        return tapdData([{ Attachment: { id: parent ? '10' : '9', filename: parent ? '父需求.xlsx' : '子需求.pdf' } }])
      }
      if (pathname === '/attachments/down') {
        return tapdData({ Attachment: { download_url: `https://files.test/${searchParams.get('id')}` } })
      }
      if (pathname === '/files/get_image') {
        assert.equal(searchParams.get('image_path'), 'https://www.tapd.cn/files/get_image?image_path=shot.png')
        return tapdData({ Attachment: { download_url: 'https://files.test/shot.png' } })
      }
    }
    if (hostname === 'zentao.example.test' && pathname.endsWith('/stories/101')) {
      const story = await trackerFetch(url).json()
      return Response.json({ ...story, spec: `${story.spec}<img src="data:image/png;base64,${png.toString('base64')}">` })
    }
    return trackerFetch(url)
  })

  const tapdStory = { id: STORY_ID, source: 'tapd', projectId: '42', name: 'Old snapshot' }
  const zentaoStory = { ...ZENTAO_STORY, url: 'https://zentao.example.test/story-view-101.html' }
  const tracePath = path.join(dataHome, 'session-git-trace')
  const oldTrace = process.env.GIT_TRACE
  let tapd, zentao
  try {
    process.env.GIT_TRACE = tracePath
    tapd = await host.value('session', { workspaceId: 'selected', story: tapdStory })
    zentao = await host.value('session', { workspaceId: 'selected', story: zentaoStory })
  } finally {
    if (oldTrace === undefined) delete process.env.GIT_TRACE
    else process.env.GIT_TRACE = oldTrace
  }
  await assert.rejects(readFile(tracePath), { code: 'ENOENT' })
  assert.deepEqual(await gitSnapshots(), beforeGit)
  assert.equal(await readFile(path.join(root, 'a.txt'), 'utf8'), 'uncommitted change\n')
  assert.equal(await readFile(path.join(root, 'notes.txt'), 'utf8'), 'untracked notes\n')
  assert.deepEqual(await store.loadState(), history)
  assert.deepEqual(host.createCalls, ['selected', 'selected'])
  assert.equal(tapd.workspaceId, 'selected')
  assert.equal(zentao.workspaceId, 'selected')
  assert.notEqual(tapd.sessionId, zentao.sessionId)
  assert.match(tapd.draft.text, /TAPD 101/)
  assert.match(tapd.draft.text, /www\.tapd\.cn/)
  assert.match(tapd.draft.text, /TAPD 需求正文/)
  assert.match(zentao.draft.text, /禅道任务/)
  assert.match(zentao.draft.text, /story-view-101\.html/)
  assert.match(zentao.draft.text, /最新需求正文/)
  assert.deepEqual(tapd.draft.assets.map(({ name, kind }) => [name, kind]), [
    ['子需求.pdf', 'file'], ['父需求.xlsx', 'file'], ['shot.png', 'image'],
  ])
  assert.equal(zentao.draft.assets.length, 2)
  assert.equal(zentao.draft.assets.find((asset) => asset.kind === 'file').name, 'details.txt')
  for (const [record, expected] of [[tapd, [...servedBytes.values()]], [zentao, [Buffer.from('new attachment'), png]]]) {
    const reopened = await host.value('session-record', { sessionId: record.sessionId })
    assert.equal(reopened.projectSession, true)
    assert.equal(reopened.activeDraftId, null)
    assert.deepEqual(reopened.draft.assets, record.draft.assets)
    for (const asset of reopened.draft.assets) {
      assert.ok(record.draft.text.includes(asset.name))
      const response = await host.request('asset', { session: record.sessionId, i: asset.index })
      assert.equal(response.status, 200)
      if (asset.kind === 'image') assert.equal(response.headers.get('content-type'), 'image/png')
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected[asset.index])
    }
  }
  const beforeInvalid = host.created.length
  const missingStory = await host.call('session', { workspaceId: 'selected', story: { ...tapdStory, id: '404' } })
  assert.equal(missingStory.ok, false)
  assert.equal(host.created.length, beforeInvalid)
  failDownload = true
  const missingAsset = await host.call('session', { workspaceId: 'selected', story: tapdStory })
  assert.equal(missingAsset.error.code, 'tapd/attachment-failed')
  assert.equal(host.created.length, beforeInvalid)
  failDownload = false

  const dispatched = await host.value('dispatch', {
    provider: 'tapd', story: tapdStory, workspaceId: 'selected',
    branchName: 'feature/actual-dispatch', baseBranch: 'main', conversation: 'new',
  })
  assert.equal(dispatched.sessionId, 'new-3')
  assert.equal(dispatched.branch, 'feature/actual-dispatch')
  assert.equal((await store.findDispatch('tapd', STORY_ID)).sessionId, 'new-3')
  assert.deepEqual((await store.loadState())['zentao:story-101'], history['zentao:story-101'])
})

test('old flat settings and records are readable, and concurrent state writes preserve them', async () => {
  await mkdir(store.DATA_DIR, { recursive: true })
  await writeFile(store.SETTINGS_FILE, JSON.stringify({ apiUser: 'legacy', projects: '42', baseBranch: 'main' }))
  await store.saveState({ [STORY_ID]: { sessionId: 'old-tapd', draft: { text: 'old draft' } } })
  await Promise.all(Array.from({ length: 12 }, (_, index) => store.putDispatch('tapd:' + index, { sessionId: 'session-' + index })))
  assert.equal(Object.keys(await store.loadState()).length, 13)
  assert.equal((await store.findDispatch('tapd', STORY_ID)).draft.text, 'old draft')
  assert.equal(await store.findDispatch('zentao', STORY_ID), null)
  const settings = await store.loadSettings()
  assert.deepEqual(settings.tapd.projects, ['42'])
  assert.equal(settings.tapd.allowQueryAuth, true)
  assert.equal(store.normalizeSettings(null).tapd.allowQueryAuth, false)
  await Promise.all([store.saveSettings({ tapd: { nick: 'nick' } }), store.saveSettings({ baseBranch: 'develop' })])
  assert.equal((await store.loadSettings()).tapd.nick, 'nick')
  assert.equal((await store.loadSettings()).baseBranch, 'develop')
})

test('stored Markdown drafts are upgraded to the plain-text brief on read', async () => {
  const legacyText = '# 禅道用户需求 ##4：测试用户需求\n\n## 需求内容\n\n测试用户需求' +
    '\n\n## 参考资料\n\n- 附件：入仓单.xlsx' +
    '\n\n## 工作环境\n\n- 仓库：`/tmp/wt`\n\n## 执行要求\n\n1. 先阅读需求'
  await store.saveState({
    'zentao:story-4': {
      sessionId: 'legacy-session',
      draft: { text: legacyText },
      previousSessions: [{ sessionId: 'older-session', draft: { text: legacyText } }],
    },
  })
  const record = await store.findDispatch('zentao', 'story-4')
  assert.match(record.draft.text, /^禅道用户需求 #4：测试用户需求/)
  assert.match(record.draft.text, /【需求内容】/)
  assert.match(record.draft.text, /【参考资料】/)
  assert.doesNotMatch(record.draft.text, /##|工作环境|执行要求/)
  // The composer still holds the old text; naming it lets the Client replace
  // an untouched composer and re-attach the screenshots.
  assert.equal(record.draft.previousText, legacyText)
  // The brief itself is compact: header lines together, no empty line under a
  // section label, no empty lines inside the description.
  assert.equal(
    record.draft.text,
    '禅道用户需求 #4：测试用户需求\n\n【需求内容】\n测试用户需求\n\n【参考资料】\n- 附件：入仓单.xlsx',
  )
  // A composer opened between the heading upgrade and the layout compaction
  // holds the sparse text; it is replaceable too.
  assert.equal(
    record.draft.previousTextUpgraded,
    '禅道用户需求 #4：测试用户需求\n\n【需求内容】\n\n测试用户需求\n\n【参考资料】\n\n- 附件：入仓单.xlsx',
  )
  assert.match(record.previousSessions[0].draft.text, /【需求内容】/)
  assert.equal(record.previousSessions[0].draft.previousText, legacyText)
  assert.doesNotMatch(record.previousSessions[0].draft.text, /##|工作环境/)
  // A draft stored with the plain-text but sparse layout is compacted on read
  // as well, so the operator does not have to wait for a re-dispatch.
  await store.saveState({ 'tapd:9': { sessionId: 'sparse', draft: { text: 'TAPD需求 #9：稀疏\n\n【需求内容】\n\n正文\n\n【参考资料】\n\n- 附件：a.pdf' } } })
  const sparse = (await store.loadState())['tapd:9']
  assert.equal(sparse.draft.text, 'TAPD需求 #9：稀疏\n\n【需求内容】\n正文\n\n【参考资料】\n- 附件：a.pdf')
  assert.equal(sparse.draft.previousText, 'TAPD需求 #9：稀疏\n\n【需求内容】\n\n正文\n\n【参考资料】\n\n- 附件：a.pdf')
  assert.equal(sparse.draft.previousTextUpgraded, undefined)
})

test('session lookup errors stay distinct from archived sessions and blank drafts', async () => {
  await store.saveState({ [STORY_ID]: { sessionId: 'old-tapd', draft: { text: 'old draft' } } })
  const item = { sessionId: 'old-tapd', blank: true }
  const workspace = { id: 'workspace', sessionIds: ['old-tapd'] }
  const host = setupHost({ items: [item], workspace })
  host.behavior.listError = true
  const unavailable = (await host.value('status')).entries[0]
  assert.equal(unavailable.statusUnavailable, true)
  assert.equal(unavailable.sessionMissing, false)
  assert.equal((await host.value('dispatch', { storyId: STORY_ID })).sessionId, 'old-tapd')
  host.behavior.listError = false
  assert.equal((await host.value('status')).entries[0].draftWaiting, true)
  item.blank = false
  assert.equal((await host.value('status')).entries[0].draftWaiting, false)
  workspace.sessionIds.length = 0
  assert.equal((await host.value('status')).entries[0].sessionMissing, true)
})

test('combined view shows both native statuses and completed items while old clients retain their defaults', async (t) => {
  t.mock.method(globalThis, 'fetch', trackerFetch)
  await store.saveState({ [STORY_ID]: { sessionId: 'old-tapd', draft: { text: 'old draft' } } })
  await store.saveSettings({ provider: 'tapd', excludeCompleted: true, zentao: {
    baseUrl: 'https://zentao.example.test', account: 'account', containerIds: ['7'],
  } })
  const host = setupHost({ secrets: { TAPD_API_TOKEN: 'fake-tapd-token', ZENTAO_PASSWORD: 'fake-zt-password' } })
  const legacy = await host.value('tasks')
  assert.deepEqual(legacy.stories.map((story) => story.uid), ['tapd:101'])
  assert.equal(legacy.projects[0].statuses, undefined)
  assert.equal(legacy.statusOptions, undefined)
  const all = await host.value('tasks', { provider: 'all', includeCompleted: true, includeStatusOptions: true })
  assert.deepEqual(all.projects[0].statuses, ['新建(需求设计中)', '测试中(Testing)', '待发布(测试通过)'])
  assert.equal(all.provider, 'all')
  for (const label of ['已计划', '研发中', '测试中', '已发布', '已关闭']) {
    assert.ok(all.statusOptions.zentao.includes(label), label)
  }
  assert.deepEqual(all.stories.map((story) => story.vStatus), ['新建(需求设计中)', '已上线', '进行中'])
  assert.equal(all.stories.find((story) => story.uid === 'tapd:101').dispatch.sessionId, 'old-tapd')
  assert.equal(all.stories.find((story) => story.uid === 'zentao:story-101').dispatch, null)
  const tapdOnly = setupHost({ secrets: { TAPD_API_TOKEN: 'fake-tapd-token' } })
  const partial = await tapdOnly.value('tasks', { provider: 'all' })
  assert.equal(partial.stories.length, 1)
  assert.equal(partial.sourceErrors[0].provider, 'zentao')
  assert.equal((await store.loadSettings()).provider, 'tapd')
})

test('ZenTao keeps its saved credentials for the current address and requires a password for a new address', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', (url) => {
    calls.push(new URL(url).hostname)
    if (String(url).endsWith('/tokens')) return Response.json({ token: 'fake-zt-token' })
    return Response.json({ products: [], projects: [] })
  })
  await store.saveSettings({ zentao: { baseUrl: 'https://zentao.example.test', account: 'account' } })
  const host = setupHost({ secrets: { ZENTAO_PASSWORD: 'fake-zt-password' } })
  await host.value('zentao/containers', { baseUrl: 'https://zentao.example.test/api.php/v1' })
  const change = { baseUrl: 'https://different.example.test', account: 'account' }
  assert.equal((await host.call('zentao/containers', change)).error.code, 'zentao/missing-credentials')
  assert.equal((await host.call('settings', { zentao: change })).error.code, 'zentao/missing-credentials')
  assert.ok(calls.every((address) => address === 'zentao.example.test'))
  assert.equal((await store.loadSettings()).zentao.baseUrl, 'https://zentao.example.test')
})

test('explicit continuation uses the selected session and leaves old attachments, Git, and draft intact', async (t) => {
  t.mock.method(globalThis, 'fetch', trackerFetch)
  const original = { sessionId: 'original', branch: 'feature/original', workspaceId: 'w1', draft: { text: '旧草稿' } }
  await store.saveState({ 'zentao:story-101': original })
  await drafts.saveDraftAssets({ sessionId: original.sessionId, files: [{ name: 'original.txt', data: Buffer.from('old asset') }] })
  const host = setupHost({
    secrets: { ZENTAO_PASSWORD: 'fake-zt-password' },
    items: [{ sessionId: 'original', blank: false }],
    workspace: { id: 'w1', sessionIds: ['original'] },
  })
  const result = await host.value('dispatch', {
    provider: 'zentao', story: ZENTAO_STORY, conversation: 'existing', sessionId: 'original', extraInstructions: '继续测试',
  })
  assert.equal(result.sessionId, 'original')
  assert.equal(result.continuation, true)
  assert.match(result.draft.text, /最新需求正文[\s\S]*继续测试/)
  // The session may still show its unsent old draft; the Client can replace an
  // untouched composer only when it knows that text.
  assert.equal(result.draft.previousText, '旧草稿')
  const bytes = await host.request('asset', { session: 'original', i: 0, draftId: result.draft.draftId })
  assert.equal(await bytes.text(), 'new attachment')
  assert.equal(await (await host.request('asset', { session: 'original', i: 0 })).text(), 'old asset')
  const activate = (draftId) => host.value('draft-activate', { key: result.draftActivation, sessionId: 'original', draftId })
  let stored = await host.value('session-record', { sessionId: 'original' })
  assert.equal(Object.hasOwn(stored, 'activeDraftId'), false)
  assert.deepEqual(stored.draft, original.draft)
  assert.equal(stored.pendingDraft.draftId, result.draft.draftId)

  await activate(result.draft.draftId)
  stored = await host.value('session-record', { sessionId: 'original' })
  assert.equal(stored.activeDraftId, result.draft.draftId)
  assert.equal(stored.draft.draftId, result.draft.draftId)
  assert.equal(stored.pendingDraft, undefined)

  const before = await store.findDispatch('zentao', 'story-101')
  const current = { sessionId: 'newer', branch: 'feature/newer' }
  await store.saveState({ 'zentao:story-101': { ...current, previousSessions: [before] } })
  const next = await host.value('dispatch', {
    provider: 'zentao', story: ZENTAO_STORY, conversation: 'existing', sessionId: 'original', extraInstructions: '续接第二次',
  })
  assert.equal(next.draft.previousText, result.draft.text)
  await activate(result.draft.draftId)
  stored = await host.value('session-record', { sessionId: 'original' })
  assert.equal(stored.pendingDraft.draftId, next.draft.draftId)
  await activate(next.draft.draftId)
  const { previousSessions, ...unchanged } = await store.findDispatch('zentao', 'story-101')
  assert.deepEqual(unchanged, current)
  assert.equal(previousSessions[0].activeDraftId, next.draft.draftId)
  assert.ok(previousSessions[0].retiredDrafts[result.draft.draftId] > 0)
  assert.equal((await host.call('draft-activate', { key: result.draftActivation, sessionId: 'original', draftId: result.draft.draftId })).error.code, 'dispatch/missing-draft')
  assert.equal(await (await host.request('asset', { session: 'original', i: 0, draftId: result.draft.draftId })).text(), 'new attachment')
  assert.deepEqual(host.created, [])
})

test('new conversation reuses the original worktree, retries its draft, and keeps the original selectable', async (t) => {
  t.mock.method(globalThis, 'fetch', trackerFetch)
  const repo = await tempRepo()
  const folder = await mkdtemp(path.join(os.tmpdir(), 'task-hub-existing-worktree-'))
  t.after(() => Promise.all([repo, folder].map((target) => rm(target, { force: true, recursive: true }))))
  const checkout = path.join(folder, 'checkout')
  await gitExec(repo, ['worktree', 'add', '-b', 'feature/original', checkout, 'main'])
  const original = {
    sessionId: 'original', branch: 'feature/original', workspaceId: 'w1',
    repoPath: repo, worktreePath: checkout, baseBranch: 'main', draft: { text: '旧草稿' },
  }
  await store.saveState({ 'zentao:story-101': original })
  const host = setupHost({
    secrets: { ZENTAO_PASSWORD: 'fake-zt-password' },
    items: [{ sessionId: 'original', blank: false }],
    workspace: {
      id: 'w1',
      path: checkout,
      sessionIds: ['original'],
      async attachSession(id) {
        if (host.behavior.attachError) throw new Error('test attach failure')
        this.sessionIds.push(id)
      },
    },
  })
  const request = {
    provider: 'zentao', story: ZENTAO_STORY, conversation: 'new', requestId: 'one-new-intent',
  }
  const before = await gitExec(repo, ['worktree', 'list', '--porcelain'])

  host.behavior.attachError = true
  assert.equal((await host.call('dispatch', request)).error.code, 'dispatch/draft-incomplete')
  assert.equal((await store.findDispatch('zentao', 'story-101')).draftPending, true)
  host.behavior.attachError = false
  const result = await host.value('dispatch', request)
  assert.equal(result.sessionId, 'new-1')
  assert.equal(result.workspaceId, original.workspaceId)
  assert.equal(result.branch, original.branch)
  assert.equal(result.worktreePath, original.worktreePath)
  assert.doesNotMatch(result.draft.text, /feature\/original/)
  assert.equal(result.draftPending, false)
  assert.equal(result.activeDraftId, null)
  assert.equal(result.previousSessions[0].sessionId, 'original')
  assert.equal((await host.value('dispatch', request)).sessionId, result.sessionId)
  assert.deepEqual(host.created, ['new-1'])
  assert.equal(await gitExec(repo, ['branch', '--show-current']), 'main\n')
  assert.equal(await gitExec(repo, ['worktree', 'list', '--porcelain']), before)
  const historical = await host.value('dispatch', { ...request, conversation: 'existing', sessionId: 'original' })
  assert.equal(historical.sessionId, 'original')
  assert.equal((await store.findDispatch('zentao', 'story-101')).sessionId, 'new-1')
})

test('new conversations use the task branch when the original workspace has switched branches', async (t) => {
  t.mock.method(globalThis, 'fetch', trackerFetch)
  for (const alreadyCheckedOut of [true, false]) {
    await t.test(alreadyCheckedOut ? 'reuse another worktree' : 'prepare a worktree on the existing branch', async (child) => {
      const repo = await tempRepo()
      const root = (await gitExec(repo, ['rev-parse', '--show-toplevel'])).trim()
      const branch = 'issue_1004252'
      const checkout = alreadyCheckedOut
        ? path.join(root, '..', path.basename(root) + '-other-worktree')
        : path.join(root, '..', '.dsh-worktrees', path.basename(root) + '-' + branch)
      child.after(() => Promise.all([repo, checkout].map((target) => rm(target, { force: true, recursive: true }))))
      const original = { sessionId: 'original', branch, workspaceId: 'w1', repoPath: root }
      await store.saveState({ 'zentao:story-101': original })
      const host = setupHost({
        secrets: { ZENTAO_PASSWORD: 'fake-zt-password' },
        items: [{ sessionId: 'original', blank: false }],
        workspace: { id: 'w1', path: root, sessionIds: ['original'] },
      })
      const request = { provider: 'zentao', story: ZENTAO_STORY, conversation: 'new', requestId: 'reuse-branch' }
      const missing = await host.call('dispatch', request)
      assert.equal(missing.error.code, 'dispatch/branch-not-found')
      assert.deepEqual(host.created, [])

      await gitExec(repo, ['branch', branch])
      if (alreadyCheckedOut) await gitExec(repo, ['worktree', 'add', checkout, branch])
      const list = await gitExec(repo, ['worktree', 'list', '--porcelain'])
      const refs = await gitExec(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'])
      await writeFile(path.join(repo, 'a.txt'), 'original worktree edit\n')

      const result = await host.value('dispatch', request)
      assert.equal(result.branch, branch)
      assert.equal(result.worktreePath, checkout)
      assert.notEqual(result.workspaceId, original.workspaceId)
      assert.equal(await gitExec(checkout, ['branch', '--show-current']), branch + '\n')
      assert.equal(await gitExec(repo, ['branch', '--show-current']), 'main\n')
      assert.equal(await readFile(path.join(repo, 'a.txt'), 'utf8'), 'original worktree edit\n')
      assert.equal(await gitExec(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']), refs)
      if (alreadyCheckedOut) assert.equal(await gitExec(repo, ['worktree', 'list', '--porcelain']), list)
      assert.equal(result.previousSessions[0].sessionId, original.sessionId)
    })
  }
})


test('story route returns a read-only detail record without creating a dispatch', async (t) => {
  t.mock.method(globalThis, 'fetch', trackerFetch)
  await store.saveState({})
  await store.saveSettings({ provider: 'tapd', zentao: {
    baseUrl: 'https://zentao.example.test', account: 'account', containerIds: ['7'],
  } })
  const host = setupHost({ secrets: { TAPD_API_TOKEN: 'fake-tapd-token', ZENTAO_PASSWORD: 'fake-zt-password' } })

  const tapd = await host.value('story', {
    provider: 'tapd',
    storyId: '101',
    projectId: '42',
    story: { id: '101', projectId: '42', source: 'tapd', name: 'TAPD 101' },
  })
  assert.equal(tapd.story.uid, 'tapd:101')
  assert.equal(tapd.story.developer, 'dev1')
  assert.equal(tapd.story.cc, 'cc1')
  assert.equal(tapd.story.effort, '3')
  assert.ok(Array.isArray(tapd.images))
  assert.equal(tapd.attachments.length, 1)
  assert.equal(tapd.attachments[0].name, '原型.html')
  assert.equal(tapd.attachments[0].size, 2048)
  assert.equal(tapd.comments.length, 1)
  assert.equal(tapd.comments[0].text, '配置中：去掉编辑功能')
  assert.equal(await store.findDispatch('tapd', '101'), null)

  const zentao = await host.value('story', {
    provider: 'zentao',
    storyId: 'story-101',
    projectId: '7',
    story: { id: 'story-101', remoteId: '101', source: 'zentao', projectId: '7', kind: 'story', name: '禅道' },
  })
  assert.equal(zentao.story.uid, 'zentao:story-101')
  assert.equal(zentao.story.name, '禅道任务')
  assert.equal(zentao.story.status, 'active')
  assert.equal(zentao.story.stageLabel, '测试中')
  assert.equal(zentao.story.priorityLabel, 'P2')
  assert.equal(zentao.story.owner, '负责人')
  assert.equal(zentao.story.due, '2026-11-20')
  assert.equal(zentao.story.estimate, '5')
  assert.equal(zentao.story.closedDate, '2026-11-01')
  assert.equal(zentao.story.mailto, 'cc@example.test')
  assert.equal(zentao.story.parentId, '100')
  assert.equal(zentao.attachments.length, 1)
  assert.equal(zentao.attachments[0].name, 'details.txt')
  assert.equal(zentao.attachments[0].size, 12)
  assert.equal(zentao.comments.length, 1)
  assert.equal(zentao.comments[0].text, '评论内容')
  assert.equal(await store.findDispatch('zentao', 'story-101'), null)

  const missing = await host.call('story', { provider: 'tapd', story: {} })
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'source/bad-request')
})

test('direct send retries use the original session and host request ID', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const target = new URL(url)
    if (target.hostname === 'api.tapd.cn' && target.pathname === '/attachments') {
      return Response.json({ status: 1, data: [] })
    }
    return trackerFetch(url)
  })
  await store.saveSettings({
    zentao: { baseUrl: 'https://zentao.example.test', account: 'account', containerIds: ['7'] },
  })

  for (const [provider, acceptedBeforeTimeout] of [['tapd', false], ['zentao', true]]) {
    await t.test(provider, async (testContext) => {
      const repo = await tempRepo()
      testContext.after(() => rm(repo, { recursive: true, force: true }))
      await store.saveState({})
      const story = provider === 'tapd'
        ? { id: STORY_ID, source: 'tapd', projectId: '42', name: 'TAPD task' }
        : ZENTAO_STORY
      const calls = []
      const accepted = new Set()
      const host = setupHost({
        secrets: { TAPD_API_TOKEN: 'fake-tapd-token', ZENTAO_PASSWORD: 'fake-zt-password' },
        workspace: {
          id: 'w1', path: repo, sessionIds: [],
          async attachSession(sessionId) { this.sessionIds.push(sessionId) },
        },
        fileUploads: {
          async uploadStream({ name, data }) {
            for await (const chunk of data) void chunk
            return { receiptId: 'receipt-' + name }
          },
        },
        async prompt(input) {
          calls.push(input)
          const record = await store.findDispatch(provider, story.id)
          assert.equal(record.status, 'send-pending')
          assert.equal(record.promptRequestId, input.requestId)
          if (calls.length === 1) {
            if (acceptedBeforeTimeout) accepted.add(input.requestId)
            throw new Error(acceptedBeforeTimeout ? 'simulated timeout after acceptance' : 'simulated rejection')
          }
          accepted.add(input.requestId)
        },
      })

      const send = { provider, story, deliver: 'send', requestId: 'send-once' }
      const first = await host.call('dispatch', {
        ...send, branchName: 'feature/checkpoint', workspaceId: 'w1', baseBranch: 'main',
      })
      assert.equal(first.error.code, 'dispatch/prompt-failed')
      const pending = await store.findDispatch(provider, story.id)
      assert.equal(pending.sessionId, 'new-1')
      assert.equal(pending.status, 'send-pending')
      assert.equal(pending.requestId, 'send-once')
      if (provider === 'zentao') {
        const backfill = await host.call('dispatch', { provider, story, deliver: 'send', backfill: true })
        assert.equal(backfill.error.code, 'dispatch/send-pending')
        assert.equal(calls.length, 1)
      }

      const retried = await host.value('dispatch', send)
      assert.equal(retried.sessionId, 'new-1')
      assert.equal(retried.status, 'sent')
      assert.equal(retried.branch, 'feature/checkpoint')
      assert.equal(calls.length, 2)
      assert.deepEqual(calls.map(({ sessionId, requestId }) => [sessionId, requestId]), [
        ['new-1', pending.promptRequestId], ['new-1', pending.promptRequestId],
      ])
      assert.equal(accepted.size, 1)
      assert.deepEqual(host.created, ['new-1'])
      assert.equal((await store.findDispatch(provider, story.id)).status, 'sent')
      assert.equal((await host.value('dispatch', send)).alreadyDispatched, true)
      assert.equal(calls.length, 2)
    })
  }
})

test('story route inlines screenshots embedded in the requirement body', async (t) => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = String(url)
    if (target.startsWith('https://files.test/')) {
      return new Response(png, { headers: { 'content-type': 'image/png' } })
    }
    if (target.includes('/files/get_image')) {
      return Response.json({ status: 1, data: { Attachment: { download_url: 'https://files.test/shot.png' } } })
    }
    const response = await trackerFetch(target, init)
    if (target.includes('/stories?') && target.includes('id=')) {
      const body = await response.json()
      body.data = body.data.map((row) => ({
        Story: { ...row.Story, description: '<p>见截图</p><img src="https://www.tapd.cn/files/get_image?image_path=shot.png">' },
      }))
      return Response.json(body)
    }
    return response
  })
  await store.saveState({})
  await store.saveSettings({ provider: 'tapd' })
  const host = setupHost({ secrets: { TAPD_API_TOKEN: 'fake-tapd-token' } })
  const detail = await host.value('story', {
    provider: 'tapd',
    storyId: '101',
    projectId: '42',
    story: { id: '101', projectId: '42', source: 'tapd', name: 'TAPD 101' },
  })
  assert.equal(detail.images.length, 1)
  assert.match(detail.images[0].dataUrl, /^data:image\/png;base64,/)
  assert.equal(detail.images[0].name, 'shot.png')
  assert.deepEqual(detail.images[0].sources, ['https://www.tapd.cn/files/get_image?image_path=shot.png'])
})

test('session-record resolves the draft behind current and previous sessions', async () => {
  await store.saveState({})
  await store.putDispatch('tapd:101', {
    sessionId: 's-current',
    status: 'draft',
    branch: 'issue_101',
    workspaceId: 'w1',
    draft: { text: 'current brief', assets: [{ index: 0, name: 'a.png' }] },
    previousSessions: [{
      sessionId: 's-previous',
      status: 'sent',
      branch: 'issue_100',
      workspaceId: 'w1',
      draft: { text: 'previous brief' },
    }],
  })
  const host = setupHost()

  const current = await host.value('session-record', { sessionId: 's-current' })
  assert.equal(current.sessionId, 's-current')
  assert.equal(current.status, 'draft')
  assert.equal(current.branch, 'issue_101')
  assert.equal(current.draft.text, 'current brief')
  assert.equal(current.draft.assets.length, 1)

  const previous = await host.value('session-record', { sessionId: 's-previous' })
  assert.equal(previous.branch, 'issue_100')
  assert.equal(previous.draft.text, 'previous brief')

  const missing = await host.call('session-record', { sessionId: 's-unknown' })
  assert.equal(missing.error.code, 'session-record/not-found')
})

test('startup and hourly draft checks only report candidates and stop when the plugin is disposed', async (t) => {
  const now = Date.UTC(2026, 11, 10)
  const hour = 60 * 60_000
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now })
  const files = [{ name: 'fixture.pdf', data: new Uint8Array([1, 2]) }]
  const original = await store.loadState()
  const sessionId = 'scheduled-dispatch'
  const projectId = 'scheduled-project'
  const markedProjectId = 'scheduled-marked-project'
  const projectDir = path.join(drafts.DRAFT_DIR, projectId)
  const markedProjectDir = path.join(drafts.DRAFT_DIR, markedProjectId)
  const marker = path.join(markedProjectDir, 'finished-at')
  t.after(async () => {
    await store.saveState(original)
    await Promise.all([projectDir, markedProjectDir, path.join(drafts.DRAFT_DIR, sessionId)].map((dir) => rm(dir, { recursive: true, force: true })))
  })
  const activeDraftId = '12345678-1234-1234-1234-123456789abc'
  const retiredId = 'f2345678-1234-1234-1234-123456789abc'
  const assets = await drafts.saveDraftAssets({ sessionId, draftId: activeDraftId, files })
  await drafts.saveDraftAssets({ sessionId, draftId: retiredId, files })
  for (const id of [projectId, markedProjectId]) await drafts.saveDraftAssets({ sessionId: id, files, projectSession: true })
  await writeFile(marker, String(now - 48 * hour))
  await store.putDispatch('tapd:scheduled-preview', {
    sessionId, activeDraftId, draft: { draftId: activeDraftId, assets }, retiredDrafts: { [retiredId]: now - 23 * hour },
  })
  const state = await readFile(store.STATE_FILE)
  const projections = { values: { sessionListMetadata: { blank: false, lastPromptAt: now } } }
  const host = setupHost({ items: [sessionId, projectId, markedProjectId].map((id) => ({
    sessionId: id, blank: false, running: false, projections,
  })) })
  assert.equal(host.behavior.listCalls, 1)
  const reason = (preview) => preview.drafts.find((entry) => entry.sessionId === sessionId && entry.draftId === retiredId)?.cleanup
  const startup = await host.value('storage')
  assert.deepEqual(startup.draftScan, { checkedAt: now, trigger: 'startup', sessionStatusAvailable: true })
  assert.equal(reason(startup), 'grace-period')
  assert.equal(host.behavior.listCalls, 1)

  t.mock.timers.tick(hour - 1)
  assert.equal(host.behavior.listCalls, 1)
  t.mock.timers.tick(1)
  assert.equal(host.behavior.listCalls, 2)
  const scheduled = await host.value('storage')
  assert.deepEqual(scheduled.draftScan, { checkedAt: now + hour, trigger: 'scheduled', sessionStatusAvailable: true })
  assert.equal(reason(scheduled), 'candidate')

  host.behavior.listError = true
  t.mock.timers.tick(hour)
  const unknown = await host.value('storage')
  assert.equal(unknown.draftScan.sessionStatusAvailable, false)
  assert.equal(reason(unknown), 'session-unknown')
  host.behavior.listError = false
  const [manual, concurrent] = await Promise.all([
    host.value('storage', { refreshDrafts: true }), host.value('storage', { refreshDrafts: true }),
  ])
  assert.equal(manual.draftScan.trigger, 'manual')
  assert.equal(reason(manual), 'candidate')
  assert.deepEqual(concurrent.draftScan, manual.draftScan)
  assert.equal(host.behavior.listCalls, 4)

  host.dispose()
  t.mock.timers.tick(hour)
  assert.equal(host.behavior.listCalls, 4)
  assert.deepEqual(await readFile(store.STATE_FILE), state)
  assert.equal((await drafts.readDraftAsset({ sessionId, index: 0, draftId: retiredId })).bytes, 2)
  assert.equal((await drafts.readDraftAsset({ sessionId, index: 0, draftId: activeDraftId })).bytes, 2)
  assert.equal((await drafts.readDraftAsset({ sessionId: markedProjectId, index: 0 })).bytes, 2)
  assert.equal(await readFile(marker, 'utf8'), String(now - 48 * hour))
  assert.deepEqual((await readdir(projectDir)).sort(), ['0.bin', 'manifest.json'])
})

test('draft checks retry once after startup if session status is unavailable', async (t) => {
  const now = Date.UTC(2026, 11, 10)
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now })
  const host = setupHost({ listError: true })
  const startup = await host.value('storage')
  assert.deepEqual(startup.draftScan, { checkedAt: now, trigger: 'startup', sessionStatusAvailable: false })
  host.behavior.listError = false
  t.mock.timers.tick(9_999)
  assert.equal(host.behavior.listCalls, 1)
  t.mock.timers.tick(1)
  assert.equal(host.behavior.listCalls, 2)
  const retried = await host.value('storage')
  assert.deepEqual(retried.draftScan, { checkedAt: now + 10_000, trigger: 'startup', sessionStatusAvailable: true })
  t.mock.timers.tick(30_000)
  assert.equal(host.behavior.listCalls, 2)
})
