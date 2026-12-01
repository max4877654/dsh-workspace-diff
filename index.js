// 工作区变动注入 v0.4.0
// 每轮只注入「本会话没见过的外部/他人改动」，相同改动只显示一次；
// 本会话自己的写入（write/edit 工具）不会出现在清单里。
// 用 agent.ctx.systemPrompt.context —— 宿主只在内容真的变了才追加，所以不变就不涨上下文。
// 设置页在「设置 → 工作区变动」：开关、行数、每会话状态（ack/writes）、诊断日志、重置。
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

export const name = 'workspace-diff'
export const inject = ['agents', 'timer']

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const CONFIG_FILE = join(HOME, 'workspace-diff-config.json')
const STATE_DIR = join(HOME, 'workspace-diff-state')
const LEGACY_STATE_FILE = join(HOME, 'workspace-diff-state.json')

function diag(line) {
  try {
    appendFileSync(join(HOME, 'workspace-diff.log'), new Date().toISOString() + '  ' + line + '\n', 'utf8')
  } catch {}
}

function loadConfig() {
  try {
    const raw = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'))
    const off = Array.isArray(raw.off) ? raw.off.map(String) : []
    const maxLines = Number(raw.maxLines)
    return { off, maxLines: Number.isFinite(maxLines) && maxLines > 0 ? Math.round(maxLines) : null }
  } catch {
    return { off: [], maxLines: null }
  }
}

function saveConfig(cfg) {
  try {
    mkdirSync(dirname(CONFIG_FILE), { recursive: true })
    writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8')
    return true
  } catch (error) {
    diag('写配置失败：' + String((error && error.message) || error))
    return false
  }
}

// ---------- 每会话状态（分片存储）----------
// ack = 已显示过的外部改动指纹；writes = 本会话写入指纹。
// 每个会话一个 <sid>.json，并发写互不覆盖；会话文件数有上限，超限按最久未写淘汰。

export const MAX_SESSIONS = 50

export function createStateStore(stateDir, maxSessions = MAX_SESSIONS, tidyIntervalMs = 60000) {
  const mem = new Map()
  let lastTidy = 0

  function fileFor(sid) {
    return join(stateDir, String(sid).replace(/[^a-zA-Z0-9._-]/g, '_') + '.json')
  }

  function load(sid) {
    if (mem.has(sid)) return mem.get(sid)
    let s = null
    try {
      const j = JSON.parse(readFileSync(fileFor(sid), 'utf8'))
      if (j && typeof j === 'object' && j.ack && j.writes && typeof j.root === 'string') s = j
    } catch {}
    mem.set(sid, s)
    return s
  }

  function get(sid, root) {
    const cur = load(sid)
    if (cur && cur.root === root) return cur
    const s = { root, ack: {}, writes: {} }
    mem.set(sid, s)
    return s
  }

  function save(sid) {
    const s = mem.get(sid)
    if (!s || typeof s.root !== 'string') return
    try {
      mkdirSync(stateDir, { recursive: true })
      writeFileSync(fileFor(sid), JSON.stringify(s), 'utf8')
      tidy()
    } catch (error) {
      diag('写状态失败：' + String((error && error.message) || error))
    }
  }

  function tidy() {
    const now = Date.now()
    if (now - lastTidy < tidyIntervalMs) return
    lastTidy = now
    try {
      if (!existsSync(stateDir)) return
      const files = readdirSync(stateDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => ({ f, m: statSync(join(stateDir, f)).mtimeMs }))
      if (files.length <= maxSessions) return
      files.sort((a, b) => a.m - b.m)
      for (const item of files.slice(0, files.length - maxSessions)) {
        try {
          rmSync(join(stateDir, item.f), { force: true })
        } catch {}
      }
    } catch {}
  }

  function migrateLegacy(legacyFile) {
    try {
      if (!existsSync(legacyFile)) return 0
      const j = JSON.parse(readFileSync(legacyFile, 'utf8'))
      const sessions = (j && j.sessions) || {}
      let n = 0
      for (const sid of Object.keys(sessions)) {
        const s = sessions[sid]
        if (!s || typeof s.root !== 'string' || !s.ack || !s.writes) continue
        mem.set(sid, s)
        save(sid)
        n++
      }
      try {
        renameSync(legacyFile, legacyFile + '.migrated')
      } catch {}
      return n
    } catch (error) {
      diag('迁移旧状态失败：' + String((error && error.message) || error))
      return 0
    }
  }

  function list() {
    const out = []
    try {
      if (!existsSync(stateDir)) return out
      for (const f of readdirSync(stateDir)) {
        if (!f.endsWith('.json')) continue
        const p = join(stateDir, f)
        try {
          const j = JSON.parse(readFileSync(p, 'utf8'))
          if (j && typeof j.root === 'string') {
            out.push({
              sid: f.replace(/\.json$/, ''),
              root: j.root,
              ack: Object.keys(j.ack || {}).length,
              writes: Object.keys(j.writes || {}).length,
              file: p,
              mtime: statSync(p).mtimeMs,
            })
          }
        } catch {}
      }
    } catch {}
    out.sort((a, b) => a.mtime - b.mtime)
    return out
  }

  function clear(sid) {
    try {
      if (sid) {
        mem.delete(sid)
        rmSync(fileFor(sid), { force: true })
      } else {
        mem.clear()
        if (existsSync(stateDir)) {
          for (const f of readdirSync(stateDir)) {
            if (f.endsWith('.json')) rmSync(join(stateDir, f), { force: true })
          }
        }
      }
      return true
    } catch (error) {
      diag('清空状态失败：' + String((error && error.message) || error))
      return false
    }
  }

  return { get, save, migrateLegacy, list, clear }
}

