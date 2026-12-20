import express from 'express'
import fs from 'node:fs'
import path from 'node:path'
import { config, hasApiKey, ROOT } from './env.js'
import { gradeObjective, gradePaper, gradeSubjective } from './grading.js'
import {
  applyPracticeResults,
  applyVariantResult,
  buildPractice,
  ensureMistakesBackfilled,
  listMistakesOverview,
  recordMistakesFromAttempt,
  saveVariant,
} from './mistakes.js'
import { buildVariantSpec, isVariantPassed } from './variant-policy.js'
import { buildTeacherReview, canStudentAnswer, teacherStatusOf } from './teacher-policy.js'
import { runGenerationPipeline } from './pipeline.js'
import { store } from './store.js'
import { TYPE_LABELS, DIFFICULTY_LABELS } from './paper-schema.js'

const app = express()
app.use(express.json({ limit: '2mb' }))

const VALID_TYPES = Object.keys(TYPE_LABELS)
const VALID_DIFFICULTIES = Object.keys(DIFFICULTY_LABELS)

function normalizeSpec(body) {
  const subject = String(body?.subject ?? '').trim() || '通用'
  const topic = String(body?.topic ?? '').trim()
  if (!topic) throw new Error('请填写核心知识点')

  const count = Math.min(20, Math.max(3, Number(body?.count) || 8))
  const totalPoints = Math.min(200, Math.max(10, Number(body?.totalPoints) || count * 10))
  const difficulty = VALID_DIFFICULTIES.includes(body?.difficulty) ? body.difficulty : 'medium'
  const rawTypes = Array.isArray(body?.types) ? body.types : []
  const types = rawTypes.filter((type) => VALID_TYPES.includes(type))
  const extra = String(body?.extra ?? '').trim()

  return {
    subject,
    topic,
    count,
    totalPoints,
    difficulty,
    types: types.length ? types : ['single', 'fill', 'short'],
    extra,
  }
}

function sseHandler(handler) {
  return async (req, res) => {
    if (!hasApiKey()) {
      res.status(400).json({
        error: '尚未配置 API Key。请复制 .env.example 为 server/.env 并填入 DEEPSEEK_API_KEY。',
        code: 'no_api_key',
      })
      return
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders?.()

    const controller = new AbortController()
    req.on('close', () => controller.abort())

    const send = (event, data) => {
      if (res.writableEnded) return
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n')
    }, 15_000)

    try {
      await handler(req, res, send, controller.signal)
    } catch (error) {
      console.error('[sse] handler error:', error)
      send('error', { message: error?.message ?? '服务端未知错误' })
    } finally {
      clearInterval(heartbeat)
      if (!res.writableEnded) res.end()
    }
  }
}

// ── 基础信息 ────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    hasApiKey: hasApiKey(),
    model: config.model,
    baseUrl: config.baseUrl,
    types: TYPE_LABELS,
    difficulties: DIFFICULTY_LABELS,
  })
})

// ── 生成试卷（SSE 流式返回流水线每一步）──────────────────────────────
app.post(
  '/api/papers/generate',
  sseHandler(async (req, res, send, signal) => {
    const startedAt = Date.now()
    const spec = normalizeSpec(req.body)

    send('spec', spec)

    const { paper, review, trace, usage, rounds } = await runGenerationPipeline(spec, {
      emit: (event) => send('trace', event),
      signal,
    })

    const totalPoints = paper.questions.reduce((sum, question) => sum + question.points, 0)
    const saved = {
      ...paper,
      id: store.newId('paper'),
      createdAt: new Date().toISOString(),
      totalPoints,
      spec,
      review,
      pipelineTrace: trace,
      usage,
      rounds,
      elapsedMs: Date.now() - startedAt,
      // 第三道关：AI 出题 + AI 审题之后，等待教师人工审核（通过后学生才能作答）
      teacherReview: { status: 'pending', comment: '', reviewer: '', reviewedAt: null },
    }

    await store.savePaper(saved)
    send('paper', saved)
    send('done', { paperId: saved.id, totalPoints, elapsedMs: saved.elapsedMs })
  }),
)

// ── 试卷库 ──────────────────────────────────────────────────────────
app.get('/api/papers', async (req, res) => {
  res.json({ papers: await store.listPapers() })
})

app.get('/api/papers/:id', async (req, res) => {
  const paper = await store.getPaper(req.params.id)
  if (!paper) return res.status(404).json({ error: '试卷不存在' })
  res.json({ paper })
})

app.delete('/api/papers/:id', async (req, res) => {
  const removed = await store.deletePaper(req.params.id)
  res.json({ removed })
})

