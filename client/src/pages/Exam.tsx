import { useCallback, useEffect, useRef, useState } from 'react'
import PaperRenderer from '../components/PaperRenderer'
import {
  analyzeExamItem,
  deleteExamItem,
  extractExamFromImage,
  generateExamVariants,
  listExam,
  submitExamVariants,
  updateExamItem,
  type ExamItem,
  type GradeResult,
  type Paper,
} from '../lib/api'
import { DIFFICULTY_LABELS, RichText, TYPE_LABELS } from '../lib/math'

interface EditState {
  stem: string
  answer: string
  explanation: string
  knowledgePoints: string
}

interface ScoreState {
  score: number
  totalPoints: number
  accuracy: number
}

function toEdit(item: ExamItem): EditState {
  return {
    stem: item.stem ?? '',
    answer: Array.isArray(item.answer) ? item.answer.join('') : String(item.answer ?? ''),
    explanation: item.explanation ?? '',
    knowledgePoints: (item.knowledgePoints ?? []).join('、'),
  }
}

function splitPoints(text: string): string[] {
  return text
    .split(/[,，、;；]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function parseAnswer(type: string, text: string): string | string[] {
  const value = text.trim()
  if (type === 'multiple') {
    const parts = value.split(/[,，、\s]+/).filter(Boolean)
    return parts.length > 1 ? parts.map((part) => part.toUpperCase()) : value.toUpperCase().split('').filter(Boolean)
  }
  return value
}

function buildVariantPaper(item: ExamItem): Paper | null {
  if (!item.variants?.questions?.length) return null
  const questions = item.variants.questions
  const totalPoints = item.variants.totalPoints || questions.reduce((sum, question) => sum + question.points, 0)
  const topic = item.knowledgePoints?.[0] ?? '真题考点'
  return {
    id: `exam-variant-${item.id}`,
    title: `${topic} · 举一反三练习`,
    subject: '真题举一反三',
    knowledgePoints: item.knowledgePoints ?? [],
    difficulty: item.difficulty,
    durationMin: 15,
    questions,
    totalPoints,
    createdAt: item.createdAt,
    spec: {
      subject: '真题举一反三',
      topic,
      count: questions.length,
      totalPoints,
      difficulty: 'medium',
      types: [],
    },
    review: { passed: item.variants.reviewPassed, issues: [], summary: '', rounds: item.variants.rounds },
    pipelineTrace: [],
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    rounds: item.variants.rounds,
    elapsedMs: 0,
  }
}

export default function Exam() {
  const [items, setItems] = useState<ExamItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  const [preview, setPreview] = useState('')
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const [edits, setEdits] = useState<Record<string, EditState>>({})
  const [busy, setBusy] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState<Record<string, boolean>>({})

  const [activePractice, setActivePractice] = useState<string | null>(null)
  const [answers, setAnswers] = useState<Record<string, unknown>>({})
  const [results, setResults] = useState<GradeResult[] | null>(null)
  const [score, setScore] = useState<ScoreState | null>(null)

  const load = useCallback(() => {
    setLoading(true)
    listExam()
      .then((data) => {
        setItems(data.items)
        setEdits((prev) => {
          const next = { ...prev }
          for (const item of data.items) next[item.id] = next[item.id] ?? toEdit(item)
          return next
        })
      })
      .catch((caught: Error) => setError(caught.message || '读取真题失败'))
      .finally(() => setLoading(false))
  }, [])

  useEffect(load, [load])

  const editField = (id: string, field: keyof EditState, value: string) => {
    setEdits((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { stem: '', answer: '', explanation: '', knowledgePoints: '' }), [field]: value } }))
  }

  const onFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setError('请选择图片文件（jpg / png / webp）')
      return
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('图片超过 10MB，请压缩或截图后再上传')
      return
    }
    setError('')
    const reader = new FileReader()
    reader.onload = () => setPreview(String(reader.result ?? ''))
    reader.readAsDataURL(file)
  }

  const handleExtract = async () => {
    if (!preview || uploading) return
    setUploading(true)
    setError('')
    setToast('')
    try {
      const { items: created } = await extractExamFromImage(preview)
      const data = await listExam()
      setItems(data.items)
      setEdits((prev) => {
        const next = { ...prev }
        for (const item of created) next[item.id] = toEdit(item)
        return next
      })
      setPreview('')
      setToast(
        `从图片中识别出 ${created.length} 道题（图片里能看到几道就识别几道；整卷有多题请分张/裁剪上传）。题目已按公式渲染显示，请对照原图核对，再点「AI 剖析」或「举一反三」`,
      )
    } catch (caught) {
      setError((caught as Error).message || '图片识别失败')
    } finally {
      setUploading(false)
    }
  }

  const replaceItem = (item: ExamItem) => {
    setItems((prev) => prev.map((entry) => (entry.id === item.id ? item : entry)))
    setEdits((prev) => ({ ...prev, [item.id]: toEdit(item) }))
  }

  const saveEdit = async (item: ExamItem): Promise<ExamItem | null> => {
    const edit = edits[item.id] ?? toEdit(item)
    const { item: updated } = await updateExamItem(item.id, {
      stem: edit.stem.trim(),
      answer: parseAnswer(item.type, edit.answer),
      explanation: edit.explanation.trim(),
      knowledgePoints: splitPoints(edit.knowledgePoints),
    })
    replaceItem(updated)
    return updated
  }

  const handleSave = async (item: ExamItem) => {
    setBusy((prev) => ({ ...prev, [item.id]: 'saving' }))
    setError('')
    try {
      await saveEdit(item)
      setToast('已保存文字修改')
    } catch (caught) {
      setError((caught as Error).message || '保存失败')
    } finally {
      setBusy((prev) => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })
    }
  }

  const handleAnalyze = async (item: ExamItem) => {
    setBusy((prev) => ({ ...prev, [item.id]: 'analyzing' }))
    setError('')
    try {
      const current = await saveEdit(item)
      if (!current) return
      const { item: analyzed } = await analyzeExamItem(current.id)
      let finalItem = analyzed
      if ((finalItem.knowledgePoints ?? []).length === 0 && analyzed.analysis?.examPoints?.length) {
        const { item: patched } = await updateExamItem(current.id, { knowledgePoints: analyzed.analysis.examPoints })
        finalItem = patched
      }
      replaceItem(finalItem)
      setToast('AI 剖析完成：考点、解题思路、易错点与变式方向已生成')
    } catch (caught) {
      setError((caught as Error).message || '剖析失败')
    } finally {
      setBusy((prev) => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })
    }
  }

  const handleVariants = async (item: ExamItem, force = false) => {
    setBusy((prev) => ({ ...prev, [item.id]: 'variants' }))
    setError('')
    try {
      const current = await saveEdit(item)
      if (!current) return
      const { item: withVariants, cached } = await generateExamVariants(current.id, force)
      replaceItem(withVariants)
      setActivePractice(withVariants.id)
      setAnswers({})
      setResults(null)
      setScore(null)
      setToast(
        cached
          ? '已复用之前生成的同类型题'
          : withVariants.variants?.reviewPassed
            ? '已生成 3 道同类型题，并通过 AI 独立审题'
            : '已生成 3 道同类型题（AI 审题待复核）',
      )
    } catch (caught) {
      setError((caught as Error).message || '生成同类型题失败')
    } finally {
      setBusy((prev) => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })
    }
  }

  const handleVariantSubmit = async (item: ExamItem) => {
    const questions = item.variants?.questions ?? []
    setBusy((prev) => ({ ...prev, [item.id]: 'grading' }))
    setError('')
    try {
      const payload = questions.map((question) => ({ questionId: question.id, answer: answers[question.id] ?? '' }))
      const res = await submitExamVariants(item.id, payload)
      setResults(res.results)
      setScore({ score: res.score, totalPoints: res.totalPoints, accuracy: res.accuracy })
      setToast(`举一反三练习完成：${res.score}/${res.totalPoints}（${res.accuracy}%）`)
    } catch (caught) {
      setError((caught as Error).message || '提交失败')
    } finally {
      setBusy((prev) => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })
    }
  }

  const handleDelete = async (item: ExamItem) => {
    if (!window.confirm('确定删除这道真题吗？（原题图片保留在本地数据目录）')) return
    await deleteExamItem(item.id).catch(() => {})
    setActivePractice((current) => (current === item.id ? null : current))
    load()
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h2 className="page-title">真题分析区</h2>
          <p className="page-sub">
            上传真题图片 → AI 提取题目文字（可核对/修改）→ AI 剖析考点与思路 → 举一反三：生成 3 道同类型题并作答
          </p>
        </div>
      </div>

      {error ? <div className="alert alert-error" style={{ marginBottom: 14 }}>{error}</div> : null}
      {toast ? <div className="alert alert-info" style={{ marginBottom: 14 }}>{toast}</div> : null}

      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <h3 className="card-title">上传真题图片</h3>
        <p className="page-sub" style={{ marginTop: 0 }}>
          支持拍照 / 截图（jpg、png、webp，≤10MB）。AI 只提取图片中实际可见的文字，<b>不会编造答案</b>；图片里没有答案/解析时对应字段会留空。
          <br />
          提示：<b>图片里能看到几道题，就识别几道</b>——一页题很多时请分张上传或裁剪出题目区域；识别后的题目会直接显示成<b>渲染好的公式（和原图一致）</b>，需要改文字时点「编辑识别文字」。
        </p>
        <input ref={fileRef} type="file" accept="image/*" onChange={onFile} style={{ display: 'none' }} />
        <div className="exam-upload">
          <button className="btn" onClick={() => fileRef.current?.click()} disabled={uploading}>
            选择图片
          </button>
          <button className="btn btn-primary" onClick={handleExtract} disabled={!preview || uploading}>
            {uploading ? 'AI 正在识别图片中的题目…' : '上传并识别题目'}
          </button>
          {preview ? (
            <button className="btn" onClick={() => setPreview('')} disabled={uploading}>
              清除
            </button>
          ) : null}
          {preview ? <img src={preview} alt="真题预览" className="exam-preview" /> : null}
        </div>
        {uploading ? (
          <div className="loading-line" style={{ marginTop: 10 }}>
            <span className="spinner" /> 正在识别：题干、选项、公式与知识点…（约 1–5 秒）
          </div>
        ) : null}
      </div>

      {loading ? (
        <div className="loading-line">
          <span className="spinner" /> 加载中…
        </div>
      ) : items.length === 0 ? (
        <div className="card card-pad">
          <div className="empty">
            <strong>还没有真题</strong>
            上传一张真题图片，AI 会提取题目文字；你核对确认后，可以剖析考点，并生成同类型的变式题「举一反三」。
          </div>
        </div>
      ) : (
        items.map((item) => {
          const edit = edits[item.id] ?? toEdit(item)
          const variantPaper = buildVariantPaper(item)
          const itemBusy = busy[item.id]
          return (
            <div className="card card-pad exam-card" key={item.id} style={{ marginBottom: 16 }}>
              <div className="tags" style={{ alignItems: 'center' }}>
                <span className="chip chip-brand">真题</span>
                <span className="chip">{TYPE_LABELS[item.type] ?? item.type}</span>
                <span className="chip">{DIFFICULTY_LABELS[item.difficulty] ?? item.difficulty}</span>
                {(item.knowledgePoints ?? []).map((point) => (
                  <span className="chip" key={point}>
                    {point}
                  </span>
                ))}
                <span className="spacer" />
                <a href={item.imageUrl} target="_blank" rel="noreferrer" title="查看原题图片">
                  <img src={item.imageUrl} alt="原题图片" className="exam-thumb" />
                </a>
              </div>

              <div className="exam-doc">
                <label className="exam-label">题目文字（识别结果 · 公式已渲染，读起来和原图一样）</label>
                {editing[item.id] ? (
                  <>
                    <div className="exam-label" style={{ marginTop: 0 }}>
                      编辑识别原文（公式用 LaTeX 写在 $...$ 里；保存后自动按公式渲染）
                    </div>
                    <textarea
                      className="answer-input"
                      rows={3}
                      value={edit.stem}
                      onChange={(event) => editField(item.id, 'stem', event.target.value)}
                    />
                  </>
                ) : (
                  <div className="exam-render">
                    <div className="q-stem" style={{ marginTop: 0 }}>
                      <RichText text={item.stem || '（题干为空）'} />
                    </div>
                    {item.options?.length ? (
                      <div className="options" style={{ marginTop: 6 }}>
                        {item.options.map((option) => (
                          <div className="option" key={option.key}>
                            <span className="option-key">{option.key}</span>
                            <span>
                              <RichText text={option.text} />
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )}
                <div className="exam-row">
                  <div>
                    <label className="exam-label">知识点（顿号 / 逗号分隔）</label>
                    <input
                      className="answer-input"
                      value={edit.knowledgePoints}
                      placeholder="如：函数极限、函数的连续性"
                      onChange={(event) => editField(item.id, 'knowledgePoints', event.target.value)}
                    />
                  </div>
                  <div>
                    <label className="exam-label">参考答案（图片里没有可留空）</label>
                    <input
                      className="answer-input"
                      value={edit.answer}
                      placeholder="可留空；举一反三不依赖它"
                      onChange={(event) => editField(item.id, 'answer', event.target.value)}
                    />
                  </div>
                </div>
                <label className="exam-label">解析（可留空）</label>
                <textarea
                  className="answer-input"
                  rows={2}
                  value={edit.explanation}
                  placeholder="可选：补充原题解析"
                  onChange={(event) => editField(item.id, 'explanation', event.target.value)}
                />
                <div className="exam-actions">
                  <button
                    className="btn"
                    onClick={() => setEditing((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                  >
                    {editing[item.id] ? '收起编辑' : '编辑识别文字'}
                  </button>
                  {editing[item.id] ? (
                    <button className="btn" onClick={() => handleSave(item)} disabled={Boolean(itemBusy)}>
                      {itemBusy === 'saving' ? '保存中…' : '保存修改'}
                    </button>
                  ) : null}
                  <button className="btn" onClick={() => handleAnalyze(item)} disabled={Boolean(itemBusy) || uploading}>
                    {itemBusy === 'analyzing' ? 'AI 正在剖析…' : item.analysis ? '重新剖析' : 'AI 剖析这道题'}
                  </button>
                  <button className="btn btn-primary" onClick={() => handleVariants(item)} disabled={Boolean(itemBusy) || uploading}>
                    {itemBusy === 'variants'
                      ? 'AI 正在生成同类型题…'
                      : item.variants
                        ? '重新生成同类型题'
                        : '举一反三：生成 3 道同类型题'}
                  </button>
                  <button className="btn btn-ghost" onClick={() => handleDelete(item)} disabled={Boolean(itemBusy)}>
                    删除
                  </button>
                </div>
              </div>

              {item.analysis ? (
                <div className="exam-analysis">
                  <h4 className="exam-h4">真题剖析</h4>
                  <div className="tags">
                    {item.analysis.examPoints.map((point) => (
                      <span className="chip chip-brand" key={point}>
                        {point}
                      </span>
                    ))}
                    {item.analysis.ability ? <span className="chip">能力：{item.analysis.ability}</span> : null}
                    <span className="chip">难度：{DIFFICULTY_LABELS[item.analysis.difficulty] ?? item.analysis.difficulty}</span>
                  </div>
                  <div className="exam-cols">
                    <div>
                      <div className="exam-label">解题思路</div>
                      <ol className="exam-list">
                        {item.analysis.thinkingSteps.map((step, index) => (
                          <li key={index}>
                            <RichText text={step} />
                          </li>
                        ))}
                      </ol>
                    </div>
                    <div>
                      <div className="exam-label">常见错误</div>
                      <ul className="exam-list">
                        {item.analysis.commonMistakes.map((step, index) => (
                          <li key={index}>
                            <RichText text={step} />
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="exam-label">可以怎样举一反三</div>
                      <ul className="exam-list">
                        {item.analysis.variantDirections.map((step, index) => (
                          <li key={index}>
                            <RichText text={step} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              ) : null}

              {item.variants && variantPaper ? (
                <div className="exam-analysis">
                  <h4 className="exam-h4">
                    同类型题（举一反三）
                    <span className={`chip ${item.variants.reviewPassed ? 'chip-success' : 'chip-warn'}`} style={{ marginLeft: 8 }}>
                      {item.variants.questions.length} 道 · 满分 {item.variants.totalPoints} ·{' '}
                      {item.variants.reviewPassed ? 'AI 审题通过' : 'AI 审题待复核'}
                    </span>
                  </h4>
                  {activePractice === item.id ? (
                    <>
                      {score ? (
                        <div className="alert alert-info" style={{ marginBottom: 10 }}>
                          得分 <b>{score.score}</b> / {score.totalPoints}（{score.accuracy}%）
                        </div>
                      ) : null}
                      <PaperRenderer
                        paper={variantPaper}
                        mode={results ? 'review' : 'answer'}
                        answers={answers}
                        onChange={(questionId, value) => setAnswers((prev) => ({ ...prev, [questionId]: value }))}
                        results={results ?? []}
                        revealAnswers={Boolean(results)}
                      />
                      {!results ? (
                        <div style={{ marginTop: 12, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                          <button
                            className="btn btn-primary btn-lg"
                            onClick={() => handleVariantSubmit(item)}
                            disabled={itemBusy === 'grading'}
                          >
                            {itemBusy === 'grading' ? '批改中…' : '提交并判分'}
                          </button>
                          <button
                            className="btn"
                            onClick={() => {
                              setActivePractice(null)
                              setResults(null)
                              setAnswers({})
                              setScore(null)
                            }}
                          >
                            收起
                          </button>
                        </div>
                      ) : (
                        <div style={{ marginTop: 12, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                          <button
                            className="btn"
                            onClick={() => {
                              setResults(null)
                              setAnswers({})
                              setScore(null)
                            }}
                          >
                            再做一遍
                          </button>
                          <button
                            className="btn btn-primary"
                            onClick={() => {
                              setActivePractice(null)
                              setResults(null)
                              setAnswers({})
                              setScore(null)
                            }}
                          >
                            结束练习
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        setActivePractice(item.id)
                        setAnswers({})
                        setResults(null)
                        setScore(null)
                      }}
                    >
                      开始做这 3 道同类型题 →
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          )
        })
      )}
    </>
  )
}
