import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import PipelineTrace from '../components/PipelineTrace'
import {
  getOverview,
  getPaper,
  listPapers,
  teacherReviewPaper,
  type Overview,
  type Paper,
  type PaperSummary,
  type TeacherStatus,
} from '../lib/api'
import { DIFFICULTY_LABELS, RichText, TYPE_LABELS } from '../lib/math'

const STATUS_LABEL: Record<TeacherStatus, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已退回',
}

const STATUS_CHIP: Record<TeacherStatus, string> = {
  pending: 'chip-warn',
  approved: 'chip-success',
  rejected: 'chip-danger',
}

type Filter = TeacherStatus | 'all'

function formatTime(value: string | null | undefined) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN')
}

export default function Teacher() {
  const [papers, setPapers] = useState<PaperSummary[]>([])
  const [overview, setOverview] = useState<Overview | null>(null)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<Filter>(() => {
    // 支持 /teacher?filter=all|pending|approved|rejected 直接打开某个分类（便于分享与截图）
    const initial = new URLSearchParams(window.location.search).get('filter')
    return initial === 'all' || initial === 'pending' || initial === 'approved' || initial === 'rejected'
      ? (initial as Filter)
      : 'pending'
  })
  const [selected, setSelected] = useState<Paper | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [comment, setComment] = useState('')
  const [deciding, setDeciding] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [showTrace, setShowTrace] = useState(false)

  const load = useCallback(() => {
    setLoading(true)
    Promise.all([listPapers(), getOverview()])
      .then(([list, ov]) => {
        setPapers(list.papers)
        setOverview(ov)
      })
      .catch((caught: Error) => setError(caught.message || '加载失败'))
      .finally(() => setLoading(false))
  }, [])

  useEffect(load, [load])

  const counts = useMemo(() => {
    const base: Record<TeacherStatus, number> = { pending: 0, approved: 0, rejected: 0 }
    for (const paper of papers) base[paper.teacherStatus] = (base[paper.teacherStatus] ?? 0) + 1
    return base
  }, [papers])

  const visible = useMemo(
    () => (filter === 'all' ? papers : papers.filter((paper) => paper.teacherStatus === filter)),
    [papers, filter],
  )

  const openPaper = async (id: string) => {
    setError('')
    setToast('')
    setShowTrace(false)
    setLoadingDetail(true)
    try {
      const { paper } = await getPaper(id)
      setSelected(paper)
      setComment(paper.teacherReview?.comment ?? '')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '加载试卷失败')
    } finally {
      setLoadingDetail(false)
    }
  }

  const decide = async (action: 'approve' | 'reject') => {
    if (!selected || deciding) return
    if (action === 'reject' && !comment.trim()) {
      setError('退回试卷需要填写原因，方便出题方修改')
      return
    }
    setDeciding(true)
    setError('')
    try {
      const { paper } = await teacherReviewPaper(selected.id, action, comment)
      setSelected(paper)
      setToast(action === 'approve' ? '已通过审核：学生端现在可以作答这份试卷' : '已退回：学生端无法作答，并会看到退回原因')
      load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '审核失败')
    } finally {
      setDeciding(false)
    }
  }

  const tabs: Array<{ key: Filter; label: string; count: number }> = [
    { key: 'pending', label: '待审核', count: counts.pending },
    { key: 'approved', label: '已通过', count: counts.approved },
    { key: 'rejected', label: '已退回', count: counts.rejected },
    { key: 'all', label: '全部', count: papers.length },
  ]

  // ── 审核详情 ────────────────────────────────────────────────────
  if (selected) {
    const status = selected.teacherReview?.status ?? 'approved'
    const issueList = selected.review?.issues ?? []
    return (
      <>
        <div className="page-head">
          <div>
            <h2 className="page-title">{selected.title}</h2>
            <p className="page-sub">
              {selected.subject} · {selected.questions.length} 题 · 满分 {selected.totalPoints} · 难度{' '}
              {DIFFICULTY_LABELS[selected.difficulty] ?? selected.difficulty} · 生成于{' '}
              {formatTime(selected.createdAt)}
            </p>
          </div>
          <div className="page-head-actions">
            <button className="btn" onClick={() => setShowTrace((value) => !value)}>
              {showTrace ? '隐藏' : '查看'} AI 审题记录
            </button>
            <Link className="btn" to={`/papers/${selected.id}`}>
              以学生视角查看
            </Link>
            <button
              className="btn"
              onClick={() => {
                setSelected(null)
                setToast('')
                setError('')
              }}
            >
              返回列表
            </button>
          </div>
        </div>

        {error ? <div className="alert alert-error" style={{ marginBottom: 14 }}>{error}</div> : null}
        {toast ? <div className="alert alert-info" style={{ marginBottom: 14 }}>{toast}</div> : null}

        <div className="card card-pad" style={{ marginBottom: 16 }}>
          <h3 className="card-title">AI 质检结论（第一、二道关）</h3>
          <div className="tags">
            <span className={`chip ${selected.review?.passed ? 'chip-success' : 'chip-warn'}`}>
              {selected.review?.passed ? 'AI 审题通过' : 'AI 审题未通过 · 待复核'}
            </span>
            <span className="chip">共 {selected.review?.rounds ?? selected.rounds ?? 1} 轮</span>
            <span className="chip">消耗 {selected.usage?.totalTokens ?? 0} tokens</span>
            <span className={`chip ${STATUS_CHIP[status]}`}>教师审核：{STATUS_LABEL[status]}</span>
          </div>
          {selected.review?.summary ? (
            <p className="page-sub" style={{ marginTop: 10 }}>
              审题摘要：{selected.review.summary}
            </p>
          ) : null}
          {issueList.length > 0 ? (
            <ul className="trace-issues" style={{ marginTop: 8 }}>
              {issueList.slice(0, 6).map((issue, index) => {
                const record = issue as Record<string, unknown>
                const label = record.detail ?? record.questionId ?? JSON.stringify(issue)
                return <li key={index}>· {String(label)}</li>
              })}
            </ul>
          ) : null}
          {showTrace ? (
            <div style={{ marginTop: 14 }}>
              <PipelineTrace events={selected.pipelineTrace ?? []} />
            </div>
          ) : null}
        </div>

        <div className="card card-pad" style={{ marginBottom: 16 }}>
          <h3 className="card-title">题目与参考答案（请逐题核对）</h3>
          {selected.questions.map((question, index) => {
            const correctKeys = Array.isArray(question.answer)
              ? question.answer.map(String)
              : [String(question.answer ?? '')]
            return (
              <div className="teacher-q" key={question.id}>
                <div className="q-stem">
                  <span className="q-index">
                    {index + 1}. [{TYPE_LABELS[question.type] ?? question.type}]
                  </span>
                  <RichText text={question.stem} />
                  <span className="q-points">（{question.points} 分）</span>
                </div>
                {(question.type === 'single' || question.type === 'multiple') && (
                  <div className="options">
                    {question.options.map((option) => (
                      <div
                        key={option.key}
                        className={`option${correctKeys.includes(option.key) ? ' correct' : ''}`}
                      >
                        <span className="option-key">{option.key}</span>
                        <span>
                          <RichText text={option.text} />
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="q-answer-box">
                  <div>
                    <span className="label">参考答案：</span>
                    {correctKeys.join('')}
                  </div>
                  {question.explanation ? (
                    <div style={{ marginTop: 4 }}>
                      <span className="label">解析：</span>
                      <RichText text={question.explanation} />
                    </div>
                  ) : null}
                  <div style={{ marginTop: 4 }}>
                    <span className="label">知识点：</span>
                    {question.knowledgePoint}
                  </div>
                </div>
              </div>
            )
          })}
        </div>

        <div className="card card-pad">
          <h3 className="card-title">人工审核（第三道关）</h3>
          <p className="page-sub" style={{ marginTop: 0 }}>
            通过后学生端才能作答；退回时必须写明原因，学生端会看到。角色：{selected.teacherReview?.reviewer || '教师'}
            {selected.teacherReview?.reviewedAt ? ` · ${formatTime(selected.teacherReview.reviewedAt)}` : ''}
          </p>
          <textarea
            className="answer-input"
            placeholder="审核意见（退回时必填，例如：第 3 题答案有误，需重新生成）"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <div style={{ marginTop: 14, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              className="btn btn-primary btn-lg"
              onClick={() => decide('approve')}
              disabled={deciding}
            >
              {deciding ? '提交中…' : '通过 · 放行给学生作答'}
            </button>
            <button className="btn btn-lg" onClick={() => decide('reject')} disabled={deciding}>
              退回 · 需填写原因
            </button>
          </div>
        </div>
      </>
    )
  }

  // ── 审核台列表 ──────────────────────────────────────────────────
  return (
    <>
      <div className="page-head">
        <div>
          <h2 className="page-title">教师审核台</h2>
          <p className="page-sub">
            AI 出题 + AI 审题之后的第三道关：人工审核通过后，学生端才能作答这份试卷。
          </p>
        </div>
        <button className="btn" onClick={load} disabled={loading}>
          刷新
        </button>
      </div>

      {error ? <div className="alert alert-error" style={{ marginBottom: 14 }}>{error}</div> : null}

      <div className="stat-grid">
        <div className="card stat">
          <div className="stat-label">待审核</div>
          <div className="stat-value">
            {counts.pending}
            <small>份</small>
          </div>
          <div className="stat-foot">等待教师人工审核</div>
        </div>
        <div className="card stat">
          <div className="stat-label">已通过</div>
          <div className="stat-value">
            {counts.approved}
            <small>份</small>
          </div>
          <div className="stat-foot">学生已可作答</div>
        </div>
        <div className="card stat">
          <div className="stat-label">已退回</div>
          <div className="stat-value">
            {counts.rejected}
            <small>份</small>
          </div>
          <div className="stat-foot">学生端不可作答</div>
        </div>
        <div className="card stat">
          <div className="stat-label">试卷总数</div>
          <div className="stat-value">
            {overview?.paperCount ?? papers.length}
            <small>份</small>
          </div>
          <div className="stat-foot">含省赛版本的历史试卷</div>
        </div>
      </div>

      <div className="review-tabs">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            className={`btn${filter === tab.key ? ' btn-primary' : ''}`}
            onClick={() => setFilter(tab.key)}
          >
            {tab.label}（{tab.count}）
          </button>
        ))}
      </div>

      {loading || loadingDetail ? (
        <div className="loading-line">
          <span className="spinner" /> 加载中…
        </div>
      ) : visible.length === 0 ? (
        <div className="card card-pad">
          <div className="empty">
            <strong>{filter === 'pending' ? '没有待审核的试卷' : '这个分类下暂时没有试卷'}</strong>
            {filter === 'pending'
              ? '去学生端「新建试卷」生成一份，它就会出现在这里等待人工审核。'
              : '切换上面的分类看看其他试卷。'}
          </div>
        </div>
      ) : (
        <div className="card card-pad">
          {visible.map((paper) => (
            <div className="mistake-row" key={paper.id}>
              <div className="list-main">
                <div className="tags">
                  <span className="chip chip-brand">{paper.subject}</span>
                  <span className={`chip ${STATUS_CHIP[paper.teacherStatus]}`}>
                    {STATUS_LABEL[paper.teacherStatus]}
                  </span>
                  {paper.reviewPassed ? (
                    <span className="chip chip-success">AI 审题通过</span>
                  ) : (
                    <span className="chip chip-warn">AI 审题待复核</span>
                  )}
                  <span className="chip">R{paper.rounds}</span>
                </div>
                <div className="mistake-stem">
                  <strong>{paper.title}</strong>
                </div>
                <div className="list-meta">
                  {paper.questionCount} 题 · 满分 {paper.totalPoints} · 生成于 {formatTime(paper.createdAt)}
                  {paper.teacherStatus === 'rejected' && paper.teacherComment
                    ? ` · 退回原因：${paper.teacherComment}`
                    : ''}
                </div>
              </div>
              <div className="mistake-actions">
                <button className="btn btn-primary" onClick={() => openPaper(paper.id)}>
                  {paper.teacherStatus === 'pending' ? '查看并审核' : '查看'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
