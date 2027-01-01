/** YukiBot YounCloud 扩展：登录 / 账户信息 / 签到 / 兑换（Markdown 卡片） */

const MENTION = (ctx) => `<qqbot-at-user id="${ctx.userId}" />`

function origin(ctx) {
  return String(ctx.env?.YOUNCLOUD_ORIGIN || 'https://im-a.gay').replace(/\/+$/, '')
}

function serviceHeaders(ctx) {
  const cert = String(ctx.env?.YOUNCLOUD_SERVICE_CERT || '').trim()
  if (!cert) return {}
  return {
    'x-youncloud-service-certificate': cert,
    'x-youncloud-client-name': encodeURIComponent('YukiBot控制台'),
  }
}

async function ycFetch(ctx, path, init) {
  const response = await fetch(`${origin(ctx)}${path}`, {
    ...init,
    headers: { accept: 'application/json', ...(init?.headers || {}) },
    signal: AbortSignal.timeout(12000),
  })
  const data = await response.json().catch(() => ({}))
  return { status: response.status, data }
}

function messageOf(data, fallback) {
  const message = data && typeof data.message === 'string' ? data.message.trim() : ''
  return message || fallback
}

function stateOf(ctx) {
  return ctx.state && typeof ctx.state === 'object' ? ctx.state : {}
}

function fmt(value) {
  return Number(value || 0).toLocaleString('en-US')
}

function bonusOf(streak) {
  if (streak >= 30) return '100% 加成'
  if (streak >= 14) return '70% 加成'
  if (streak >= 7) return '50% 加成'
  if (streak >= 3) return '20% 加成'
  return '0% 加成'
}

function headerLine(user) {
  const nickname = typeof user.nickname === 'string' && user.nickname.trim() ? user.nickname.trim() : '未设置昵称'
  const role = user.role === 'admin' ? 'ADMIN' : 'USER'
  return `∣ **${nickname}** ${role}\nUID : ${user.uid ?? '未知'}`
}

function block(title, lines) {
  return `∣ **${title}**\n${lines.join('\n')}`
}

function card(ctx, sections) {
  return [MENTION(ctx), ...sections].join('\n\n***\n\n')
}

const NOT_LOGGED_IN = (ctx) =>
  card(ctx, [block('未登录', ['请先在官网账户安全页获取一次性令牌', '然后发送 /login <令牌>'])])

function walletBlocks(summary) {
  const user = summary.user || {}
  const wallet = summary.wallet || {}
  return [
    headerLine(user),
    block('资产信息', [
      `已有柚璃 : ${fmt(wallet.yuli)}`,
      `累计获得 : ${fmt(wallet.totalYuliEarned)}`,
    ]),
    block('等级信息', [`Lv.${wallet.level ?? 0} · ${wallet.xp ?? 0} EXP`]),
    block('签到记录', [
      `连续签到 : ${wallet.streak ?? 0} 天 · ${bonusOf(wallet.streak ?? 0)}`,
      `累积签到 : ${wallet.totalCheckins ?? 0} 天`,
      `今日签到 : ${wallet.checkedInToday ? '✔ 已完成' : '✘ 未完成'}`,
    ]),
  ]
}

async function handleLogin(ctx) {
  const argText = String(ctx.argText || '').trim()
  if (!argText) {
    return card(ctx, [
      block('错误参数', ['期望 : /login <参数>', '可用参数:', 'exit - 退出登录', '<一次性令牌> - 登录']),
    ])
  }
  const current = stateOf(ctx).sessionToken

  if (argText.toLowerCase() === 'exit') {
    if (!current) return card(ctx, [block('未登录', ['当前没有已登录的账户'])])
    await ycFetch(ctx, '/api/session/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${current}`, ...serviceHeaders(ctx) },
      body: '{}',
    }).catch(() => undefined)
    return card(ctx, [block('退出成功', ['已退出 YounCloud 登录'])])
  }
  if (/\s/.test(argText)) {
    return card(ctx, [block('错误参数', ['期望 : /login <一次性令牌>', '令牌不能包含空格'])])
  }

  let nextToken
  let nickname = ''
  if (/^yy-(yc|at)-/i.test(argText)) {
    const result = await ycFetch(ctx, '/api/session/login-token', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...serviceHeaders(ctx) },
      body: JSON.stringify({ token: argText }),
    })
    if (result.status !== 200 || result.data?.ok !== true || typeof result.data.sessionToken !== 'string') {
      return card(ctx, [
        block('登录失败', ['令牌验证失败 :', '账户令牌无效或已撤销']),
      ])
    }
    nextToken = result.data.sessionToken
    nickname = typeof result.data.user?.nickname === 'string' ? result.data.user.nickname : ''
  } else {
    const result = await ycFetch(ctx, '/api/session/summary', { headers: { authorization: `Bearer ${argText}` } })
    if (result.status === 401) {
      return card(ctx, [block('登录失败', ['令牌验证失败 :', '一次性令牌不存在'])])
    }
    const denied = result.status === 403 && result.data?.error === 'permission_denied'
    if (result.status !== 200 || result.data?.ok !== true) {
      if (!denied) {
        return card(ctx, [block('登录失败', ['令牌验证失败 :', messageOf(result.data, '一次性令牌不可用')])])
      }
    }
    nextToken = argText
    nickname = typeof result.data?.user?.nickname === 'string' ? result.data.user.nickname : ''
    if (denied) {
      return {
        text: card(ctx, [
          block('登录成功', [`${nickname ? `${nickname} ` : ''}令牌已保存`]),
          block('权限提示', ['该令牌没有「查看账户信息」权限', '/yc 不可用，其他已授权指令仍可使用']),
        ]),
        state: { sessionToken: nextToken },
      }
    }
  }

  if (current && current !== nextToken) {
    await ycFetch(ctx, '/api/session/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${current}`, ...serviceHeaders(ctx) },
      body: '{}',
    }).catch(() => undefined)
  }
  const display = nickname ? `${nickname} ` : ''
  return { text: card(ctx, [block('登录成功', [`${display}令牌已保存`])]), state: { sessionToken: nextToken } }
}

