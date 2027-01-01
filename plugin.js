const SERVICE_CLIENT_NAME = encodeURIComponent('YukiBot控制台')

function origin(ctx) {
  return String(ctx.env?.YOUNCLOUD_ORIGIN || 'https://im-a.gay').replace(/\/+$/, '')
}

function serviceHeaders(ctx) {
  const cert = String(ctx.env?.YOUNCLOUD_SERVICE_CERT || '').trim()
  if (!cert) return {}
  return {
    'x-youncloud-service-certificate': cert,
    'x-youncloud-client-name': SERVICE_CLIENT_NAME,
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

async function handleLogin(ctx) {
  const argText = String(ctx.argText || '').trim()
  if (!argText) return '用法：`/login <一次性令牌或账户令牌>`；退出登录：`/login exit`。'
  const current = stateOf(ctx).sessionToken

  if (argText.toLowerCase() === 'exit') {
    if (!current) return '尚未登录。'
    await ycFetch(ctx, '/api/session/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${current}`, ...serviceHeaders(ctx) },
      body: '{}',
    }).catch(() => undefined)
    return { text: '已退出 YounCloud 登录。', stateDelete: true }
  }
  if (/\s/.test(argText)) return '令牌不能包含空格。用法：`/login <令牌>`。'

  let nextToken
  let nickname = ''
  if (/^yy-(yc|at)-/i.test(argText)) {
    const result = await ycFetch(ctx, '/api/session/login-token', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...serviceHeaders(ctx) },
      body: JSON.stringify({ token: argText }),
    })
    if (result.status !== 200 || result.data?.ok !== true || typeof result.data.sessionToken !== 'string') {
      return `❌ 登录失败：${messageOf(result.data, '账户令牌无效或已撤销。')}`
    }
    nextToken = result.data.sessionToken
    nickname = typeof result.data.user?.nickname === 'string' ? result.data.user.nickname : ''
  } else {
    const result = await ycFetch(ctx, '/api/session/summary', { headers: { authorization: `Bearer ${argText}` } })
    if (result.status === 401) return '一次性令牌无效、已过期或已被撤销。请从官网重新获取。'
    const denied = result.status === 403 && result.data?.error === 'permission_denied'
    if (result.status !== 200 || result.data?.ok !== true) {
      if (!denied) return `❌ 登录失败：${messageOf(result.data, '一次性令牌不可用。')}`
    }
    nextToken = argText
    nickname = typeof result.data?.user?.nickname === 'string' ? result.data.user.nickname : ''
    if (denied) {
      return {
        text: `已登录${nickname ? `：${nickname}` : ''}。注意：该令牌没有「查看账户信息」权限，/yc 不可用，其他已授权指令仍可使用。`,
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
  return { text: `✅ 登录成功${nickname ? `：${nickname}` : ''}。可以使用 /yc、/checkin、/code。`, state: { sessionToken: nextToken } }
}

async function handleYc(ctx) {
  const token = stateOf(ctx).sessionToken
  if (!token) return '尚未登录。请先在 YounCloud 官网获取一次性令牌（或使用账户令牌），然后发送 `/login <令牌>`。'
  const result = await ycFetch(ctx, '/api/session/summary', { headers: { authorization: `Bearer ${token}` } })
  if (result.status === 401) return { text: '登录已失效，请重新获取令牌并使用 `/login <令牌>`。', stateDelete: true }
  if (result.status === 403 && result.data?.error === 'permission_denied') {
    return '该令牌没有「查看账户信息」权限。请到官网令牌设置中勾选对应权限，或重新登录。'
  }
  if (result.status !== 200 || result.data?.ok !== true) {
    return `❌ 获取用户信息失败：${messageOf(result.data, '请求失败。')}`
  }
  const user = result.data.user || {}
  const wallet = result.data.wallet || {}
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
  const nickname = typeof user.nickname === 'string' && user.nickname.trim() ? user.nickname : '未设置昵称'
  return [
    `👤 ${nickname}（UID ${user.uid ?? '未知'}）`,
    `🪙 柚璃：${num(wallet.yuli)}`,
    `🏅 等级：Lv.${num(wallet.level)}（${num(wallet.xp)} XP）`,
    `🔥 连续签到：${num(wallet.streak)} 天`,
    `📅 今日签到：${wallet.checkedInToday ? '已完成' : '未完成'}`,
  ].join('\n')
}

async function handleCheckin(ctx) {
  const token = stateOf(ctx).sessionToken
  if (!token) return '尚未登录。请先在 YounCloud 官网获取一次性令牌（或使用账户令牌），然后发送 `/login <令牌>`。'
  const result = await ycFetch(ctx, '/api/session/checkin', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: '{}',
  })
  if (result.status === 401) return { text: '登录已失效，请重新获取令牌并使用 `/login <令牌>`。', stateDelete: true }
  if (result.status === 403 && result.data?.error === 'permission_denied') {
    return '该令牌没有「每日签到」权限。请到官网令牌设置中勾选对应权限。'
  }
  if (result.status !== 200 || result.data?.ok !== true) {
    return `❌ 签到失败：${messageOf(result.data, '请求失败。')}`
  }
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
  if (result.data.already) {
    return `今天已经签到过了。当前连续签到 ${num(result.data.streak)} 天，柚璃 ${num(result.data.yuli)}。`
  }
  return `✅ 签到成功：获得 ${num(result.data.reward)} 柚璃、${num(result.data.xpGain)} 经验；连续签到 ${num(result.data.streak)} 天，柚璃 ${num(result.data.yuli)}。`
}

async function handleCode(ctx) {
  const code = String(ctx.argText || '').trim()
  if (!code) return '用法：`/code <兑换码>`。'
  const token = stateOf(ctx).sessionToken
  if (!token) return '尚未登录。请先在 YounCloud 官网获取一次性令牌（或使用账户令牌），然后发送 `/login <令牌>`。'
  const result = await ycFetch(ctx, '/api/session/redeem', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ code }),
  })
  if (result.status === 401) return { text: '登录已失效，请重新获取令牌并使用 `/login <令牌>`。', stateDelete: true }
  if (result.status === 403 && result.data?.error === 'permission_denied') {
    return '该令牌没有「兑换码兑换」权限。请到官网令牌设置中勾选对应权限。'
  }
  if (result.status !== 200 || result.data?.ok !== true) {
    return `❌ 兑换失败：${messageOf(result.data, '兑换码无效或不可用。')}`
  }
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
  const product = result.data.productName || result.data.productId
  const productText = product
    ? `，并获得商品 ${product}${num(result.data.productQuantity) > 0 ? ` × ${num(result.data.productQuantity)}` : ''}`
    : ''
  return `✅ 兑换成功：获得 ${num(result.data.reward)} 柚璃${productText}。当前柚璃 ${num(result.data.yuli)}。`
}

export default {
  commands: {
    login: handleLogin,
    yc: handleYc,
    checkin: handleCheckin,
    code: handleCode,
  },
}
