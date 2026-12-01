window.__ModuleLoader__.load({
  id: '@xiaoyu/dsh-workspace-diff',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const S = {
      h2: { fontSize: 15, fontWeight: 600, margin: '0 0 6px' },
      h3: { fontSize: 13, fontWeight: 600, margin: '16px 0 6px' },
      dim: { fontSize: 12, opacity: 0.6, lineHeight: 1.6 },
      row: {
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 12px',
        borderTop: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.2))',
      },
      name: { fontSize: 13, fontWeight: 600 },
      path: { fontSize: 11, opacity: 0.55, wordBreak: 'break-all', marginTop: 2 },
      mono: { fontSize: 11, opacity: 0.7, fontFamily: 'Consolas, monospace', wordBreak: 'break-all' },
      badge: {
        fontSize: 11,
        padding: '1px 6px',
        borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.35))',
        opacity: 0.8,
        whiteSpace: 'nowrap',
      },
      btn: (on) => ({
        marginLeft: 'auto',
        fontSize: 12,
        padding: '4px 12px',
        borderRadius: 6,
        cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.4))',
        background: on ? 'var(--dsw-alias-bg-success-weak, rgba(64,200,120,.16))' : 'transparent',
        color: 'inherit',
      }),
      dangerBtn: {
        fontSize: 12,
        padding: '4px 12px',
        borderRadius: 6,
        cursor: 'pointer',
        border: '1px solid rgba(217,83,79,.5)',
        background: 'transparent',
        color: '#d9534f',
      },
      bar: {
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        marginTop: 14,
        padding: '10px 12px',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,.06))',
      },
      input: {
        width: 64,
        fontSize: 12,
        padding: '3px 6px',
        borderRadius: 6,
        color: 'inherit',
        background: 'transparent',
        border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.4))',
      },
      pre: {
        marginTop: 6,
        padding: '10px 12px',
        borderRadius: 8,
        maxHeight: 300,
        overflow: 'auto',
        fontSize: 11,
        fontFamily: 'Consolas, monospace',
        lineHeight: 1.5,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-all',
        background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,.06))',
      },
    }

    function Page() {
      const [items, setItems] = React.useState([])
      const [sessions, setSessions] = React.useState([])
      const [stateDir, setStateDir] = React.useState('')
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [limit, setLimit] = React.useState('12')
      const [savingLimit, setSavingLimit] = React.useState(false)
      const [logOpen, setLogOpen] = React.useState(false)
      const [logLines, setLogLines] = React.useState([])

      const load = React.useCallback(() => {
        fetch('/dsh-workspace-diff/list', { cache: 'no-store' })
          .then((r) => r.json())
          .then((d) => {
            setItems(Array.isArray(d.items) ? d.items : [])
            if (d && d.maxLines) setLimit(String(d.maxLines))
            setError(d && d.ok === false ? String(d.error || '') : '')
          })
          .catch((e) => setError(String((e && e.message) || e)))
        fetch('/dsh-workspace-diff/state', { cache: 'no-store' })
          .then((r) => r.json())
          .then((d) => {
            setSessions(Array.isArray(d.sessions) ? d.sessions : [])
            if (d && d.dir) setStateDir(d.dir)
          })
          .catch(() => {})
      }, [])

      const loadLog = React.useCallback(() => {
        fetch('/dsh-workspace-diff/log?lines=50', { cache: 'no-store' })
          .then((r) => r.json())
          .then((d) => setLogLines(Array.isArray(d.lines) ? d.lines : []))
          .catch(() => {})
      }, [])

      React.useEffect(() => {
        load()
        const t = setInterval(load, 10000)
        return () => clearInterval(t)
      }, [load])

      React.useEffect(() => {
        if (!logOpen) return
        loadLog()
        const t = setInterval(loadLog, 10000)
        return () => clearInterval(t)
      }, [logOpen, loadLog])

      const saveLimit = () => {
        const n = Number(limit)
        if (!Number.isFinite(n) || n < 1 || n > 100) {
          setError('行数要在 1～100 之间')
          return
        }
        setSavingLimit(true)
        fetch('/dsh-workspace-diff/limit', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ maxLines: n }),
        })
          .then((r) => r.json())
          .then((d) => {
            if (Array.isArray(d.items)) {
              setItems(d.items)
              setLimit(String(d.maxLines || n))
              setError('')
            } else setError(String((d && d.error) || '保存失败'))
          })
          .catch((e) => setError(String((e && e.message) || e)))
          .finally(() => setSavingLimit(false))
      }

      const toggle = (item) => {
        setBusy(item.path)
        fetch('/dsh-workspace-diff/toggle', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: item.path, enabled: !item.enabled }),
        })
          .then((r) => r.json())
          .then((d) => {
            if (Array.isArray(d.items)) setItems(d.items)
            else load()
          })
          .catch(() => load())
          .finally(() => setBusy(''))
      }

      const clearState = (sid) => {
        setBusy(sid || '__all__')
        fetch('/dsh-workspace-diff/state/clear', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(sid ? { sid } : {}),
        })
          .then((r) => r.json())
          .then((d) => {
            if (d && Array.isArray(d.sessions)) setSessions(d.sessions)
            else load()
          })
          .catch(() => load())
          .finally(() => setBusy(''))
      }

      const openTarget = (target) => {
        fetch('/dsh-workspace-diff/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ target }),
        }).catch(() => {})
      }

      const rows = items.map((it) =>
        h(
          'div',
          { key: it.path, style: S.row },
          h(
            'div',
            { style: { minWidth: 0 } },
            h('div', { style: S.name }, it.name),
            h('div', { style: S.path }, it.path),
          ),
          h('span', { style: S.badge }, it.repo === false ? '非 git 仓库' : it.pending > 0 ? `未提交 ${it.pending}` : '干净'),
          it.repo === false
            ? h('span', { style: Object.assign({}, S.badge, { marginLeft: 'auto', opacity: 0.4 }) }, '不可注入')
            : h(
                'button',
                {
                  style: S.btn(it.enabled),
                  disabled: busy === it.path,
                  onClick: () => toggle(it),
                },
                it.enabled ? '注入：开' : '注入：关',
              ),
        ),
      )

      const sessionRows = sessions.map((s) =>
        h(
          'div',
          { key: s.sid, style: S.row },
          h(
            'div',
            { style: { minWidth: 0 } },
            h('div', { style: S.mono }, s.sid),
            h('div', { style: S.path }, s.root),
          ),
          h('span', { style: S.badge }, `ack ${s.ack} · writes ${s.writes}`),
          h(
            'button',
            { style: S.dangerBtn, disabled: busy === s.sid, onClick: () => clearState(s.sid) },
            busy === s.sid ? '清空中…' : '清空',
          ),
        ),
      )

      return h(
        'div',
        null,
        h('h2', { style: S.h2 }, '工作区变动'),
        h(
          'div',
          { style: S.dim },
          '每轮只注入本会话还没见过的外部改动：自己写的不报，报过一次的也不重复；右边那个「未提交」是这个工作区当前全部未提交数。',
        ),
        error ? h('div', { style: Object.assign({}, S.dim, { color: '#d9534f' }) }, error) : null,
        h(
          'div',
          { style: S.bar },
          h('span', { style: S.dim }, '清单最多列几行'),
          h('input', {
            type: 'number',
            min: 1,
            max: 100,
            value: limit,
            style: S.input,
            onChange: (e) => setLimit(e.target.value),
          }),
          h(
            'button',
            { style: Object.assign({}, S.btn(false), { marginLeft: 0 }), disabled: savingLimit, onClick: saveLimit },
            savingLimit ? '保存中…' : '保存',
          ),
          h('span', { style: S.dim }, '多出来的写「还有 N 处」'),
        ),
        items.length
          ? h('div', { style: { marginTop: 12 } }, rows)
          : h('div', { style: Object.assign({}, S.dim, { marginTop: 12 }) }, '还没有发现任何 git 工作区。'),

        // ---------- 会话状态 ----------
        h('h3', { style: S.h3 }, '会话状态'),
        h(
          'div',
          { style: S.dim },
          '每个会话各自记录「已显示的改动（ack）」和「本会话写入（writes）」。清空后该会话下次装配会把未提交改动全量重报一次（相当于重新补课）。',
        ),
        h(
          'div',
          { style: S.bar },
          h('span', { style: S.dim }, sessions.length ? `共 ${sessions.length} 个会话有记录` : '还没有会话状态记录'),
          h('button', { style: Object.assign({}, S.btn(false), { marginLeft: 'auto' }), onClick: () => openTarget('dir') }, '打开状态目录'),
          h(
            'button',
            { style: Object.assign({}, S.dangerBtn, { marginLeft: 0 }), disabled: busy === '__all__', onClick: () => clearState('') },
            busy === '__all__' ? '清空中…' : '全部清空',
          ),
        ),
        sessions.length ? h('div', { style: { marginTop: 6 } }, sessionRows) : null,
        stateDir ? h('div', { style: Object.assign({}, S.dim, { marginTop: 6 }) }, stateDir) : null,

        // ---------- 诊断日志 ----------
        h('h3', { style: S.h3 }, '诊断日志'),
        h(
          'div',
          { style: S.bar },
          h('span', { style: S.dim }, '挂载、注入、写入追踪与 ack 落盘的事件记录（最近 50 行，展开时每 10 秒刷新）'),
          h('button', { style: Object.assign({}, S.btn(false), { marginLeft: 'auto' }), onClick: () => openTarget('log') }, '打开日志文件'),
          h(
            'button',
            { style: Object.assign({}, S.btn(logOpen), { marginLeft: 0 }), onClick: () => setLogOpen(!logOpen) },
            logOpen ? '收起' : '展开',
          ),
        ),
        logOpen
          ? h('pre', { style: S.pre }, logLines.length ? logLines.join('\n') : '（日志为空）')
          : null,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'workspace-diff',
              order: 52,
              label: () => '工作区变动',
            },
            Page,
          ),
        )
      },
    }
  },
})
