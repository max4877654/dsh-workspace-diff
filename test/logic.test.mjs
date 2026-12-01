// workspace-diff 纯逻辑单元测试（正例 + 反例 + 边界 + 压力）
// 运行：ELECTRON_RUN_AS_NODE=1 <DSH_NODE_EXECUTABLE> test/logic.test.mjs
// 不依赖 DSH 运行时与 git（status 文本直接构造；fingerprint 用真实文件系统）。
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRows, fingerprint, normalizeRel, prune, KEEP_PER_SESSION, createStateStore, MAX_SESSIONS } from '../index.js'

let pass = 0
let fail = 0
function ok(name, cond) {
  if (cond) {
    pass++
    console.log('PASS  ' + name)
  } else {
    fail++
    console.log('FAIL  ' + name)
  }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  ok(name + ` (${a} === ${b})`, a === b)
}

const tmp = mkdtempSync(join(tmpdir(), 'wsdiff-test-'))
writeFileSync(join(tmp, '存在.md'), '内容一')
writeFileSync(join(tmp, 'sp ace.md'), 'x')

// ---------- parseRows ----------
eq('parseRows 修改行', parseRows(' M a.md\n'), [{ code: ' M', path: 'a.md' }])
eq('parseRows 新文件行', parseRows('?? b.md\n'), [{ code: '??', path: 'b.md' }])
eq('parseRows 删除行', parseRows(' D c.md\n'), [{ code: ' D', path: 'c.md' }])
eq('parseRows rename 取新路径', parseRows(' R old.md -> new.md\n'), [{ code: ' R', path: 'new.md' }])
eq('parseRows 带引号路径', parseRows('?? "sp ace.md"\n'), [{ code: '??', path: 'sp ace.md' }])
eq('parseRows 中文路径（quotepath=false 输出）', parseRows(' M 临时日志.md\n'), [{ code: ' M', path: '临时日志.md' }])
eq('parseRows 大小写统一', parseRows(' M Dir/File.md\n'), [{ code: ' M', path: 'dir/file.md' }])
eq('parseRows 忽略空行', parseRows(' M a.md\n\n D b.md\n'), [
  { code: ' M', path: 'a.md' },
  { code: ' D', path: 'b.md' },
])
// 反例：八进制转义路径（quotepath 未关的历史格式）——v0.3.1 已用 -c 关掉，此格式不该再出现，
// 但若出现，解析不该崩；指纹会按原始字符串算，行为是"该文件每轮重报"，属于可接受的降级而非崩溃。
{
  let crashed = false
  try {
    parseRows('?? "\\350\\277\\233...md"\n')
  } catch {
    crashed = true
  }
  ok('parseRows 八进制转义不崩溃', !crashed)
}

// ---------- fingerprint ----------
{
  const fp1 = fingerprint(tmp, '存在.md')
  ok('fingerprint 存在文件（内容哈希前缀）', typeof fp1 === 'string' && fp1.startsWith('h:'))
  eq('fingerprint 不存在文件 = DEL', fingerprint(tmp, '没有.md'), 'DEL')
  writeFileSync(join(tmp, '存在.md'), '内容二更长一些')
  const fp2 = fingerprint(tmp, '存在.md')
  ok('fingerprint 内容变化后不同', fp1 !== fp2)
  // 内容改回最初 → 指纹与最初相同（内容哈希语义核心）
  writeFileSync(join(tmp, '存在.md'), '内容一')
  const fp3 = fingerprint(tmp, '存在.md')
  ok('fingerprint 内容改回最初指纹相同', fp1 === fp3)
  eq('fingerprint 路径含空格', typeof fingerprint(tmp, 'sp ace.md'), 'string')
}

// ---------- 过滤决策（与 index.js textFor 等价的会话逻辑） ----------
function makeScan(sess) {
  return (raw) => {
    const shown = []
    for (const r of parseRows(raw)) {
      const fp = fingerprint(tmp, r.path)
      if (sess.ack[r.path] === fp) continue
      const wfp = sess.writes[r.path]
      if (wfp !== undefined && wfp === fp) continue
      shown.push(r)
      sess.ack[r.path] = fp
    }
    return shown
  }
}

{
  const sess = { ack: {}, writes: {} }
  const scan = makeScan(sess)
  writeFileSync(join(tmp, '外部改.md'), 'v2')
  writeFileSync(join(tmp, '外部新.md'), 'new')
  const raw = ' M 外部改.md\n?? 外部新.md\n D 不存在文件.md\n'
  const r1 = scan(raw)
  ok('正例：外部改/新/删首轮全显示', r1.length === 3)
  const r2 = scan(raw)
  ok('正例：相同改动第二轮不显示', r2.length === 0)
  sess.writes['外部新.md'] = fingerprint(tmp, '外部新.md')
  const r3 = scan(raw)
  ok('正例：本会话写入被过滤', r3.length === 0)
  writeFileSync(join(tmp, '外部新.md'), '被别人再改过')
  const r4 = scan(raw)
  ok('正例：他人再改我写过的文件重新显示', r4.length === 1 && r4[0].path === '外部新.md')
  const r5 = scan(raw)
  ok('正例：重显后再次稳定', r5.length === 0)
}