// 一个会话里最多留这么多条，免得几个月后状态文件长成一本黄页
export const KEEP_PER_SESSION = 200
export function prune(sess) {
  for (const key of ['ack', 'writes']) {
    const bag = sess[key] || {}
    const keys = Object.keys(bag)
    if (keys.length <= KEEP_PER_SESSION) continue
    for (const k of keys.slice(0, keys.length - KEEP_PER_SESSION)) delete bag[k]
  }
}

export function fingerprint(dir, relPath) {
  try {
    const buf = readFileSync(join(dir, relPath.split('/').join('\\')))
    return 'h:' + createHash('sha1').update(buf).digest('hex')
  } catch {
    return 'DEL'
  }
}

export function parseRows(raw) {
  const out = []
  for (const line of raw.split('\n').map((s) => s.trimEnd())) {
    if (!line) continue
    const code = line.slice(0, 2)
    let path = line.slice(3)
    const arrow = path.indexOf(' -> ')
    if (arrow >= 0) path = path.slice(arrow + 4)
    if (path.startsWith('"')) {
      try {
        path = JSON.parse(path)
      } catch {
        path = path.replace(/^"|"$/g, '')
      }
    }
    out.push({ code, path: path.replace(/\\/g, '/').toLowerCase() })
  }
  return out
}

export function normalizeRel(dir, absPath) {
  try {
    if (typeof absPath !== 'string' || !absPath) return ''
    const s = absPath
    // 工具参数可能是相对路径（相对会话工作目录 = 仓库根），直接当作仓库内相对路径
    const isAbs = s.startsWith('/') || /^[A-Za-z]:[\\/]/.test(s)
    if (!isAbs) {
      const rel = s.replace(/\\/g, '/').toLowerCase()
      return rel && !rel.startsWith('..') ? rel : ''
    }
    const rel = relative(resolve(dir), resolve(s))
    if (!rel || rel.startsWith('..') || rel.includes(':')) return ''
    return rel.replace(/\\/g, '/').toLowerCase()
  } catch {
    return ''
  }
}