async function fetchSummary(ctx, token) {
  return ycFetch(ctx, '/api/session/summary', { headers: { authorization: `Bearer ${token}` } })
}

async function handleYc(ctx) {
  const token = stateOf(ctx).sessionToken
  if (!token) return NOT_LOGGED_IN(ctx)
  const result = await fetchSummary(ctx, token)
  if (result.status === 401) {
    return { text: card(ctx, [block('登录已失效', ['请重新获取令牌并使用 /login <令牌>'])]), stateDelete: true }
  }
  if (result.status === 403 && result.data?.error === 'permission_denied') {
    return card(ctx, [block('权限不足', ['该令牌没有「查看账户信息」权限', '请到官网令牌设置中勾选对应权限'])])
  }
  if (result.status !== 200 || result.data?.ok !== true) {
    return card(ctx, [block('获取失败', [messageOf(result.data, '请求失败')])])
  }
  return card(ctx, walletBlocks(result.data))
}

async function handleCheckin(ctx) {
  const token = stateOf(ctx).sessionToken
  if (!token) return NOT_LOGGED_IN(ctx)
  const result = await ycFetch(ctx, '/api/session/checkin', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: '{}',
  })
  if (result.status === 401) {
    return { text: card(ctx, [block('登录已失效', ['请重新获取令牌并使用 /login <令牌>'])]), stateDelete: true }
  }
  if (result.status === 403 && result.data?.error === 'permission_denied') {
    return card(ctx, [block('权限不足', ['该令牌没有「每日签到」权限', '请到官网令牌设置中勾选对应权限'])])
  }
  if (result.status !== 200 || result.data?.ok !== true) {
    return card(ctx, [block('签到失败', [messageOf(result.data, '请求失败')])])
  }

  const summary = await fetchSummary(ctx, token)
  const wallet = summary.status === 200 && summary.data?.ok ? summary.data.wallet || {} : {}
  const user = summary.status === 200 && summary.data?.ok ? summary.data.user || {} : {}
  const streak = Number(result.data.streak || 0)
  const prevStreak = Math.max(streak - 1, 0)
  const sections = []

  if (result.data.already) {
    sections.push(block('签到失败', ['今日已进行签到']))
  } else {
    sections.push(block('签到成功', [`获得 ${fmt(result.data.reward)} 柚璃`, `获得 ${fmt(result.data.xpGain)} 经验`]))
  }
  sections.push(
    block('资产信息', [
      `已有柚璃 : ${fmt(result.data.yuli)}`,
      `累计获得 : ${fmt(wallet.totalYuliEarned ?? 0)}`,
    ]),
    block('等级信息', [`Lv.${result.data.level ?? 0} · ${result.data.xp ?? 0} EXP`]),
    block('签到记录', [
      result.data.already
        ? `连续签到 : ${streak} 天 · ${bonusOf(streak)}`
        : `连续签到 : ${prevStreak} 天 → ${streak} 天 · ${bonusOf(prevStreak)} → ${bonusOf(streak)}`,
      `累积签到 : ${fmt(wallet.totalCheckins ?? 0)} 天`,
      '今日签到 : ✔ 已完成',
    ]),
  )
  return card(ctx, sections)
}

async function handleCode(ctx) {
  const code = String(ctx.argText || '').trim()
  if (!code) {
    return card(ctx, [block('错误参数', ['期望 : /code <兑换码>'])])
  }
  const token = stateOf(ctx).sessionToken
  if (!token) return NOT_LOGGED_IN(ctx)
  const result = await ycFetch(ctx, '/api/session/redeem', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ code }),
  })
  if (result.status === 401) {
    return { text: card(ctx, [block('登录已失效', ['请重新获取令牌并使用 /login <令牌>'])]), stateDelete: true }
  }
  if (result.status === 403 && result.data?.error === 'permission_denied') {
    return card(ctx, [block('权限不足', ['该令牌没有「兑换码兑换」权限', '请到官网令牌设置中勾选对应权限'])])
  }
  if (result.status !== 200 || result.data?.ok !== true) {
    return card(ctx, [
      block('兑换失败', ['可能是以下原因:', '兑换码不存在', '兑换码已失效', '兑换码次数用尽']),
    ])
  }
  const lines = [`获得柚璃 : ${fmt(result.data.reward)}`]
  if (result.data.productName) {
    const quantity = Number(result.data.productQuantity || 0)
    lines.push(`获得商品 : ${result.data.productName}${quantity > 0 ? ` × ${quantity}` : ''}`)
  }
  return card(ctx, [block('兑换成功', lines)])
}

export default {
  commands: {
    login: handleLogin,
    yc: handleYc,
    checkin: handleCheckin,
    code: handleCode,
  },
}
