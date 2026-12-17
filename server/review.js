/**
 * 错题本 · 艾宾浩斯遗忘曲线复习调度（纯确定性计算，不调用任何模型）。
 *
 * 为什么不用 AI 来决定"先练哪道题"？
 *  - 调度规则是纯算术，用代码算得出、可解释、可复现、零成本 —— 符合项目一贯的
 *    「能算的绝不让模型猜」原则；
 *  - 用户需要知道"为什么推荐这道题"（如：距上次 2 天 · 保持率 37% · 已错 3 次），
 *    这比一个黑盒排序更有说服力，也更容易验证。
 *
 * 规则（对应艾宾浩斯间隔复习的简化版）：
 *  - 错题入库后（未答对过原题）：20 分钟后建议首次复习 —— 刚做错的题立刻重做没有意义；
 *  - 答对原题 1 次：复习间隔拉长到 1 天；
 *  - 判定「已掌握」：需通过同类题（知识点验证）——由 mistakes.js 的 applyVariantResult 完成。
 *
 * 记忆保持率：R(t) = e^(-t / S)，S 为当前复习间隔；
 * 遗忘风险 = 1 - R；优先级 = 遗忘风险 × (1 + 0.25 × 错误次数)。错误越多越优先。
 */

export const FIRST_REVIEW_MINUTES = 20
export const SECOND_REVIEW_HOURS = 24
export const MASTER_STREAK = 2

const HOUR_MS = 3600 * 1000
const WRONG_BONUS_CAP = 4

function parseTime(value) {
  if (!value) return null
  const stamp = Date.parse(value)
  return Number.isFinite(stamp) ? stamp : null
}

/** 最近一次"触碰"该错题的时间：练习过看练习时间，否则看出错时间。 */
export function lastTouchAt(item, fallback = Date.now()) {
  const stamps = [item?.lastPracticedAt, item?.lastWrongAt, item?.firstWrongAt]
    .map(parseTime)
    .filter((value) => value !== null)
  return stamps.length ? Math.max(...stamps) : fallback
}

/** 当前连续答对次数对应的复习间隔（小时）。 */
export function intervalHoursFor(streak) {
  return Number(streak) >= 1 ? SECOND_REVIEW_HOURS : FIRST_REVIEW_MINUTES / 60
}

function formatSpan(hours) {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} 分钟`
  if (hours < 24) return `${Math.floor(hours)} 小时`
  return `${Math.floor(hours / 24)} 天`
}

/**
 * 计算单道错题的复习状态。
 * @param {object} item 错题记录
 * @param {number} now 当前时间戳（毫秒）
 */
export function reviewState(item, now = Date.now()) {
  const streak = Math.min(MASTER_STREAK, Math.max(0, Number(item?.correctStreak) || 0))

  if (item?.mastered) {
    return {
      state: 'mastered',
      mastered: true,
      streak: MASTER_STREAK,
      retention: 100,
      priority: 0,
      intervalHours: 0,
      elapsedHours: 0,
      overdueHours: 0,
      dueAt: item?.masteredAt ?? null,
      reason: '已通过知识点验证，移出错题本',
    }
  }

  const touch = lastTouchAt(item, now)
  const intervalHours = intervalHoursFor(streak)
  const elapsedHours = Math.max(0, (now - touch) / HOUR_MS)
  const retention = Math.exp(-elapsedHours / intervalHours)
  const dueAtMs = touch + intervalHours * HOUR_MS
  const cooling = now < dueAtMs
  const overdueHours = Math.max(0, (now - dueAtMs) / HOUR_MS)
  const wrongCount = Math.max(1, Number(item?.wrongCount) || 1)
  // 遗忘风险 × 错误权重：越久没碰、错得越多，越该优先复习
  const priority = Number(
    ((1 - retention) * (1 + 0.25 * Math.min(WRONG_BONUS_CAP, wrongCount))).toFixed(4),
  )

  let reason
  if (cooling) {
    const remainMs = dueAtMs - now
    const remainMin = Math.max(1, Math.ceil(remainMs / 60000))
    reason =
      remainMin >= 60
        ? `刚练过，约 ${Math.ceil(remainMin / 60)} 小时后复习更有效`
        : `刚做错/刚练过，约 ${remainMin} 分钟后复习更有效`
  } else {
    reason = `距上次 ${formatSpan(elapsedHours)} · 记忆保持率约 ${Math.round(retention * 100)}%${
      wrongCount > 1 ? ` · 已错 ${wrongCount} 次` : ''
    }`
  }

  return {
    state: cooling ? 'cooling' : 'due',
    mastered: false,
    streak,
    retention: Math.round(retention * 100),
    priority,
    intervalHours,
    elapsedHours: Number(elapsedHours.toFixed(2)),
    overdueHours: Number(overdueHours.toFixed(2)),
    dueAt: new Date(dueAtMs).toISOString(),
    reason,
  }
}

const STATE_ORDER = { due: 0, cooling: 1, mastered: 2 }

/**
 * 给一组错题计算复习状态并排序：
 * 到期优先（按优先级从高到低）→ 冷却中（按到期时间从近到远）→ 已掌握。
 */
export function rankMistakes(items, now = Date.now()) {
  const decorated = (items ?? []).map((item) => ({ ...item, review: reviewState(item, now) }))
  decorated.sort((a, b) => {
    const diff = STATE_ORDER[a.review.state] - STATE_ORDER[b.review.state]
    if (diff !== 0) return diff
    if (a.review.state === 'due') {
      return b.review.priority - a.review.priority || b.review.overdueHours - a.review.overdueHours
    }
    if (a.review.state === 'cooling') {
      return String(a.review.dueAt).localeCompare(String(b.review.dueAt))
    }
    return String(b.masteredAt ?? '').localeCompare(String(a.masteredAt ?? ''))
  })
  return decorated
}

/** 按知识点聚合，给出「今天该先练哪个知识点」的推荐（最多 limit 个）。 */
export function recommendKnowledgePoints(ranked, limit = 3) {
  const map = new Map()
  for (const item of ranked ?? []) {
    const key = item.knowledgePoint || item.question?.knowledgePoint || '未分类'
    const entry =
      map.get(key) ??
      {
        knowledgePoint: key,
        dueCount: 0,
        pendingCount: 0,
        prioritySum: 0,
        maxOverdueHours: 0,
      }
    if (!item.review.mastered) entry.pendingCount += 1
    if (item.review.state === 'due') {
      entry.dueCount += 1
      entry.prioritySum += item.review.priority
      entry.maxOverdueHours = Math.max(entry.maxOverdueHours, item.review.overdueHours)
    }
    map.set(key, entry)
  }

  return [...map.values()]
    .filter((entry) => entry.dueCount > 0)
    .sort((a, b) => b.prioritySum - a.prioritySum || b.dueCount - a.dueCount)
    .slice(0, limit)
    .map((entry) => ({
      knowledgePoint: entry.knowledgePoint,
      dueCount: entry.dueCount,
      pendingCount: entry.pendingCount,
      priority: Number(entry.prioritySum.toFixed(4)),
      reason: `该知识点有 ${entry.dueCount} 道错题到复习时间，共 ${entry.pendingCount} 道待巩固`,
    }))
}