function isRepo(dir) {
  try {
    return typeof dir === 'string' && dir.length > 1 && existsSync(join(dir, '.git'))
  } catch {
    return false
  }
}

// DSH 自己的工作区登记表：~/.dsh/storages/workspace.json
// 结构 { unit, global, tables: { workspaces: { <id>: { path, title, sessionIds, ... } } } }
let registryCache = { at: 0, items: [], bySession: new Map() }
function readRegistry() {
  const now = Date.now()
  if (now - registryCache.at < 10000) return registryCache
  const items = []
  const bySession = new Map()
  try {
    const j = JSON.parse(readFileSync(join(HOME, 'storages', 'workspace.json'), 'utf8'))
    const table = (j && j.tables && j.tables.workspaces) || {}
    for (const id of Object.keys(table)) {
      const w = table[id] || {}
      if (typeof w.path !== 'string' || !w.path) continue
      items.push({ id, path: w.path, title: w.title || w.path.split(/[\\/]/).filter(Boolean).pop() })
      for (const sid of Array.isArray(w.sessionIds) ? w.sessionIds : []) bySession.set(String(sid), w.path)
    }
  } catch {}
  registryCache = { at: now, items, bySession }
  return registryCache
}

function deepFindRepo(obj, depth, seen) {
  if (!obj || typeof obj !== 'object' || depth > 3 || seen.has(obj)) return ''
  seen.add(obj)
  let keys = []
  try {
    keys = Object.keys(obj)
  } catch {
    return ''
  }
  const limit = Array.isArray(obj) ? Math.min(keys.length, 30) : keys.length
  for (let i = 0; i < limit; i++) {
    const k = keys[i]
    let v
    try {
      v = obj[k]
    } catch {
      continue
    }
    if (typeof v === 'string') {
      if (isRepo(v)) return v
    } else if (v && typeof v === 'object') {
      const r = deepFindRepo(v, depth + 1, seen)
      if (r) return r
    }
  }
  return ''
}

function findRepoRoot(agent) {
  const s = (agent && agent.session) || {}
  for (const k of ['cwd', 'workspace', 'workdir', 'projectDir', 'workingDirectory', 'root', 'directory']) {
    if (typeof s[k] === 'string' && isRepo(s[k])) return s[k]
  }
  if (agent && typeof agent.cwd === 'string' && isRepo(agent.cwd)) return agent.cwd
  return deepFindRepo(s, 0, new Set()) || deepFindRepo(agent, 0, new Set()) || ''
}

function readStatus(dir) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', 'status', '--porcelain', '--untracked-files=all'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return ''
  }
}

function render(shown, changed, added, deleted, maxLines) {
  if (!shown.length) return ''
  const head = `【工作区外部改动】新发现 ${shown.length} 处（改 ${changed} · 新 ${added} · 删 ${deleted}）`
  const rows = shown.slice(0, maxLines).map((r) => `  ${r.code} ${r.path}`)
  const rest = shown.length - rows.length
  return head + '\n' + rows.join('\n') + (rest > 0 ? `\n  ……还有 ${rest} 处` : '')
}