// ── 教师人工审核（AI 出题 + AI 审题之后的第三道关）────────────────────
app.post('/api/papers/:id/teacher-review', async (req, res) => {
  try {
    const { action, comment } = req.body ?? {}
    const review = buildTeacherReview(action, comment)
    const paper = await store.setTeacherReview(req.params.id, review)
    if (!paper) return res.status(404).json({ error: '试卷不存在' })
    res.json({ paper })
  } catch (error) {
    res.status(400).json({ error: error?.message ?? '审核失败' })
  }
})

// ── 提交作答并批改 ──────────────────────────────────────────────────
app.post('/api/attempts', async (req, res) => {
  if (!hasApiKey()) {
    return res.status(400).json({
      error: '尚未配置 API Key。请复制 .env.example 为 server/.env 并填入 DEEPSEEK_API_KEY。',
      code: 'no_api_key',
    })
  }

  const { paperId, answers, durationSec } = req.body ?? {}
  const paper = await store.getPaper(String(paperId ?? ''))
  if (!paper) return res.status(404).json({ error: '试卷不存在' })

  // 人工审核闸门：未通过教师审核的试卷，学生不能作答
  const teacherStatus = teacherStatusOf(paper)
  if (!canStudentAnswer(paper)) {
    if (teacherStatus === 'pending') {
      return res.status(409).json({
        error: '这份试卷还没有通过教师审核，请先到教师端审核后再作答。',
        code: 'teacher_pending',
      })
    }
    return res.status(409).json({
      error: `这份试卷被教师退回：${paper.teacherReview?.comment || '请重新生成一份试卷'}`,
      code: 'teacher_rejected',
    })
  }

  try {
    const graded = await gradePaper(paper, answers, { durationSec: Number(durationSec) || 0 })
    const attempt = {
      id: store.newId('attempt'),
      paperId: paper.id,
      paperTitle: paper.title,
      subject: paper.subject,
      createdAt: new Date().toISOString(),
      answers: (answers ?? []).map((item) => ({
        questionId: item.questionId,
        answer: item.answer ?? '',
      })),
      ...graded,
    }
    await store.saveAttempt(attempt)
    // 没拿满分的题进入错题本；记录失败不应影响本次作答结果
    try {
      await recordMistakesFromAttempt(paper, attempt)
    } catch (error) {
      console.error('[mistakes] record failed:', error)
    }
    res.json({ attempt })
  } catch (error) {
    console.error('[attempts] grading failed:', error)
    res.status(500).json({ error: error?.message ?? '批改失败' })
  }
})

app.get('/api/attempts', async (req, res) => {
  res.json({ attempts: await store.listAttempts() })
})

app.get('/api/attempts/:id', async (req, res) => {
  const attempt = await store.getAttempt(req.params.id)
  if (!attempt) return res.status(404).json({ error: '作答记录不存在' })
  res.json({ attempt })
})

// ── 错题本 ──────────────────────────────────────────────────────────
app.get('/api/mistakes', async (req, res) => {
  try {
    await ensureMistakesBackfilled()
    res.json(await listMistakesOverview())
  } catch (error) {
    console.error('[mistakes] overview failed:', error)
    res.status(500).json({ error: error?.message ?? '读取错题本失败' })
  }
})

app.post('/api/mistakes/practice', async (req, res) => {
  try {
    const { mode, knowledgePoint, itemId, limit } = req.body ?? {}
    const items = await buildPractice({ mode, knowledgePoint, itemId, limit })
    res.json({ items })
  } catch (error) {
    console.error('[mistakes] practice failed:', error)
    res.status(500).json({ error: error?.message ?? '准备重练失败' })
  }
})

app.post('/api/mistakes/submit', async (req, res) => {
  const answers = Array.isArray(req.body?.answers) ? req.body.answers : []
  if (answers.length === 0) return res.status(400).json({ error: '没有提交任何答案' })

  try {
    const list = await store.listMistakes()
    const byId = new Map(list.map((item) => [item.id, item]))
    const items = answers
      .map((answer) => byId.get(String(answer.itemId ?? '')))
      .filter((item) => Boolean(item) && !item.mastered)
    if (items.length === 0) return res.status(404).json({ error: '没有找到可重练的错题' })

    // 用错题快照拼一份"虚拟试卷"：题号 = 错题 id，复用现有分层批改器
    const paper = {
      title: '错题重练',
      subject: '错题本',
      questions: items.map((item) => ({ ...item.question, id: item.id })),
    }
    const answerMap = new Map(answers.map((answer) => [String(answer.itemId ?? ''), answer.answer ?? '']))

    const objective = gradeObjective(paper, answerMap)
    const subjective = await gradeSubjective(paper, answerMap, {})
    const graded = [...objective, ...subjective]
    const results = await applyPracticeResults(
      graded.map(({ questionId, ...rest }) => ({ itemId: questionId, ...rest })),
    )
    res.json({ results })
  } catch (error) {
    console.error('[mistakes] submit failed:', error)
    res.status(500).json({ error: error?.message ?? '提交重练失败' })
  }
})

