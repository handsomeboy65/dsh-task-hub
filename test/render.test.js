import assert from 'node:assert/strict'
import test from 'node:test'

function fakeReact() {
  const createElement = (type, props, ...children) => ({
    type,
    props: { ...(props ?? {}), ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) },
  })
  return {
    createElement,
    Fragment: 'fragment',
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
}

function render(node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (typeof node.type === 'function') return render(node.type({ ...node.props, children: node.props.children }))
  const children = node.props?.children
  return `<${node.type}>${Array.isArray(children) ? children.map(render).join('') : render(children)}</${node.type}>`
}

test('client registers a main panel and a sidebar icon that both render', async () => {
  let captured
  globalThis.window = { __ModuleLoader__: { load: (bundle) => { captured = bundle } } }

  const React = fakeReact()
  await import('../lib/client.js')
  globalThis.__taskHubBundle = captured
  assert.ok(captured, 'client bundle was not registered')
  assert.equal(captured.id, 'dsh-task-hub')

  const client = captured.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected module: ${name}`)
  })

  const registered = []
  const ctx = {
    effect: (fn) => {
      fn()
    },
    on: () => {},
    get: () => undefined,
    locale: {
      register: () => {},
      bind: () => (key) => key,
    },
    slots: {
      inject: (_slot, register) => register(),
      register: (spec, component) => {
        registered.push({ spec, component })
        return () => {}
      },
    },
  }
  client.apply(ctx)

  const main = registered.find((entry) => entry.spec.name === 'main')
  const icon = registered.find((entry) => entry.spec.name === 'sidebar.panellist')
  const composer = registered.find((entry) => entry.spec.name === 'conversation.input.dock')
  assert.ok(main, 'main panel not registered')
  assert.equal(main.spec.key, 'task-hub')
  assert.ok(icon, 'sidebar icon not registered')
  assert.equal(icon.spec.order, 25)
  assert.ok(composer, 'composer draft restorer not registered')
  assert.equal(composer.spec.id, 'task-hub-draft-restore')

  const markup = render(main.component({ t: (key) => key, openSession: () => {} }))
  assert.match(markup, /title/)
  assert.match(markup, /subtitle/)
  assert.match(markup, /settings/)
  assert.doesNotMatch(markup, /newSession/)
  const sources = expand(main.component({ t: (key) => key, openSession: () => {} }))
    .find((node) => node.props?.className === 'tt-tabs tt-sources')
  assert.deepEqual(sources.props.children.map((node) => node.props.children), ['providerTapd', 'providerZentao', 'providerAll'])

  const iconMarkup = render(icon.component({ size: 20, active: false }))
  assert.match(iconMarkup, /svg/)

  const { buildGroups, StoryRow } = client.__test
  const groups = buildGroups(
    [
      { id: '1', name: 'old', iterationName: '迭代A' },
      { id: '2', name: 'none', iterationName: '' },
      { id: '3', name: 'new', iterationName: '迭代B' },
    ],
    [
      { name: '迭代B', startdate: '2026-11-12', enddate: '2026-11-18' },
      { name: '迭代A', startdate: '2026-01-01', enddate: '2026-01-07' },
    ],
  )
  assert.deepEqual(groups.map((group) => group.name), ['迭代B', '迭代A', ''])
  assert.deepEqual(groups[0].range, ['2026-11-12', '2026-11-18'])

  const rowNode = StoryRow({
    t: (key) => key,
    story: {
      id: '1168200255001004351',
      name: '后端-卡航合单',
      vStatus: '新建(需求设计中)',
      owner: '王如涛;',
      url: 'https://x',
      app: '德速TMS2.0操作端, 德速TMS',
    },
    showApp: true,
    onDispatch: () => {},
    onOpen: () => {},
  })
  const rowMarkup = render(rowNode)
  assert.match(rowMarkup, /1168200255001004351/)
  assert.match(rowMarkup, /新建\(需求设计中\)/)
  // 应用 is its own first column, split into one chip per app, before the ID cell.
  assert.equal(rowNode.props.children[0].props.className, 'tt-sapp')
  assert.equal(rowNode.props.children[0].props.children.length, 2)
  assert.ok(
    rowMarkup.indexOf('德速TMS2.0操作端') < rowMarkup.indexOf('1168200255001004351'),
    'app column must precede the id column',
  )

  // Sources without an 应用 custom field (禅道) drop the whole column.
  const plainRow = StoryRow({ t: (key) => key, story: { id: '9', name: '无应用' }, onDispatch: () => {}, onOpen: () => {} })
  assert.equal(plainRow.props.className, 'tt-srow tt-noapp')
  assert.equal(plainRow.props.children.filter(Boolean).length, 5)
  assert.equal(plainRow.props.children.filter(Boolean)[0].props.className, 'tt-sid')

  const existingTapdRow = render(
    StoryRow({
      t: (key) => key,
      story: {
        id: '1168200255001004331',
        source: 'tapd',
        name: '前端-SKU管理新增型号字段',
        dispatch: { sessionId: 'session-old', attachments: [], images: [] },
      },
      onDispatch: () => {},
      onOpen: () => {},
      onBackfill: () => {},
      backfilling: '',
    }),
  )
  assert.match(existingTapdRow, /openShort/)
  assert.doesNotMatch(existingTapdRow, /backfill/)

  const carriedRow = render(
    StoryRow({
      t: (key) => key,
      story: {
        id: '1168200255001004331',
        name: '前端-SKU管理新增型号字段',
        dispatch: { sessionId: 'session-old', attachments: [{ name: '原型.html' }], images: [] },
      },
      onDispatch: () => {},
      onOpen: () => {},
      onBackfill: () => {},
      backfilling: '',
    }),
  )
  assert.doesNotMatch(carriedRow, /backfill/)
  const oldZentaoRow = render(StoryRow({
    t: (key) => key,
    story: {
      id: 'story-1',
      source: 'zentao',
      name: '旧草稿',
      dispatch: { sessionId: 'session-old', draft: { text: '需求正文' } },
    },
    onOpen: () => {},
    onBackfill: () => {},
  }))
  assert.match(oldZentaoRow, /refreshDraft/)
})

test('opening a session resolves the service per click and explains failures', async () => {
  let captured
  globalThis.window = { __ModuleLoader__: { load: (bundle) => { captured = bundle } } }
  const React = fakeReact()
  await import('../lib/client.js')
  const client = (captured ?? globalThis.__taskHubBundle).factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected module: ${name}`)
  })

  const registered = []
  // Mirrors the dynamic Client ctx facade: reading an undeclared service
  // property throws (the real guard also reports a failure), so a lookup that
  // starts with `ctx.uiWorkspace` never reaches `ctx.get()`.
  const makeCtx = (services) => {
    const target = {
      effect: (fn) => {
        fn()
      },
      on: () => {},
      get: (name) => services[name],
      locale: { register: () => {}, bind: () => (key) => key },
      slots: {
        inject: (_slot, register) => register(),
        register: (spec, component) => {
          registered.push({ spec, component })
          return () => {}
        },
      },
    }
    return new Proxy(target, {
      get(object, prop) {
        if (typeof prop === 'string' && !(prop in object)) {
          throw new Error(`service "${prop}" is not declared by your plugin`)
        }
        return Reflect.get(object, prop)
      },
    })
  }

  // No ui-workspace at apply time: the click must report the missing service.
  registered.length = 0
  client.apply(makeCtx({}))
  const missing = registered.find((entry) => entry.spec.name === 'main').spec.inject()
  assert.deepEqual(await missing.openSession('session-1'), { ok: false, reason: 'service' })

  // A service that registers after apply() must still be picked up per click.
  const opened = []
  const archived = []
  const late = {}
  registered.length = 0
  client.apply(makeCtx(late))
  const lazy = registered.find((entry) => entry.spec.name === 'main').spec.inject()
  late.workspaces = { list: { getSnapshot: () => ({ archivedSessionIds: ['session-old'] }) } }
  late.uiWorkspace = {
    openSession: (id) => opened.push(id),
    unarchiveSession: async (id) => archived.push(id),
  }
  assert.deepEqual(await lazy.openSession('session-new'), { ok: true })
  assert.deepEqual(await lazy.openSession('session-old'), { ok: true })
  assert.deepEqual(opened, ['session-new', 'session-old'])
  assert.deepEqual(archived, ['session-old'])
  assert.deepEqual(await lazy.openSession(''), { ok: false, reason: 'missing' })

  let blank = true
  const initialized = []
  late.sessions = { binding: () => ({ session: { getSnapshot: () => ({ blank }) } }) }
  late.conversation = {
    input: {
      requestDraftInitialization: (_, options) => {
        initialized.push(options)
        return 'applied'
      },
    },
  }
  const record = { sessionId: 'session-new', draft: { text: '需求正文', assets: [] } }
  assert.equal((await lazy.prepareDraft(record)).applied, 'applied')
  blank = false
  assert.equal((await lazy.prepareDraft(record)).alreadyStarted, true)
  assert.deepEqual(initialized, [{ prompt: '需求正文', whenDraftExists: 'keep' }])
  assert.equal((await lazy.prepareDraft({ ...record, continuation: true })).applied, 'applied')
  assert.deepEqual(initialized.at(-1), { prompt: '需求正文', whenDraftExists: 'keep' })
  assert.deepEqual(opened.slice(-2), ['session-new', 'session-new'])
})