export function apply(ctx, config = {}) {
  const configMaxLines = Number(config.maxLines) > 0 ? Number(config.maxLines) : 12
  function effectiveMaxLines() {
    const saved = loadConfig().maxLines
    const n = saved && saved > 0 ? saved : configMaxLines
    return Math.max(1, Math.min(100, Math.round(n)))
  }
  const store = createStateStore(STATE_DIR)
  store.migrateLegacy(LEGACY_STATE_FILE)
  const cache = new Map()
  const pendingAck = new Map() // sid -> { root, rows }：等这一轮产出 assistant 消息才落 ack
  const resolved = new Map()
  const logged = new Set()
  const mounted = new WeakMap()

  function isOff(root) {
    try {
      return loadConfig().off.includes(root)
    } catch {
      return false
    }
  }

  // 这一轮真的说出口了，才把「看过」落盘
  function commitPending(sid) {
    const p = pendingAck.get(sid)
    if (!p) return
    pendingAck.delete(sid)
    try {
      const sess = store.get(sid, p.root)
      for (const row of p.rows) sess.ack[row.path] = row.fp
      prune(sess)
      store.save(sid)
    } catch (error) {
      diag('落 ack 失败：' + String((error && error.message) || error))
    }
  }

  function rootFor(agent) {
    const sid = String((agent && agent.session && agent.session.id) || '?')
    if (resolved.has(sid)) return resolved.get(sid)
    const byReg = readRegistry().bySession.get(sid)
    const root = byReg && isRepo(byReg) ? byReg : findRepoRoot(agent)
    resolved.set(sid, root)
    if (!logged.has(sid)) {
      logged.add(sid)
      diag(`session=${sid} 仓库根=${root || '(没找到 .git，对这条会话静默)'} 来源=${byReg ? '登记表' : '扫描'}`)
    }
    return root
  }

  function textFor(agent) {
    try {
      const dir = rootFor(agent)
      if (!dir || isOff(dir)) return ''
      const sid = String((agent && agent.session && agent.session.id) || '?')
      if (sid === '?') return ''
      const now = Date.now()
      const hit = cache.get(sid)
      if (hit && now - hit.at < 1500) return hit.text
      const raw = readStatus(dir)
      if (!raw) {
        cache.set(sid, { at: now, text: '', count: 0 })
        return ''
      }
      const sess = store.get(sid, dir)
      const shown = []
      const pending = []
      let changed = 0
      let added = 0
      let deleted = 0
      for (const r of parseRows(raw)) {
        const fp = fingerprint(dir, r.path)
        if (sess.ack[r.path] === fp) continue // 已显示过且内容没再变
        const wfp = sess.writes[r.path]
        if (wfp !== undefined && wfp === fp) continue // 本会话自己的写入
        shown.push(r)
        pending.push({ path: r.path, fp })
        if (r.code.includes('D')) deleted++
        else if (r.code === '??' || r.code.includes('A')) added++
        else changed++
      }
      if (!shown.length) {
        cache.set(sid, { at: now, text: '', count: 0 })
        return ''
      }
      // 先不落 ack：等这一轮真的产出 assistant 消息（commitPending）才算「看过」，
      // 不然装配失败/中途停止时这些改动会被默默吃掉。
      pendingAck.set(sid, { root: dir, rows: pending })
      const text = render(shown, changed, added, deleted, effectiveMaxLines())
      cache.set(sid, { at: now, text, count: shown.length })
      return text
    } catch (error) {
      diag('算变动失败：' + String((error && error.message) || error))
      return ''
    }
  }

  function attach(agent) {
    try {
      if (!agent || !agent.ctx || !agent.ctx.systemPrompt) return false
      if (mounted.has(agent)) return false
      const off = agent.ctx.systemPrompt.context({
        name: 'workspace-diff',
        order: 950,
        interpolate: false,
        text: () => textFor(agent),
      })
      mounted.set(agent, off)
      diag('已挂上 ' + String((agent.session && agent.session.id) || '?'))
      return true
    } catch (error) {
      diag('挂 context 失败：' + String((error && error.message) || error))
      return false
    }
  }

  // ack 延迟落盘：assistant/message 是持久化 session 事件类型，不是 Cordis 事件名；
  // 正确的观察方式是监听 session/event 并按 event.type 过滤。
  try {
    ctx.on('session/event', (session, event) => {
      try {
        if (!event || event.type !== 'assistant/message') return
        const sid = session && String(session.id)
        if (!sid) return
        commitPending(sid)
      } catch (error) {
        diag('session/event 处理失败：' + String((error && error.message) || error))
      }
    })
  } catch (error) {
    diag('session/event 挂不上：' + String((error && error.message) || error))
  }

  // 记录本会话自己的写入：只认 write / edit 工具（间接写入不追踪，见 DETAIL.md）
  try {
    ctx.on('tools/result', (exec, result) => {
      try {
        const toolName = exec && exec.name
        if (toolName !== 'write' && toolName !== 'edit') return
        if (result && result.isError) {
          diag(`tools/result: ${toolName} 失败结果不记入写入集`)
          return
        }
        const args = (exec && exec.arguments) || {}
        const absPath = typeof args.file_path === 'string' ? args.file_path : ''
        if (!absPath) {
          diag(`tools/result: ${toolName} 无 file_path 参数`)
          return
        }
        const agent = exec && exec.agent
        let sid = agent && agent.session && String(agent.session.id)
        if (!sid && agent && typeof agent.id === 'string') sid = String(agent.id)
        if (!sid && exec && typeof exec.sessionId === 'string') sid = exec.sessionId
        if (!sid && exec && exec.session && typeof exec.session === 'string') sid = exec.session
        if (!sid) {
          diag(`tools/result: ${toolName} 拿不到 sid，exec 键=${Object.keys(exec || {}).join(',')}，agent 键=${agent ? Object.keys(agent).join(',') : '(undefined)'}`)
          // 兜底：若本进程只解析出一个仓库，就当作那个会话
          const keys = [...resolved.keys()]
          if (keys.length === 1) sid = keys[0]
          if (!sid) return
        }
        const dir = resolved.get(sid)
        if (!dir) {
          diag(`tools/result: ${toolName} sid=${sid} 未解析到仓库`)
          return
        }
        const rel = normalizeRel(dir, absPath)
        if (!rel) {
          diag(`tools/result: ${toolName} ${absPath} 不在仓库内`)
          return
        }
        const sess = store.get(sid, dir)
        sess.writes[rel] = fingerprint(dir, rel)
        cache.delete(sid)
        store.save(sid)
        diag(`tools/result: ${toolName} 已记入写入集 ${rel}`)
      } catch (error) {
        diag('记录本会话写入失败：' + String((error && error.message) || error))
      }
    })
  } catch (error) {
    diag('tools/result 挂不上：' + String((error && error.message) || error))
  }

  try {
    ctx.on('agent/created', (payload) => attach(payload && payload.agent ? payload.agent : payload))
  } catch (error) {
    diag('agent/created 挂不上：' + String((error && error.message) || error))
  }

  try {
    if (ctx.agents && typeof ctx.agents.list === 'function') {
      const tick = () => {
        try {
          for (const a of ctx.agents.list() || []) attach(a)
        } catch {}
      }
      tick()
      ctx.effect(() => ctx.interval(tick, 2000))
    }
  } catch (error) {
    diag('轮询补挂失败：' + String((error && error.message) || error))
  }

  // ---------- 设置页用的小接口 ----------

  let listCache = { at: 0, value: null }

  function listWorkspaces() {
    const now = Date.now()
    if (listCache.value && now - listCache.at < 5000) return listCache.value
    const cfg = loadConfig()
    const items = []
    const seen = new Set()
    for (const w of readRegistry().items) {
      seen.add(w.path)
      const repo = isRepo(w.path)
      items.push({
        path: w.path,
        name: w.title,
        repo,
        enabled: !cfg.off.includes(w.path),
        pending: repo ? readStatus(w.path).split('\n').filter((l) => l.trim()).length : 0,
      })
    }
    for (const p of cfg.off) {
      if (seen.has(p)) continue
      const repo = isRepo(p)
      items.push({
        path: p,
        name: p.split(/[\\/]/).filter(Boolean).pop() || p,
        repo,
        enabled: false,
        pending: repo ? readStatus(p).split('\n').filter((l) => l.trim()).length : 0,
      })
    }
    items.sort((a, b) => String(a.name).localeCompare(String(b.name)))
    const value = { ok: true, items, maxLines: effectiveMaxLines(), config: CONFIG_FILE }
    listCache = { at: now, value }
    return value
  }

  async function readBody(req) {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const text = Buffer.concat(chunks).toString('utf8')
    return text ? JSON.parse(text) : {}
  }

  function mount(path, handler) {
    const run = (c) =>
      c.effect(() =>
        c.webServer.register({
          kind: 'exact',
          path,
          handler: async (req, res) => {
            try {
              const payload = await handler(req)
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify(payload))
            } catch (error) {
              res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, error: String((error && error.message) || error) }))
            }
          },
        }),
      )
    try {
      if (typeof ctx.inject === 'function') ctx.inject(['webServer'], run)
      else if (ctx.webServer) run(ctx)
    } catch (error) {
      diag('挂设置页路由失败：' + String((error && error.message) || error))
    }
  }

  mount('/dsh-workspace-diff/list', async () => listWorkspaces())

  mount('/dsh-workspace-diff/toggle', async (req) => {
    const body = await readBody(req)
    const root = String(body.path || '')
    const enabled = Boolean(body.enabled)
    if (!root) return { ok: false, error: 'path required' }
    const cfg = loadConfig()
    const set = new Set(cfg.off)
    if (enabled) set.delete(root)
    else set.add(root)
    const next = { off: [...set] }
    if (cfg.maxLines) next.maxLines = cfg.maxLines
    if (!saveConfig(next)) return { ok: false, error: '写不进配置' }
    cache.clear()
    listCache = { at: 0, value: null }
    return listWorkspaces()
  })

  mount('/dsh-workspace-diff/limit', async (req) => {
    const body = await readBody(req)
    const n = Number(body.maxLines)
    if (!Number.isFinite(n) || n < 1 || n > 100) return { ok: false, error: '行数要在 1～100 之间' }
    const cfg = loadConfig()
    if (!saveConfig({ off: cfg.off, maxLines: Math.round(n) })) return { ok: false, error: '写不进配置' }
    cache.clear()
    listCache = { at: 0, value: null }
    return listWorkspaces()
  })

  // ---------- L1/L2：状态可见与手动干预 ----------

  function readLogTail(n) {
    try {
      const buf = readFileSync(join(HOME, 'workspace-diff.log'), 'utf8')
      const lines = buf.split(/\r?\n/).filter(Boolean)
      return lines.slice(-n)
    } catch {
      return []
    }
  }

  function openInExplorer(target) {
    try {
      const p = target === 'log' ? join(HOME, 'workspace-diff.log') : STATE_DIR
      if (target === 'log') execFile('explorer.exe', ['/select,', p])
      else execFile('explorer.exe', [p])
      return true
    } catch (error) {
      diag('打开资源管理器失败：' + String((error && error.message) || error))
      return false
    }
  }

  mount('/dsh-workspace-diff/state', async () => ({ ok: true, dir: STATE_DIR, sessions: store.list() }))

  mount('/dsh-workspace-diff/log', async (req) => {
    const url = new URL(req.url || '', 'http://localhost')
    const n = Number(url.searchParams.get('lines')) || 50
    return { ok: true, lines: readLogTail(Math.max(1, Math.min(500, Math.round(n)))), file: join(HOME, 'workspace-diff.log') }
  })

  mount('/dsh-workspace-diff/state/clear', async (req) => {
    const body = await readBody(req)
    const sid = typeof body.sid === 'string' && body.sid ? body.sid : ''
    if (!store.clear(sid)) return { ok: false, error: '清空失败' }
    cache.clear()
    return { ok: true, dir: STATE_DIR, sessions: store.list() }
  })

  mount('/dsh-workspace-diff/open', async (req) => {
    const body = await readBody(req)
    const target = body.target === 'log' ? 'log' : 'dir'
    return { ok: openInExplorer(target), target }
  })
}