// ── 错题本 · 同类题巩固（知识点验证）──────────────────────────────────
app.post('/api/mistakes/variants', async (req, res) => {
  if (!hasApiKey()) {
    return res.status(400).json({
      error: '尚未配置 API Key，无法生成同类题。原题重练仍可使用。',
      code: 'no_api_key',
    })
  }
  try {
    const { itemId, force } = req.body ?? {}
    const list = await store.listMistakes()
    const item = list.find((entry) => entry.id === String(itemId ?? ''))
    if (!item) return res.status(404).json({ error: '错题不存在' })
    if (item.mastered) return res.status(409).json({ error: '这道题已掌握，无需再做同类题' })

    if (!force && item.variant?.questions?.length) {
      return res.json({ item, cached: true, reviewPassed: item.variant.reviewPassed, rounds: item.variant.rounds ?? 1 })
    }

    const spec = buildVariantSpec(item)
    const { paper, review, rounds } = await runGenerationPipeline(spec, { emit: () => {} })
    const totalPoints = paper.questions.reduce((sum, question) => sum + question.points, 0)
    const saved = await saveVariant(item.id, {
      questions: paper.questions,
      reviewPassed: review.passed,
      rounds,
      totalPoints,
    })
    res.json({ item: saved, cached: false, reviewPassed: review.passed, rounds })
  } catch (error) {
    console.error('[mistakes] variant generation failed:', error)
    res.status(500).json({ error: error?.message ?? '同类题生成失败，请重试' })
  }
})

app.post('/api/mistakes/variants/submit', async (req, res) => {
  try {
    const { itemId, answers } = req.body ?? {}
    const list = await store.listMistakes()
    const item = list.find((entry) => entry.id === String(itemId ?? ''))
    if (!item) return res.status(404).json({ error: '错题不存在' })
    if (item.mastered) return res.status(409).json({ error: '这道题已掌握，无需再做同类题' })
    if (!item.variant?.questions?.length) return res.status(400).json({ error: '请先生成同类题' })

    const paper = {
      title: `${item.knowledgePoint} · 同类题巩固`,
      subject: item.subject,
      questions: item.variant.questions,
    }
    const answerList = Array.isArray(answers) ? answers : []
    const answerMap = new Map(answerList.map((answer) => [String(answer.questionId ?? ''), answer.answer ?? '']))

    const objective = gradeObjective(paper, answerMap)
    const subjective = await gradeSubjective(paper, answerMap, {})
    const graded = [...objective, ...subjective]
    const totalPoints = paper.questions.reduce((sum, question) => sum + question.points, 0)
    const score = Number(graded.reduce((sum, result) => sum + result.score, 0).toFixed(1))
    const accuracy = totalPoints ? Number(((score / totalPoints) * 100).toFixed(1)) : 0
    const passed = isVariantPassed(score, totalPoints)

    const updated = await applyVariantResult(item.id, { score, totalPoints, accuracy, passed })
    res.json({ passed, score, totalPoints, accuracy, results: graded, item: updated })
  } catch (error) {
    console.error('[mistakes] variant submit failed:', error)
    res.status(500).json({ error: error?.message ?? '提交同类题失败' })
  }
})

// ── 学情总览 ────────────────────────────────────────────────────────
app.get('/api/overview', async (req, res) => {
  await ensureMistakesBackfilled().catch(() => {})
  res.json(await store.overview())
})

// ── 生产模式：托管前端构建产物 ──────────────────────────────────────
if (fs.existsSync(config.distDir)) {
  app.use(express.static(config.distDir))
  app.get(/^(?!\/api).*/, (req, res) => {
    res.sendFile(path.join(config.distDir, 'index.html'))
  })
}

// ── 启动 ────────────────────────────────────────────────────────────
const server = app.listen(config.port, () => {
  const keyState = hasApiKey() ? '已配置' : '未配置（请填写 server/.env）'
  console.log('')
  console.log('  智卷 · AI 智能出卷与批改引擎')
  console.log(`  API   : http://127.0.0.1:${config.port}`)
  console.log(`  模型  : ${config.model} (${config.baseUrl})`)
  console.log(`  Key   : ${keyState}`)
  console.log(`  根目录: ${ROOT}`)
  console.log('')
})

process.on('SIGINT', () => {
  server.close(() => process.exit(0))
})
