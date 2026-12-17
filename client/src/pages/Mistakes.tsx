import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import PaperRenderer from '../components/PaperRenderer'
import {
  generateVariants,
  getMistakes,
  startMistakePractice,
  submitMistakePractice,
  submitVariants,
  type GradeResult,
  type MistakeItem,
  type MistakeOverview,
  type MistakePracticePayload,
  type MistakePracticeResult,
  type Paper,
  type PracticeItem,
  type Question,
} from '../lib/api'
import { RichText, TYPE_LABELS } from '../lib/math'

const STATE_LABELS: Record<string, string> = {
  due: '推荐复习',
  cooling: '冷却中',
  mastered: '已掌握',
}

function answerToText(answer: unknown): string {
  if (Array.isArray(answer)) return answer.join('')
  return String(answer ?? '')
}

export default function Mistakes() {
  const [data, setData] = useState<MistakeOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [practice, setPractice] = useState<PracticeItem[] | null>(null)
  const [answers, setAnswers] = useState<Record<string, unknown>>({})
  const [results, setResults] = useState<MistakePracticeResult[] | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [toast, setToast] = useState('')

  // 同类题（知识点验证）状态
  const [variant, setVariant] = useState<{
    itemId: string
    knowledgePoint: string
    questions: Question[]
    totalPoints: number
  } | null>(null)
  const [variantAnswers, setVariantAnswers] = useState<Record<string, unknown>>({})
  const [variantResults, setVariantResults] = useState<GradeResult[] | null>(null)
  const [variantOutcome, setVariantOutcome] = useState<{
    passed: boolean
    score: number
    totalPoints: number
    accuracy: number
  } | null>(null)
  const [generating, setGenerating] = useState('')

  const load = useCallback(() => {
    setLoading(true)
    getMistakes()
      .then((overview) => {
        setData(overview)
        setError('')
      })
      .catch((err: Error) => setError(err.message || '读取错题本失败'))
      .finally(() => setLoading(false))
  }, [])

  useEffect(load, [load])

  const beginPractice = async (payload: MistakePracticePayload) => {
    setError('')
    try {
      const { items } = await startMistakePractice(payload)
      if (items.length === 0) {
        setToast('当前没有可重练的错题（可能都已掌握）')
        return
      }
      setPractice(items)
      setAnswers({})
      setResults(null)
      setExpanded(null)
      setToast('')
    } catch (err) {
      setError((err as Error).message || '准备重练失败')
    }
  }

  const exitPractice = () => {
    setPractice(null)
    setResults(null)
    setAnswers({})
    setToast('')
    load()
  }

  const handleSubmit = async () => {
    if (!practice || submitting) return
    const unanswered = practice.filter((item) => {
      const value = answers[item.id]
      return Array.isArray(value) ? value.length === 0 : !String(value ?? '').trim()
    })
    if (unanswered.length > 0) {
      const ok = window.confirm(`还有 ${unanswered.length} 题未作答，未作答会计为错误并重置连续答对次数。确定提交吗？`)
      if (!ok) return
    }
    setSubmitting(true)
    setError('')
    try {
      const payload = practice.map((item) => ({ itemId: item.id, answer: answers[item.id] ?? '' }))
      const { results: graded } = await submitMistakePractice(payload)
      setResults(graded)
      const masteredCount = graded.filter((item) => item.mastered).length
      setToast(masteredCount > 0 ? `🎉 已掌握 ${masteredCount} 题，已自动移出错题本` : '')
      load()
    } catch (err) {
      setError((err as Error).message || '提交重练失败')
    } finally {
      setSubmitting(false)
    }
  }

  const startVariants = async (itemId: string, knowledgePoint: string) => {
    setGenerating(itemId)
    setError('')
    try {
      const res = await generateVariants(itemId)
      const questions = res.item.variant?.questions ?? []
      if (questions.length === 0) throw new Error('同类题生成结果为空，请重试')
      setVariant({
        itemId,
        knowledgePoint: res.item.knowledgePoint || knowledgePoint,
        questions,
        totalPoints: res.item.variant?.totalPoints ?? 0,
      })
      setVariantAnswers({})
      setVariantResults(null)
      setVariantOutcome(null)
      setToast(
        res.cached
          ? '已复用之前生成的同类题'
          : res.reviewPassed
            ? '同类题已通过 AI 审题'
            : '同类题已生成（AI 审题未通过，已标记待复核）',
      )
    } catch (err) {
      setError((err as Error).message || '同类题生成失败，请稍后重试')
    } finally {
      setGenerating('')
    }
  }

  const exitVariant = () => {
    setVariant(null)
    setVariantResults(null)
    setVariantOutcome(null)
    setVariantAnswers({})
    setToast('')
    load()
  }

  const handleVariantSubmit = async () => {
    if (!variant || submitting) return
    setSubmitting(true)
    setError('')
    try {
      const payload = variant.questions.map((question) => ({
        questionId: question.id,
        answer: variantAnswers[question.id] ?? '',
      }))
      const res = await submitVariants(variant.itemId, payload)
      setVariantResults(res.results)
      setVariantOutcome({ passed: res.passed, score: res.score, totalPoints: res.totalPoints, accuracy: res.accuracy })
      setToast(
        res.passed
          ? `🎉 知识点「${variant.knowledgePoint}」验证通过，这道错题已自动移出错题本`
          : `同类题得分 ${res.score}/${res.totalPoints}，未达到 80%，这道题继续留在错题本`,
      )
      load()
    } catch (err) {
      setError((err as Error).message || '提交同类题失败')
    } finally {
      setSubmitting(false)
    }
  }

  const practicePaper: Paper | null = useMemo(() => {
    if (!practice) return null
    const totalPoints = practice.reduce((sum, item) => sum + item.question.points, 0)
    return {
      id: 'mistake-practice',
      title: '错题重练',
      subject: '错题本',
      knowledgePoints: [...new Set(practice.map((item) => item.knowledgePoint))],
      difficulty: 'medium',
      durationMin: Math.max(5, practice.length * 2),
      questions: practice.map((item) => item.question),
      totalPoints,
      createdAt: new Date().toISOString(),
      spec: {
        subject: '错题本',
        topic: '错题重练',
        count: practice.length,
        totalPoints,
        difficulty: 'medium',
        types: [],
      },
      review: { passed: true, issues: [], summary: '', rounds: 1 },
      pipelineTrace: [],
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      rounds: 1,
      elapsedMs: 0,
    }
  }, [practice])

  const variantPaper: Paper | null = useMemo(() => {
    if (!variant) return null
    const fallbackTotal = variant.questions.reduce((sum, question) => sum + question.points, 0)
    return {
      id: 'variant-practice',
      title: `${variant.knowledgePoint} · 同类题巩固`,
      subject: '同类题巩固',
      knowledgePoints: [variant.knowledgePoint],
      difficulty: 'medium',
      durationMin: Math.max(5, variant.questions.length * 2),
      questions: variant.questions,
      totalPoints: variant.totalPoints || fallbackTotal,
      createdAt: new Date().toISOString(),
      spec: {
        subject: '同类题巩固',
        topic: variant.knowledgePoint,
        count: variant.questions.length,
        totalPoints: variant.totalPoints || fallbackTotal,
        difficulty: 'medium',
        types: [],
      },
      review: { passed: true, issues: [], summary: '', rounds: 1 },
      pipelineTrace: [],
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      rounds: 1,
      elapsedMs: 0,
    }
  }, [variant])

  // ── 同类题（知识点验证）界面 ──────────────────────────────────────
  if (variant && variantPaper) {
    return (
      <>
        <div className="page-head">
          <div>
            <h2 className="page-title">同类题巩固</h2>
            <p className="page-sub">
              知识点「{variant.knowledgePoint}」· 共 {variant.questions.length} 题 · 满分 {variantPaper.totalPoints} 分 ·
              得分率 ≥ 80% 即判定掌握并移出错题本
            </p>
          </div>
          <button className="btn" onClick={exitVariant}>
            返回错题本
          </button>
        </div>

        {error ? <div className="alert alert-error" style={{ marginBottom: 14 }}>{error}</div> : null}
        {toast ? <div className="alert alert-info" style={{ marginBottom: 14 }}>{toast}</div> : null}

        {variantOutcome ? (
          <div className="card card-pad" style={{ marginBottom: 16 }}>
            <h3 className="card-title">{variantOutcome.passed ? '🎉 知识点验证通过' : '还差一点'}</h3>
            <p className="page-sub" style={{ marginTop: 0 }}>
              {variantOutcome.passed
                ? `同类题得分 ${variantOutcome.score}/${variantOutcome.totalPoints}（${variantOutcome.accuracy}%），已判定掌握并移出错题本。`
                : `同类题得分 ${variantOutcome.score}/${variantOutcome.totalPoints}（${variantOutcome.accuracy}%），未达到 80%。这道题继续留在错题本，回炉重练后再来验证。`}
            </p>
            <button className="btn btn-primary" onClick={exitVariant}>
              返回错题本
            </button>
          </div>
        ) : null}

        <div className="card card-pad">
          <PaperRenderer
            paper={variantPaper}
            mode={variantResults ? 'review' : 'answer'}
            answers={variantAnswers}
            onChange={(questionId, value) => setVariantAnswers((prev) => ({ ...prev, [questionId]: value }))}
            results={variantResults ?? []}
            revealAnswers={Boolean(variantResults)}
          />
          {!variantResults ? (
            <div style={{ marginTop: 18, display: 'flex', gap: 10, alignItems: 'center' }}>
              <button className="btn btn-primary btn-lg" onClick={handleVariantSubmit} disabled={submitting}>
                {submitting ? '批改中…' : '提交同类题'}
              </button>
              <button className="btn" onClick={exitVariant}>
                先不做了
              </button>
            </div>
          ) : null}
        </div>
      </>
    )
  }

  // ── 重练界面 ──────────────────────────────────────────────────────
  if (practice && practicePaper) {
    return (
      <>
        <div className="page-head">
          <div>
            <h2 className="page-title">错题重练</h2>
            <p className="page-sub">
              共 {practice.length} 题 · 满分 {practicePaper.totalPoints} 分 · 答对原题后做 3 道同类题验证知识点，通过即掌握并移出错题本
            </p>
          </div>
          <button className="btn" onClick={exitPractice}>
            返回错题本
          </button>
        </div>

        {error ? <div className="alert alert-error" style={{ marginBottom: 14 }}>{error}</div> : null}
        {toast ? <div className="alert alert-info" style={{ marginBottom: 14 }}>{toast}</div> : null}

        {results ? (
          <div className="card card-pad" style={{ marginBottom: 16 }}>
            <h3 className="card-title">本轮结果</h3>
            <p className="page-sub" style={{ marginTop: 0 }}>
              答对原题只是第一步：再做 3 道同知识点的同类题，得分率 ≥ 80% 即判定掌握并移出错题本。
            </p>
            {results.map((result) => {
              const item = practice.find((entry) => entry.id === result.itemId)
              const canVariant = !result.mastered && result.score >= result.maxScore
              return (
                <div className="list-row" key={result.itemId}>
                  <div className="list-main">
                    <div className="list-title">{item?.knowledgePoint ?? '错题'}</div>
                    <div className="list-meta">
                      {result.verdict} · {result.score}/{result.maxScore} 分
                      {result.score >= result.maxScore ? ' · 原题已答对' : ' · 原题未通过'}
                      {result.mastered ? ' · 已掌握，已移出错题本' : ''}
                    </div>
                  </div>
                  <span className={`chip ${result.mastered || result.score >= result.maxScore ? 'chip-success' : 'chip-warn'}`}>
                    {result.mastered ? '已掌握' : result.verdict}
                  </span>
                  {canVariant ? (
                    <button
                      className="btn btn-primary"
                      onClick={() => startVariants(result.itemId, item?.knowledgePoint ?? '')}
                      disabled={generating === result.itemId}
                    >
                      {generating === result.itemId ? '生成同类题…' : '做同类题（3 道）→'}
                    </button>
                  ) : null}
                </div>
              )
            })}
            <div style={{ marginTop: 14 }}>
              <button className="btn btn-primary" onClick={exitPractice}>
                返回错题本
              </button>
            </div>
          </div>
        ) : null}

        <div className="card card-pad">
          <PaperRenderer
            paper={practicePaper}
            mode={results ? 'review' : 'answer'}
            answers={answers}
            onChange={(questionId, value) => setAnswers((prev) => ({ ...prev, [questionId]: value }))}
            results={results ?? []}
            revealAnswers={Boolean(results)}
          />
          {!results ? (
            <div style={{ marginTop: 18, display: 'flex', gap: 10, alignItems: 'center' }}>
              <button className="btn btn-primary btn-lg" onClick={handleSubmit} disabled={submitting}>
                {submitting ? '批改中…' : '提交重练'}
              </button>
              <button className="btn" onClick={exitPractice}>
                先不练了
              </button>
            </div>
          ) : null}
        </div>
      </>
    )
  }

  // ── 错题本列表 ────────────────────────────────────────────────────
  const pending = data?.items ?? []
  const mastered = data?.mastered ?? []
  const stats = data?.stats ?? { pending: 0, due: 0, cooling: 0, mastered: 0 }

  return (
    <>
      <div className="page-head">
        <div>
          <h2 className="page-title">错题本</h2>
          <p className="page-sub">
            按艾宾浩斯遗忘曲线调度：刚做错的题 20 分钟后才推荐重练；答对原题后再做 3 道同类题，得分率 ≥ 80% 即判定掌握并移出。
          </p>
        </div>
        <div className="page-head-actions">
          <button
            className="btn btn-primary"
            onClick={() => beginPractice({ mode: 'recommended' })}
            disabled={pending.length === 0}
          >
            按推荐开始重练
          </button>
          <button className="btn" onClick={() => beginPractice({ mode: 'all' })} disabled={pending.length === 0}>
            全部重练
          </button>
        </div>
      </div>

      {error ? <div className="alert alert-error" style={{ marginBottom: 14 }}>{error}</div> : null}
      {toast ? <div className="alert alert-info" style={{ marginBottom: 14 }}>{toast}</div> : null}

      <div className="stat-grid">
        <div className="card stat">
          <div className="stat-label">待巩固错题</div>
          <div className="stat-value">
            {stats.pending}
            <small>题</small>
          </div>
          <div className="stat-foot">含冷却中与已到期</div>
        </div>
        <div className="card stat">
          <div className="stat-label">今日该复习</div>
          <div className="stat-value">
            {stats.due}
            <small>题</small>
          </div>
          <div className="stat-foot">已到遗忘曲线复习点</div>
        </div>
        <div className="card stat">
          <div className="stat-label">冷却中</div>
          <div className="stat-value">
            {stats.cooling}
            <small>题</small>
          </div>
          <div className="stat-foot">刚做错不久，暂不重复练</div>
        </div>
        <div className="card stat">
          <div className="stat-label">已掌握</div>
          <div className="stat-value">
            {stats.mastered}
            <small>题</small>
          </div>
          <div className="stat-foot">同类题验证通过后移出</div>
        </div>
      </div>

      {loading ? (
        <div className="loading-line">
          <span className="spinner" /> 加载中…
        </div>
      ) : (
        <>
          {data && data.recommendations.length > 0 ? (
            <div className="card card-pad" style={{ marginBottom: 16 }}>
              <h3 className="card-title">今天先练这些（按遗忘曲线排序）</h3>
              {data.recommendations.map((rec) => (
                <div className="list-row" key={rec.knowledgePoint}>
                  <div className="list-main">
                    <div className="list-title">{rec.knowledgePoint}</div>
                    <div className="list-meta">{rec.reason}</div>
                  </div>
                  <span className="chip chip-warn">{rec.dueCount} 道到期</span>
                  <button
                    className="btn"
                    onClick={() => beginPractice({ mode: 'knowledgePoint', knowledgePoint: rec.knowledgePoint })}
                  >
                    练这个知识点
                  </button>
                </div>
              ))}
            </div>
          ) : data && pending.length > 0 ? (
            <div className="alert alert-info" style={{ marginBottom: 16 }}>
              当前没有到复习时间的错题（都在冷却期）。刚做错的题立刻重做意义不大，可以过一会儿再来，或直接点「全部重练」。
            </div>
          ) : null}

          <div className="card card-pad">
            <h3 className="card-title">待巩固错题（{pending.length}）</h3>
            {pending.length === 0 ? (
              <div className="empty">
                <strong>错题本是空的</strong>
                去生成一份试卷并作答，没拿满分的题会自动进入错题本，按遗忘曲线安排复习。
                <div style={{ marginTop: 14 }}>
                  <Link className="btn btn-primary" to="/generate">
                    去生成试卷
                  </Link>
                </div>
              </div>
            ) : (
              pending.map((item: MistakeItem) => {
                const isOpen = expanded === item.id
                return (
                  <div className="mistake-row" key={item.id}>
                    <div className="list-main">
                      <div className="tags">
                        <span className="chip chip-brand">{item.knowledgePoint}</span>
                        <span className="chip">{TYPE_LABELS[item.question.type] ?? item.question.type}</span>
                        <span className={`chip ${item.review.state === 'due' ? 'chip-warn' : ''}`}>
                          {STATE_LABELS[item.review.state] ?? item.review.state}
                        </span>
                        <span className="chip">{item.correctStreak >= 1 ? '已答对原题' : '待重练'}</span>
                      </div>
                      <div className="mistake-stem">
                        <RichText text={item.question.stem} />
                      </div>
                      <div className="list-meta">
                        {item.review.reason} · 错误 {item.wrongCount} 次 · 来自《{item.paperTitle}》
                      </div>
                      {isOpen ? (
                        <div className="q-answer-box">
                          <div>
                            <span className="label">参考答案：</span>
                            {answerToText(item.question.answer)}
                          </div>
                          {item.question.explanation ? (
                            <div style={{ marginTop: 4 }}>
                              <span className="label">解析：</span>
                              <RichText text={item.question.explanation} />
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    <div className="mistake-actions">
                      <button className="btn btn-ghost" onClick={() => setExpanded(isOpen ? null : item.id)}>
                        {isOpen ? '收起' : '看解析'}
                      </button>
                      <button className="btn" onClick={() => beginPractice({ mode: 'item', itemId: item.id })}>
                        重练这道
                      </button>
                    </div>
                  </div>
                )
              })
            )}
          </div>

          {mastered.length > 0 ? (
            <div className="card card-pad" style={{ marginTop: 16 }}>
              <h3 className="card-title">已掌握（{stats.mastered}）</h3>
              <p className="page-sub" style={{ marginTop: 0 }}>
                连续答对 2 次后自动移出待巩固列表，记录保留可回看。
              </p>
              {mastered.map((item) => (
                <div className="list-row" key={item.id}>
                  <div className="list-main">
                    <div className="list-title">
                      <RichText text={item.question.stem} />
                    </div>
                    <div className="list-meta">
                      {item.knowledgePoint} · 错误 {item.wrongCount} 次 ·{' '}
                      {item.masteryMethod === 'variant' ? '知识点验证通过' : '已掌握'} · 掌握于{' '}
                      {item.masteredAt ? new Date(item.masteredAt).toLocaleString('zh-CN') : '—'}
                    </div>
                  </div>
                  <span className="chip chip-success">已掌握</span>
                </div>
              ))}
            </div>
          ) : null}
        </>
      )}
    </>
  )
}