// ---------- normalizeRel ----------
{
  const dir = 'C:\\Users\\x\\Repo'
  eq('normalizeRel 子路径', normalizeRel(dir, 'C:\\Users\\x\\Repo\\docs\\a.md'), 'docs/a.md')
  eq('normalizeRel 反斜杠转正斜杠', normalizeRel(dir, 'C:\\Users\\x\\Repo\\a\\b.md'), 'a/b.md')
  ok('normalizeRel 父目录拒绝', normalizeRel(dir, 'C:\\Users\\x\\a.md') === '')
  ok('normalizeRel 跨盘拒绝', normalizeRel(dir, 'D:\\Other\\a.md') === '')
  ok('normalizeRel 非法输入不崩', normalizeRel(dir, 123) === '')
  // v0.3.2 新增：工具参数是相对路径（相对会话工作目录 = 仓库根）
  eq('normalizeRel 相对路径按仓库根解析', normalizeRel(dir, 't3-write-test.md'), 't3-write-test.md')
  eq('normalizeRel 相对子路径', normalizeRel(dir, 'docs\\31-checkpoint-format-selection.md'), 'docs/31-checkpoint-format-selection.md')
  ok('normalizeRel 相对路径带 .. 拒绝', normalizeRel(dir, '../a.md') === '')
}

// ---------- prune ----------
{
  const sess = { ack: {}, writes: {} }
  for (let i = 0; i < KEEP_PER_SESSION + 30; i++) sess.ack['f' + i] = 'fp' + i
  for (let i = 0; i < KEEP_PER_SESSION + 5; i++) sess.writes['w' + i] = 'fp' + i
  prune(sess)
  eq('prune ack 上限', Object.keys(sess.ack).length, KEEP_PER_SESSION)
  eq('prune writes 上限', Object.keys(sess.writes).length, KEEP_PER_SESSION)
  ok('prune 丢最旧留最新', 'f0' in sess.ack === false && ('f' + (KEEP_PER_SESSION + 29)) in sess.ack)
}

// ---------- 压力 ----------
{
  const lines = []
  for (let i = 0; i < 5000; i++) lines.push(i % 3 === 0 ? `?? 新文件${i}.md` : ` M 改动${i}.md`)
  const t0 = Date.now()
  const rows = parseRows(lines.join('\n'))
  ok('压力：5000 行 status 解析', rows.length === 5000 && Date.now() - t0 < 500)
  const sess = { ack: {}, writes: {} }
  for (let i = 0; i < 2000; i++) sess.ack['f' + i] = 'fp' + i
  const t1 = Date.now()
  let shownCount = 0
  for (const r of rows) {
    const fp = fingerprint(tmp, r.path)
    if (sess.ack[r.path] === fp) continue
    const wfp = sess.writes[r.path]
    if (wfp !== undefined && wfp === fp) continue
    shownCount++
    sess.ack[r.path] = fp
  }
  ok('压力：5000 行过滤 + 2000 条 ack', Date.now() - t1 < 1000 && shownCount === 5000)
}

// ---------- 分片状态存储 ----------
{
  const dir = mkdtempSync(join(tmpdir(), 'wsdiff-state-'))
  const store = createStateStore(dir, 5, 0) // tidyInterval 0 = 每次 save 都检查上限

  // 会话隔离：两个会话各自独立文件，互不覆盖
  const sA = store.get('aaa', '/repo/a')
  sA.ack['x'] = 'fp-x'
  store.save('aaa')
  const sB = store.get('bbb', '/repo/b')
  sB.ack['y'] = 'fp-y'
  store.save('bbb')
  ok('分片：会话 A 落盘后 B 写不覆盖 A', JSON.parse(readFileSync(join(dir, 'aaa.json'), 'utf8')).ack['x'] === 'fp-x')
  ok('分片：会话 B 独立文件', JSON.parse(readFileSync(join(dir, 'bbb.json'), 'utf8')).ack['y'] === 'fp-y')

  // 同 sid 重开 store 能读回
  const store2 = createStateStore(dir, 5, 0)
  const sA2 = store2.get('aaa', '/repo/a')
  ok('分片：重开 store 读回会话状态', sA2.ack['x'] === 'fp-x')

  // root 变化重建
  const sA3 = store2.get('aaa', '/repo/changed')
  ok('分片：root 变化清空重建', Object.keys(sA3.ack).length === 0 && Object.keys(sA3.writes).length === 0)

  // 会话数上限：tidyInterval=0，超限淘汰最旧文件
  for (let i = 0; i < 8; i++) {
    const s = store.get('sid' + i, '/repo')
    s.ack['z'] = 'fp'
    store.save('sid' + i)
  }
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'))
  ok('分片：会话数上限淘汰（<=5）', files.length <= 5)

  // 迁移旧单文件格式
  const legacy = join(dir, 'legacy.json')
  writeFileSync(legacy, JSON.stringify({ sessions: { 'old-sid': { root: '/repo', ack: { m: 'fp-m' }, writes: {} } } }))
  const store3 = createStateStore(dir, 5, 0)
  const n = store3.migrateLegacy(legacy)
  ok('迁移：旧单文件导入', n === 1 && store3.get('old-sid', '/repo').ack['m'] === 'fp-m')
  ok('迁移：旧文件改名备份', existsSync(legacy + '.migrated'))

  // list 汇总与 clear
  const lst = store3.list()
  ok('list：汇总全部会话', lst.length >= 1 && lst.some((s) => s.sid === 'old-sid' && s.ack === 1))
  ok('clear：清空单会话', store3.clear('old-sid') === true && !store3.list().some((s) => s.sid === 'old-sid'))
  store3.get('sid-x', '/repo').ack['z'] = 'fp'
  store3.save('sid-x')
  ok('clear：清空全部', store3.clear('') === true && store3.list().length === 0)

  rmSync(dir, { recursive: true, force: true })
}

rmSync(tmp, { recursive: true, force: true })
console.log(`\n===== ${pass} passed, ${fail} failed =====`)
if (fail > 0) process.exit(1)