test('opening a draft restores its screenshots instead of dropping them', async () => {
  let captured
  globalThis.window = { __ModuleLoader__: { load: (bundle) => { captured = bundle } } }
  const React = fakeReact()
  await import('../lib/client.js')
  const client = (captured ?? globalThis.__taskHubBundle).factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected module: ${name}`)
  })

  const registered = []
  const services = {}
  const target = {
    effect: (fn) => {
      fn()
    },
    on: () => {},
    get: (name) => services[name],
    locale: { register: () => {}, bind: () => (key) => key },
    slots: {
      inject: (_slot, register) => register(),
      register: (spec) => {
        registered.push({ spec })
        return () => {}
      },
    },
  }
  client.apply(new Proxy(target, {
    get(object, prop) {
      if (typeof prop === 'string' && !(prop in object)) throw new Error(`service "${prop}" is not declared by your plugin`)
      return Reflect.get(object, prop)
    },
  }))
  const api = registered.find((entry) => entry.spec.name === 'main').spec.inject()

  const assets = [
    { index: 0, name: 'tapd_0.png', mediaType: 'image/png' },
    { index: 1, name: 'tapd_1.png', mediaType: 'image/png' },
  ]
  const composer = { draft: '', attachmentIds: [], draftRev: 1 }
  let accept = true
  let refuseReplace = false
  const shell = {
    get snapshot() {
      return composer
    },
    addAttachments: (ids) => {
      if (!accept) return false
      composer.attachmentIds.push(...ids)
      return true
    },
  }
  const drafted = []
  const uploadModes = []
  const released = []
  const binding = { session: { getSnapshot: () => ({ blank: true }) } }
  services.workspaces = { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } }
  services.uiWorkspace = { openSession: () => {} }
  services.sessions = { binding: () => binding }
  services.conversation = {
    input: {
      shellFor: () => shell,
      // Mirrors the real facade: 'keep' applies only to an empty composer.
      requestDraftInitialization: (_binding, options) => {
        if (refuseReplace && options.whenDraftExists === 'replace') return 'preserved'
        if (!composer.draft || options.whenDraftExists === 'replace') {
          composer.draft = options.prompt
          composer.draftRev += 1
          return 'applied'
        }
        return 'preserved'
      },
    },
    createDrafts: (_sessionId, files, uploadImages) => {
      uploadModes.push(uploadImages)
      drafted.push(files.map((file) => file.name))
      return files.map((file, index) => ({ id: `draft-${index}` }))
    },
    releaseDraftAttachments: (drafts) => released.push(drafts.map(({ id }) => id)),
  }

  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]), {
    status: 200,
    headers: { 'content-type': 'image/png' },
  })
  try {
    const record = { sessionId: 'session-new', draft: { text: '需求正文', assets } }
    const restored = await api.prepareDraft(record)
    assert.equal(restored.ok, true)
    assert.equal(restored.attachments, 2)
    assert.deepEqual(restored.missing, [])
    assert.deepEqual(composer.attachmentIds, ['draft-0', 'draft-1'])
    assert.deepEqual(drafted, [['tapd_0.png', 'tapd_1.png']])
    assert.deepEqual(uploadModes, [true])

    // A composer that refuses attachments must report them instead of
    // returning a success that leaves an empty composer behind.
    composer.attachmentIds = []
    accept = false
    const refused = await api.prepareDraft(record)
    assert.equal(refused.ok, true)
    assert.equal(refused.attachments, 0)
    assert.deepEqual(refused.missing, ['tapd_0.png', 'tapd_1.png'])
    assert.equal(refused.reason, 'composer')
    assert.deepEqual(released, [['draft-0', 'draft-1']])

    // Text the operator typed themselves wins over the stored draft.
    accept = true
    drafted.length = 0
    composer.draft = '我自己写的'
    const typed = await api.prepareDraft(record)
    assert.equal(typed.preserved, true)
    assert.equal(typed.attachments, 0)
    assert.deepEqual(drafted, [])

    // A composer still holding the pre-upgrade draft is untouched: replace it
    // with the new brief and restore the screenshots it came with.
    composer.draft = '旧模板正文'
    composer.attachmentIds = []
    drafted.length = 0
    const upgraded = await api.prepareDraft({
      sessionId: 'session-new',
      draft: { text: '新正文', previousText: '旧模板正文', assets },
    })
    assert.equal(upgraded.attachments, 2)
    assert.equal(composer.draft, '新正文')
    assert.deepEqual(composer.attachmentIds, ['draft-0', 'draft-1'])

    // The replacement only swaps the text: chips the composer already shows
    // stay, and must not be duplicated by the restore path.
    composer.draft = '旧模板正文'
    composer.attachmentIds = ['existing-1']
    drafted.length = 0
    const refreshed = await api.prepareDraft({
      sessionId: 'session-new',
      draft: { text: '新正文', previousText: '旧模板正文', assets },
    })
    assert.equal(refreshed.attachments, 0)
    assert.equal(refreshed.preserved, undefined)
    assert.equal(composer.draft, '新正文')
    assert.deepEqual(composer.attachmentIds, ['existing-1'])
    assert.deepEqual(drafted, [])

    // A composer opened after the headings were converted but before the
    // layout was compacted holds the sparse text; it is replaceable too.
    composer.draft = '旧模板正文 稀疏版'
    composer.attachmentIds = []
    drafted.length = 0
    const sparseComposer = await api.prepareDraft({
      sessionId: 'session-new',
      draft: { text: '新正文', previousText: '更早的旧模板', previousTextUpgraded: '旧模板正文 稀疏版', assets },
    })
    assert.equal(sparseComposer.attachments, 2)
    assert.equal(composer.draft, '新正文')
    assert.deepEqual(composer.attachmentIds, ['draft-0', 'draft-1'])

    // If the composer refuses the replacement, the operator has not edited it
    // either — the attachments must still be restored instead of dropped.
    composer.draft = '旧模板正文'
    composer.attachmentIds = []
    refuseReplace = true
    drafted.length = 0
    const kept = await api.prepareDraft({
      sessionId: 'session-new',
      draft: { text: '新正文', previousText: '旧模板正文', assets },
    })
    assert.equal(kept.attachments, 2)
    assert.equal(kept.preserved, undefined)
    assert.equal(composer.draft, '旧模板正文')
    assert.deepEqual(composer.attachmentIds, ['draft-0', 'draft-1'])

    const projectDraft = {
      sessionId: 'project-session',
      projectSession: true,
      draft: { text: '项目需求正文', assets: [assets[0], { index: 1, name: 'requirement.pdf' }] },
    }
    composer.draft = ''
    composer.attachmentIds = []
    drafted.length = 0
    let allowDocument = false
    globalThis.fetch = async (_url, request) => {
      const { i } = JSON.parse(request.body)
      if (i === 1 && !allowDocument) return new Response(null, { status: 503 })
      return new Response(new Uint8Array([i + 1]), { headers: { 'content-type': i === 1 ? 'application/pdf' : 'image/png' } })
    }
    assert.deepEqual(await api.prepareDraft(projectDraft), {
      ok: false, reason: 'assets', missing: ['requirement.pdf'],
    })
    assert.deepEqual(drafted, [])
    assert.equal(composer.draft, '')
    allowDocument = true
    assert.equal((await api.prepareDraft(projectDraft)).attachments, 2)
    assert.equal(composer.draft, '项目需求正文')
    assert.deepEqual(drafted, [['tapd_0.png', 'requirement.pdf']])
    assert.deepEqual(composer.attachmentIds, ['draft-0', 'draft-1'])

    const activations = []
    const draftId = 'a2345678-1234-1234-1234-123456789abc'
    const revision = {
      sessionId: 'session-new', continuation: true, draftActivation: 'tapd:101',
      draft: { draftId, previousText: '旧草稿', text: '新的续接草稿', assets },
    }
    globalThis.fetch = async (url, request) => {
      if (!url.endsWith('/draft-activate')) return new Response(new Uint8Array([1, 2, 3]))
      activations.push(JSON.parse(request.body))
      return Response.json({ ok: true, value: { activeDraftId: draftId } })
    }
    composer.draft = '用户自己的内容'
    composer.attachmentIds = []
    assert.equal((await api.prepareDraft(revision)).preserved, true)
    assert.deepEqual(activations, [])
    refuseReplace = false
    composer.draft = '旧草稿'
    composer.attachmentIds = ['existing-1']
    assert.equal((await api.prepareDraft(revision)).attachments, 0)
    assert.deepEqual(activations, [])
    composer.attachmentIds = []
    assert.equal((await api.prepareDraft(revision)).attachments, 2)
    assert.deepEqual(activations, [{ key: 'tapd:101', sessionId: 'session-new', draftId }])
  } finally {
    globalThis.fetch = originalFetch
  }
})

function expand(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) expand(child, out)
    return out
  }
  out.push(node)
  if (typeof node.type === 'function') expand(node.type({ ...node.props }), out)
  else expand(node.props?.children, out)
  return out
}

test('first dispatch defaults to Smart Checkout even with old settings and preserves the ZenTao requirement type', async (testContext) => {
  let captured
  globalThis.window = { __ModuleLoader__: { load: (bundle) => { captured = bundle } } }
  await import('../lib/client.js')
  const story = { source: 'zentao', kind: 'story', requirementType: 'epic', id: 'story-3', shortId: '#3', name: '测试业务需求' }
  const values = [{ settings: { useWorktree: true } }, {
    provider: 'zentao',
    stories: [story],
    statusOptions: { zentao: ['研发中', '测试中', '已发布'] },
  }, false]
  let cursor = 0
  const React = fakeReact()
  React.useState = (initial) => {
    const index = cursor++
    if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial
    return [values[index], (next) => { values[index] = typeof next === 'function' ? next(values[index]) : next }]
  }
  let Panel
  const bundle = captured ?? globalThis.__taskHubBundle
  bundle.factory(() => React).apply({
    effect: (fn) => fn(),
    locale: { register: () => {}, bind: () => (key) => key },
    slots: { inject: (_, fn) => fn(), register: (spec, component) => { if (spec.name === 'main') Panel = component } },
  })
  const nodes = () => {
    cursor = 0
    return expand(Panel({ t: (key) => key }))
  }
  const button = (label) => nodes().find((node) => node.type === 'button' && node.props.children === label)
  assert.ok(nodes().some((node) => node.props?.className === 'tt-board'))
  const settings = nodes().find((node) => node.type === 'button' && node.props.children?.[1] === 'settings')
  assert.equal(button('storagePreview'), undefined)
  settings.props.onClick()
  button('storagePreview').props.onClick()
  assert.equal(nodes().find((node) => node.props?.role === 'dialog').props['aria-label'], 'storagePreview')
  button('close').props.onClick()
  assert.ok(button('storagePreview'))
  button('cancel').props.onClick()
  const card = () => nodes().find((node) => node.props?.className === 'tt-card')
  assert.equal(card().type, 'button')
  assert.equal(card().props['aria-haspopup'], 'dialog')
  assert.equal(button('dispatch'), undefined)
  assert.ok(!nodes().some((node) => node.type === 'button' && node.props.children?.[1] === 'newSession'))
  values[1].stories = [{ ...story, dispatch: { sessionId: 's1', branch: 'issue_3', draftWaiting: true } }]
  assert.match(render(card()), /draftWaiting.*issue_3/)
  assert.equal(expand(card()).filter((node) => node.type === 'button').length, 1)
  values[1].stories = [story]
  assert.equal(button('listView'), undefined)
  assert.equal(button('boardView'), undefined)
  const releaseColumn = () => nodes().find((node) => node.type === 'h2' && node.props.children[0] === '已发布')
  assert.equal(releaseColumn(), undefined)
  const allTab = nodes().find((node) => node.type === 'button' && node.props.children?.[0] === 'filterAll')
  allTab.props.onClick()
  assert.equal(releaseColumn().props.children[1].props.children, 0)
  const searchControl = () => nodes().find((node) => node.props?.className === 'tt-search-control')
  const searchInput = () => expand(searchControl()).find((node) => node.type === 'input')
  assert.equal(searchInput(), undefined)
  expand(searchControl()).find((node) => node.type === 'button').props.onClick()
  assert.equal(searchInput().props.autoFocus, true)
  searchInput().props.onChange({ target: { value: '没有匹配的任务' } })
  assert.equal(card(), undefined)
  assert.equal(releaseColumn(), undefined)
  searchInput().props.onKeyDown({ key: 'Escape', preventDefault() {} })
  assert.equal(searchInput(), undefined)
  let request
  testContext.mock.method(globalThis, 'fetch', async (url, init) => {
    request = { url, body: JSON.parse(init.body) }
    return Response.json({ ok: true, value: { story } })
  })
  await card().props.onClick()
  assert.equal(request.url, '/api/task-hub/story')
  assert.equal(request.body.storyId, story.id)
  assert.ok(nodes().some((node) => node.type === 'button' && node.props.children?.[1] === 'newSession'))
  button('dispatch').props.onClick()
  const dialog = nodes()
  assert.equal(dialog.find((node) => node.props?.className === 'tt-chip tt-chip-id').props.children, '#3')
  const checkoutOption = (label) => expand(nodes().find((node) => node.props?.className === 'tt-options'))
    .find((node) => node.type === 'label' && node.props.children[1].props.children[0] === label)?.props.children[0]
  assert.equal(checkoutOption('dispatchWorktree').props.checked, false)
  assert.equal(checkoutOption('smartCheckout').props.checked, true)
  checkoutOption('dispatchWorktree').props.onChange({ target: { checked: true } })
  assert.equal(checkoutOption('smartCheckout'), undefined)
  checkoutOption('dispatchWorktree').props.onChange({ target: { checked: false } })
  assert.equal(checkoutOption('smartCheckout').props.checked, true)
  dialog.find((node) => node.props?.className === 'tt-input tt-input-key').props.onChange({ target: { value: 'issue_3' } })
  button('dispatchConfirm').props.onClick()
  assert.equal(request.url, '/api/task-hub/dispatch')
  assert.deepEqual(request.body.story, story)
  assert.equal(request.body.useWorktree, false)
  assert.equal(request.body.smartCheckout, true)
})

test('a task session only selects a project and restores the same draft after a navigation failure and remount', async (t) => {
  const states = []
  const refs = []
  let stateCursor = 0
  let refCursor = 0
  const React = fakeReact()
  React.useState = (initial) => {
    const index = stateCursor++
    if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
    return [states[index], (value) => { states[index] = value }]
  }
  React.useRef = (initial) => (refs[refCursor++] ??= { current: initial })
  const { NewSessionModal } = globalThis.__taskHubBundle.factory(() => React).__test
  const task = {
    id: 'story-3', source: 'zentao', projectId: '12', remoteId: '3', kind: 'story', requirementType: 'epic',
    name: '原需求', description: '验收正文',
  }
  const record = { sessionId: 'session-new', workspaceId: 'w2', path: '/repo/two', draft: { text: '禅道需求 #3：原需求\n\n验收正文' } }
  const requests = []
  const prepared = []
  const opened = []
  const manuallyOpened = []
  let attachFailed = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) })
    if (attachFailed) {
      return Response.json({ ok: false, error: {
        code: 'session/workspace-attach-failed', message: '项目绑定失败', details: { sessionId: 'partial-session' },
      } }, { status: 500 })
    }
    return Response.json({ ok: true, value: record })
  })
  const props = {
    t: (key) => key,
    story: { ...task, dispatch: { sessionId: 'old', branch: 'existing-branch' }, attachments: ['do-not-upload'] },
    boot: {
      services: { workspaceRegistry: true, sessionController: true },
      settings: { defaultWorkspacePath: '/repo/one' },
      workspaces: [{ id: 'w1', title: 'One', path: '/repo/one' }, { id: 'w2', title: 'Two', path: '/repo/two' }],
    },
    prepareDraft: async (value) => {
      prepared.push(value)
      return prepared.length === 1 ? { ok: false, reason: 'binding' } : { ok: true, preserved: true }
    },
    openSession: async (id) => {
      manuallyOpened.push(id)
      return { ok: true }
    },
    onPrepared: (result) => opened.push(result),
    onClose() {},
  }
  const nodes = () => {
    stateCursor = refCursor = 0
    return expand(NewSessionModal(props))
  }
  const button = (label) => nodes().find((node) => node.type === 'button' && node.props.children === label)
  const project = nodes().filter((node) => node.type === 'select')
  assert.equal(project.length, 1)
  assert.equal(project[0].props.value, 'w1')
  assert.ok(!nodes().some((node) => node.type === 'input' || node.type === 'textarea'))
  project[0].props.onChange({ target: { value: 'w2' } })

  const create = button('newSessionCreate').props.onClick
  create()
  create()
  await new Promise(setImmediate)
  assert.deepEqual(requests, [{ url: '/api/task-hub/session', body: { workspaceId: 'w2', story: task } }])
  assert.deepEqual(prepared, [record])
  assert.ok(nodes().some((node) => node.props?.role === 'alert' && node.props.children === 'newSessionDraftFailed'))

  button('close').props.onClick()
  states.length = refs.length = 0
  assert.equal(nodes().find((node) => node.type === 'select').props.value, 'w2')
  button('newSessionRetryOpen').props.onClick()
  await new Promise(setImmediate)
  assert.equal(requests.length, 1)
  assert.deepEqual(prepared, [record, record])
  assert.deepEqual(opened, [{ ok: true, preserved: true }])

  states.length = refs.length = 0
  assert.ok(button('newSessionCreate'))

  attachFailed = true
  button('newSessionCreate').props.onClick()
  await new Promise(setImmediate)
  states.length = refs.length = 0
  assert.ok(nodes().some((node) => node.props?.role === 'alert' && node.props.children === '项目绑定失败'))
  assert.equal(button('newSessionCreate'), undefined)
  button('newSessionOpenCreated').props.onClick()
  await new Promise(setImmediate)
  assert.deepEqual(manuallyOpened, ['partial-session'])
  assert.equal(requests.length, 2)
  assert.equal(prepared.length, 2)

  button('close').props.onClick()
  states.length = refs.length = 0
  assert.equal(nodes().find((node) => node.type === 'select').props.disabled, true)
  button('newSessionChooseAnother').props.onClick()
  assert.equal(nodes().find((node) => node.type === 'select').props.disabled, false)
  nodes().find((node) => node.type === 'select').props.onChange({ target: { value: 'w2' } })
  attachFailed = false
  assert.equal(button('newSessionCreate').props.disabled, false)
  button('newSessionCreate').props.onClick()
  await new Promise(setImmediate)
  assert.equal(requests[2].body.workspaceId, 'w2')
})

test('the ZenTao picker supports multiple checkboxes and keeps scope IDs separate', async () => {
  let captured
  globalThis.window = { __ModuleLoader__: { load: (bundle) => { captured = bundle } } }
  await import('../lib/client.js')
  const { SettingsModal } = (captured ?? globalThis.__taskHubBundle).factory(() => fakeReact()).__test
  let draft = {
    provider: 'zentao',
    zentao: { scope: 'product', containerIdsText: '1', containerNames: { 1: 'TMS1.0' } },
  }
  const settings = () => expand(SettingsModal({
    t: (key) => key,
    draft,
    setDraft: (next) => { draft = next },
    projectCatalog: [],
    zentaoCatalog: [
      { kind: 'product', id: '1', name: 'TMS1.0' },
      { kind: 'project', id: '1', name: 'TMS1.0' },
      { kind: 'project', id: '2', name: 'TMS2.0' },
    ],
  }))
  const rows = () => settings().filter((node) => node.props?.className === 'tt-proj-row')
  const providers = settings().find((node) => node.props?.label === 'provider').props.children
  assert.deepEqual(providers.props.children.map((node) => node.props.children), ['providerTapd', 'providerZentao'])
  assert.deepEqual(rows().map((row) => row.props.key), ['product:1'])
  assert.equal(rows()[0].props.children[0].props.checked, true)

  const scope = settings().find((node) => node.props?.label === 'zentaoScope')
  scope.props.children.props.onChange({ target: { value: 'project' } })
  assert.equal(draft.zentao.containerIdsText, '')
  assert.deepEqual(draft.zentao.containerNames, {})
  assert.deepEqual(rows().map((row) => row.props.key), ['project:1', 'project:2'])
  assert.equal(rows()[0].props.children[0].props.checked, false)
  const checkbox = (index) => rows()[index].props.children[0].props
  assert.equal(checkbox(0).type, 'checkbox')
  checkbox(0).onChange()
  checkbox(1).onChange()
  assert.equal(draft.zentao.containerIdsText, '1, 2')
  assert.deepEqual([checkbox(0).checked, checkbox(1).checked], [true, true])
  checkbox(0).onChange()
  assert.equal(draft.zentao.containerIdsText, '2')
  const manual = settings().find((node) => node.props?.label === 'zentaoProjectId')
  manual.props.children.props.onChange({ target: { value: '1，3, 3' } })
  assert.deepEqual([checkbox(0).checked, checkbox(1).checked, checkbox(2).checked], [true, false, true])
})

test('the dispatch dialog treats the branch name as the one field to fill', async () => {
  let captured
  globalThis.window = { __ModuleLoader__: { load: (bundle) => { captured = bundle } } }
  await import('../lib/client.js')
  const client = (captured ?? globalThis.__taskHubBundle).factory((name) => {
    if (name === 'react') return fakeReact()
    throw new Error(`unexpected module: ${name}`)
  })
  const { DispatchModal } = client.__test

  const form = {
    mode: 'workspace',
    workspaceId: 'w1',
    workspacePath: '/tmp/repo',
    baseBranch: 'master',
    useWorktree: false,
    smartCheckout: true,
    prompt: '',
    branchName: '',
  }
  const modal = DispatchModal({
    t: (key) => key,
    story: { id: '1004328', name: '后端-客户端上传文件类型为“报关资料”' },
    boot: { workspaces: [{ id: 'w1', title: 'TMS2.0', path: '/Users/spring/TMS2.0' }] },
    form,
    setForm: () => {},
    onSubmit: () => {},
    onClose: () => {},
    busy: false,
    error: null,
  })
  const nodes = expand(modal)

  const keyField = nodes.find((node) => node.props?.className === 'tt-field tt-field-key')
  assert.ok(keyField, 'branch field must use the accented block')

  const label = keyField.props.children[0]
  assert.equal(label.props.className, 'tt-label tt-label-key')
  assert.equal(label.props.children[0], 'dispatchBranch')
  assert.equal(label.props.children[1].props.className, 'tt-label-badge')
  assert.equal(label.props.children[1].props.children, 'dispatchBranchRequiredTag')

  const input = keyField.props.children[1]
  assert.equal(input.props.className, 'tt-input tt-input-key')
  assert.equal(input.props.autoFocus, true)
  assert.equal(input.props.value, '')

  // Only the branch field is accented; the target/base/prompt fields stay plain.
  assert.equal(nodes.filter((node) => node.props?.className === 'tt-field tt-field-key').length, 1)
  assert.ok(
    nodes.indexOf(keyField) < nodes.findIndex((node) => node.props?.className === 'tt-select'),
    'branch name must come before the workspace picker',
  )

  // Submitting with an empty branch paints the input itself, not just the footer error.
  const invalid = DispatchModal({
    t: (key) => key,
    story: { id: '1004328', name: 'x' },
    boot: { workspaces: [] },
    form,
    setForm: () => {},
    onSubmit: () => {},
    onClose: () => {},
    busy: false,
    error: { message: 'dispatchBranchRequired', code: 'dispatch/missing-branch' },
  })
  const invalidInput = expand(invalid).find((node) => node.type === 'input')
  assert.equal(invalidInput.props.className, 'tt-input tt-input-key tt-input-invalid')

  const plainField = client.__test.Field({ label: 'plain', children: null })
  assert.equal(plainField.props.className, 'tt-field')
  assert.equal(plainField.props.children[0].props.className, 'tt-label')
  // An ordinary field has no accent dot and no badge.
  assert.equal(plainField.props.children[0].props.children[0], 'plain')
  assert.equal(plainField.props.children[0].props.children[1], null)
})

test('the board groups source status labels and searches parent IDs and application', async () => {
  const { filterStories, groupByStatus } = globalThis.__taskHubBundle.factory(() => fakeReact()).__test
  const stories = [
    { id: '1', source: 'tapd', projectId: '12', name: '订单导出', rootShortId: '100427', vStatus: '已上线', app: '操作端、客户端' },
    { id: '2', source: 'zentao', projectId: '12', name: '合单同步', vStatus: '进行中' },
  ]
  const zentaoStory = { source: 'zentao', kind: 'story', status: 'active', vStatus: '进行中' }
  const developing = { ...zentaoStory, id: '3', stageLabel: '研发中' }
  const testing = { ...zentaoStory, id: '4', stageLabel: '测试中' }
  const closed = { ...developing, id: '5', status: 'closed', vStatus: '已关闭', completed: true }
  const groups = groupByStatus([...stories, developing, testing, closed], '未知', ['已上线', '待发布(测试通过)'])
  assert.deepEqual(groups.map(({ name, stories }) => [name, stories.length]), [
    ['已上线', 1], ['进行中', 1], ['研发中', 1], ['测试中', 1], ['已关闭', 1], ['待发布(测试通过)', 0],
  ])
  assert.deepEqual(filterStories(stories, '#100427 导出', 'tapd:12', '客户端'), [stories[0]])
  assert.deepEqual(filterStories(stories, '', 'zentao:12', ''), [stories[1]])
})

test('continuing a linked conversation hides checkout fields and keeps historical conversations selectable', () => {
  const { DispatchModal } = globalThis.__taskHubBundle.factory(() => fakeReact()).__test
  const nodes = expand(DispatchModal({
    t: (key) => key,
    story: {
      id: 'story-3', name: '业务需求',
      dispatch: {
        sessionId: 'recent', branch: 'feature/recent',
        previousSessions: [{ sessionId: 'older', branch: 'feature/older' }],
      },
    },
    form: { conversation: 'existing', sessionId: 'older', prompt: '' },
  }))
  assert.ok(nodes.some((node) => node.type === 'button' && node.props.children === 'newConversation'))
  assert.ok(nodes.some((node) => node.type === 'button' && node.props.children === 'prepareExisting'))
  assert.equal(nodes.filter((node) => node.type === 'option').map((node) => node.props.value).join(','), 'recent,older')
  assert.ok(!nodes.some((node) => node.props?.className === 'tt-input tt-input-key'))
})

test('a new conversation on a dispatched task shows the saved branch and skips checkout fields', () => {
  const { DispatchModal } = globalThis.__taskHubBundle.factory(() => fakeReact()).__test
  const modal = DispatchModal({
    t: (key) => key,
    story: {
      id: 'story-3', name: '业务需求',
      dispatch: { sessionId: 'recent', branch: 'feature/original', worktreePath: '/tmp/worktree' },
    },
    form: { conversation: 'new', prompt: '' },
  })
  const nodes = expand(modal)
  assert.ok(nodes.some((node) => node.type === 'button' && node.props.children === 'prepareNew'))
  assert.ok(nodes.some((node) => node.type === 'code' && node.props.children === 'feature/original'))
  assert.ok(nodes.some((node) => node.props?.className === 'tt-modal tt-modal-compact'))
  const checkout = nodes.find((node) => node.props?.className === 'tt-dispatch-checkout')
  assert.equal(checkout.props.title, '/tmp/worktree')
  const extra = nodes.find((node) => node.type === 'details')
  assert.equal(extra.props.open, undefined)
  assert.ok(!nodes.some((node) => node.type === 'input' || node.type === 'select'))
})

test('requirement detail modal shows the description on the left and read-only fields on the right', () => {
  const client = globalThis.__taskHubBundle.factory(() => fakeReact())
  const { StoryDetailModal } = client.__test
  const markup = render(StoryDetailModal({
    t: (key) => key,
    story: {
      id: 'story-101',
      remoteId: '101',
      source: 'zentao',
      shortId: '#101',
      name: '测试用户需求',
      vStatus: '进行中',
      description: '<p>背景：</p><p>功能需求：<br>1、新增上传</p>',
      iterationName: '迭代A',
      app: '德速TMS2.0操作端',
      priorityLabel: '紧急',
      owner: '张三',
      begin: '2026-11-02',
      due: '2026-11-06',
      estimate: '8',
      creator: '李四',
      created: '2026-11-02 17:51:30',
      modified: '2026-11-17 14:31:05',
      rootShortId: '#100',
      rootName: '父需求',
      url: 'https://x',
    },
    loading: false,
    failed: false,
    onClose: () => {},
    onDispatch: () => {},
  }))
  assert.match(markup, /requirementInfo/)
  assert.match(markup, /背景：/)
  assert.match(markup, /功能需求：/)
  assert.match(markup, /1、新增上传/)
  assert.match(markup, /basicInfo/)
  assert.match(markup, /迭代A/)
  assert.match(markup, /2026-11-06/)
  assert.match(markup, /父需求/)
  assert.match(markup, /openSource/)
  assert.doesNotMatch(markup, /<input|<textarea|<select/)
})

test('requirement detail sheet lists attachments and comments and stays read-only', () => {
  const client = globalThis.__taskHubBundle.factory(() => fakeReact())
  const { StoryDetailModal } = client.__test
  const markup = render(StoryDetailModal({
    t: (key) => key,
    story: {
      id: '101',
      source: 'tapd',
      shortId: '1004478',
      name: '后端-卡航合单--WMS出库信息回调箱号处理逻辑',
      status: '新建(需求设计中)',
      description: 'WMS 出库回传箱号，匹配订单的入库箱号。',
      url: 'https://www.tapd.cn/',
    },
    attachments: [
      { id: '9', name: '卡航合单_整体业务流程图.png', size: 2048, owner: '叶又财', created: '2026-11-17 11:20:58' },
    ],
    comments: [
      { id: '5', author: '叶又财', created: '2026-11-06 18:10', text: '配置中：去掉编辑功能' },
    ],
    loading: false,
    failed: false,
    error: '',
    onClose: () => {},
    onDispatch: () => {},
  }))
  // The fake renderer drops class names, so assert the sheet structure itself.
  assert.match(markup, /<div><aside><header>/)
  assert.match(markup, /attachments · 1/)
  assert.match(markup, /卡航合单_整体业务流程图\.png/)
  assert.match(markup, /PNG/)
  assert.match(markup, /2 KB/)
  assert.match(markup, /comments · 1/)
  assert.match(markup, /配置中：去掉编辑功能/)
  assert.match(markup, /叶又财/)
  assert.doesNotMatch(markup, /<input|<textarea|<select/)
})

test('requirement detail sheet shows screenshots from older hosts inside the description section', () => {
  const client = globalThis.__taskHubBundle.factory(() => fakeReact())
  const { StoryDetailModal } = client.__test
  const markup = render(StoryDetailModal({
    t: (key) => key,
    story: {
      id: '101',
      source: 'tapd',
      shortId: '1003274',
      name: '后端-客户端列表新增打印状态',
      status: '已完成',
      description: '对比截图见下。',
    },
    images: [{ name: '订单列表.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' }],
    attachments: [],
    comments: [],
    loading: false,
    failed: false,
    error: '',
    onClose: () => {},
    onDispatch: () => {},
  }))
  assert.match(markup, /<section><div>对比截图见下。<button><img><\/img><\/button><\/div><\/section>/)
  assert.doesNotMatch(markup, /images · 1/)
})

test('requirement detail rendering preserves styled paragraphs and semantic table cells', (t) => {
  const text = (value) => ({ nodeType: 3, nodeValue: value })
  const element = (localName, childNodes = [], props = {}) => ({
    nodeType: 1,
    localName,
    childNodes,
    children: childNodes.filter((child) => child.nodeType === 1),
    getAttribute: () => null,
    ...props,
    style: { textDecoration: '', textDecorationLine: '', ...props.style },
  })
  const paragraph = element('p', [text('必填字段')], {
    style: { fontWeight: 'bold', backgroundImage: 'url(https://example.test/pixel)' },
  })
  const header = element('th', [text('说明')], { scope: 'col', colSpan: 2, rowSpan: 1 })
  const table = element('table', [
    element('colgroup', [element('col', [], { span: 2 })], { span: 1 }),
    element('thead', [element('tr', [header])]),
    element('tbody', [element('tr', [element('td', [element('strong', [text('体积')])])])]),
  ])
  globalThis.document = { createElement: () => ({ content: { childNodes: [paragraph, table] } }) }
  t.after(() => { delete globalThis.document })
  const { StoryDetailModal } = globalThis.__taskHubBundle.factory(() => fakeReact()).__test
  const nodes = expand(StoryDetailModal({
    t: (key) => key,
    story: { name: '卡航合单', source: 'tapd', description: '<p>必填字段</p><table></table>' },
  }))
  const body = nodes.find((node) => node.props?.className === 'tt-sheet-desc')
  const content = expand(body)
  assert.deepEqual(content.find((node) => node.type === 'p').props.style, { fontWeight: 700 })
  assert.equal(content.find((node) => node.type === 'col').props.span, 2)
  const cell = content.find((node) => node.type === 'th')
  assert.equal(cell.props.scope, 'col')
  assert.equal(cell.props.colSpan, 2)
  assert.match(render(body), /<tbody><tr><td><strong>体积<\/strong><\/td><\/tr><\/tbody>/)
})

test('requirement detail highlights source fields and provides session actions', () => {
  const { StoryDetailModal } = globalThis.__taskHubBundle.factory(() => fakeReact()).__test
  const story = {
    id: '101', name: '卡航合单', source: 'tapd', status: 'planning', vStatus: '新建(需求设计中)',
    priorityLabel: '紧急', app: '操作端', url: 'https://www.tapd.cn/story',
    dispatch: { sessionId: 'existing-session', branch: 'issue_101', draft: { text: '已准备的需求' } },
  }
  const calls = []
  const props = {
    story, t: (key) => key,
    onOpen: (...args) => calls.push(args),
    onDispatch: (entry) => calls.push(entry),
    onNewSession: (entry) => calls.push(['newSession', entry]),
    onSync: () => calls.push('sync'),
  }
  const button = (nodes, key) => nodes.find((node) => node.type === 'button' &&
    (node.props.children === key || Array.isArray(node.props.children) && node.props.children.includes(key)))
  const nodes = expand(StoryDetailModal(props))
  for (const [label, tone] of [['新建(需求设计中)', 'amber'], ['紧急', 'red'], ['操作端', 'amber']]) {
    assert.ok(nodes.some((node) => node.type === 'span' && node.props.children === label &&
      node.props.className?.includes('tt-badge-' + tone)))
  }
  button(nodes, 'openSession').props.onClick()
  button(nodes, 'dispatch').props.onClick()
  button(nodes, 'newSession').props.onClick()
  button(nodes, 'syncRequirement').props.onClick()
  assert.deepEqual(calls, [['existing-session', story.dispatch], story, ['newSession', story], 'sync'])
  const missing = expand(StoryDetailModal({
    ...props, loading: true, story: { ...story, dispatch: { ...story.dispatch, sessionMissing: true } },
  }))
  assert.equal(button(missing, 'openSession'), undefined)
  assert.ok(button(missing, 'redispatch'))
  assert.equal(button(missing, 'syncRequirement').props.disabled, true)
  const pending = expand(StoryDetailModal({
    ...props, onBackfill: (entry) => calls.push(entry), story: { ...story, dispatch: { ...story.dispatch, draftPending: true } },
  }))
  assert.equal(button(pending, 'openSession'), undefined)
  button(pending, 'retryDraft').props.onClick()
  assert.equal(calls.at(-1).dispatch.draftPending, true)
})

test('composer dock retries transient failures and discards stale retries on session changes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const React = fakeReact()
  const refs = []
  let refIndex = 0
  let deps
  let dispose
  React.useRef = (initial) => (refs[refIndex++] ??= { current: initial })
  React.useEffect = (setup, next) => {
    if (!deps || next.some((value, index) => value !== deps[index])) {
      dispose?.()
      deps = next
      dispose = setup()
    }
  }
  const client = globalThis.__taskHubBundle.factory(() => React)
  let dock
  client.apply({
    effect: (fn) => fn(), on: () => {}, get: () => undefined,
    locale: { register: () => {}, bind: () => (key) => key },
    slots: {
      inject: (_slot, register) => register(),
      register(spec, component) {
        if (spec.name === 'conversation.input.dock') dock = component
        return () => {}
      },
    },
  })

  const calls = []
  const guards = {}
  const restore = async (id, actions) => {
    calls.push(id)
    guards[id] = actions.canRestore
    if (id === 'b' || id === 'busy' || (id === 'a' && calls.length === 1)) return { ok: false, retryable: true }
    return { ok: true }
  }
  const renderDock = (id, attachmentIds = []) => {
    refIndex = 0
    dock({
      sessionId: id, restore, inputActions: {},
      useInput: (select) => select({ draft: '需求草稿', attachmentIds }),
    })
  }
  const flush = () => new Promise(setImmediate)
  renderDock('a')
  await flush()
  assert.deepEqual(calls, ['a'])
  t.mock.timers.tick(200)
  await flush()
  assert.deepEqual(calls, ['a', 'a'])

  renderDock('a', ['attached'])
  renderDock('a')
  await flush()
  assert.deepEqual(calls, ['a', 'a'], 'removing a chip must not automatically add it back')

  renderDock('b')
  await flush()
  renderDock('c')
  await flush()
  assert.equal(guards.b(), false)
  t.mock.timers.tick(5000)
  await flush()
  assert.deepEqual(calls, ['a', 'a', 'b', 'c'])
  renderDock('busy')
  await flush()
  for (const delay of [200, 500, 1000, 2000, 5000]) {
    t.mock.timers.tick(delay)
    await flush()
  }
  assert.equal(calls.filter((id) => id === 'busy').length, 5)
  dispose?.()
})

test('composer restorer rebuilds draft files from the host descriptors', async () => {
  const bundle = globalThis.__taskHubBundle
  assert.ok(bundle, 'client bundle was not captured')
  const React = fakeReact()
  const client = bundle.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected module: ${name}`)
  })

  const created = []
  let sessionReady = true
  let draftPending = false
  const sessions = { binding: (sessionId) => sessionReady && ({ session: { getSnapshot: () => ({ blank: !sessionId.endsWith('-sent') }) } }) }
  const conversation = {
    createDrafts(sessionId, files, uploadImages) {
      created.push({ sessionId, files, uploadImages })
      return [{ id: 'draft-file-1' }]
    },
    releaseDraftAttachments() {},
  }
  const registered = []
  const ctx = {
    effect: (fn) => { fn() },
    on: () => {},
    get: (name) => ({ conversation, sessions })[name],
    locale: { register: () => {}, bind: () => (key) => key },
    slots: {
      inject: (_slot, register) => register(),
      register: (spec, component) => {
        registered.push({ spec, component })
        return () => {}
      },
    },
  }
  client.apply(ctx)
  const entry = registered.find((item) => item.spec.name === 'conversation.input.dock')
  const restore = entry.spec.inject().restore

  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, request) => {
    const target = String(url)
    if (target.endsWith('/session-record')) {
      const { sessionId } = JSON.parse(request.body)
      return Response.json({
        ok: true,
        value: {
          sessionId,
          projectSession: sessionId.startsWith('project'),
          draftPending,
          draft: {
            text: '需求说明',
            draftId: 'draft-id',
            assets: [{ index: 0, name: 'shot.png', mediaType: 'image/png' }],
          },
        },
      })
    }
    if (target.endsWith('/asset')) {
      return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } })
    }
    throw new Error(`unexpected fetch ${target}`)
  }
  try {
    const attached = []
    const composer = {
      canRestore: () => attached.length === 0,
      addAttachments(ids) {
        attached.push(...ids)
        return true
      },
    }
    draftPending = true
    assert.deepEqual(await restore('session-restore-test', composer), { ok: false, retryable: true })
    draftPending = false
    sessionReady = false
    assert.deepEqual(await restore('session-restore-test', composer), { ok: false, retryable: true })
    sessionReady = true
    assert.deepEqual(await restore('session-restore-test', composer), { ok: true })
    assert.deepEqual(attached, ['draft-file-1'])
    assert.equal(created.length, 1)
    assert.equal(created[0].sessionId, 'session-restore-test')
    assert.equal(created[0].files[0].name, 'shot.png')
    assert.equal(created[0].files[0].type, 'image/png')
    assert.equal(created[0].uploadImages, true)

    assert.deepEqual(await restore('session-restore-test', composer), { ok: false, retryable: false })
    attached.length = 0
    assert.deepEqual(await restore('session-restore-test', composer), { ok: true }, 'an eligible reopened composer can restore again')
    assert.deepEqual(await restore('project-sent', {
      canRestore: () => true,
      addAttachments: () => assert.fail('a sent session must not restore the original files'),
    }), { ok: false, retryable: false })
    assert.deepEqual(await restore('dispatch-sent', {
      canRestore: () => true,
      addAttachments: () => assert.fail('a sent dispatch session must not restore the original files'),
    }), { ok: false, retryable: false })
    attached.length = 0
    assert.deepEqual(await restore('dispatch-draft', {
      canRestore: () => attached.length === 0,
      addAttachments(ids) {
        attached.push(...ids)
        return true
      },
    }), { ok: true })
    assert.deepEqual(attached, ['draft-file-1'])
    assert.equal(created.length, 3)
  } finally {
    globalThis.fetch = originalFetch
  }
})
