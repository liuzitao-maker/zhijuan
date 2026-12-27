import { useEffect, useState } from 'react'
import { NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { getHealth, type Health } from './lib/api'
import Home from './pages/Home'
import Generate from './pages/Generate'
import Library from './pages/Library'
import Mistakes from './pages/Mistakes'
import Exam from './pages/Exam'
import PaperDetail from './pages/PaperDetail'
import Report from './pages/Report'
import Teacher from './pages/Teacher'

export type Role = 'student' | 'teacher'

const ROLE_KEY = 'zhijuan:role'

const STUDENT_NAV = [
  { to: '/', label: '工作台', end: true },
  { to: '/generate', label: '新建试卷' },
  { to: '/library', label: '试卷库' },
  { to: '/mistakes', label: '错题本' },
  { to: '/exam', label: '真题分析区' },
]

const TEACHER_NAV = [
  { to: '/teacher', label: '审核台' },
  { to: '/library', label: '试卷库' },
  { to: '/exam', label: '真题分析区' },
  { to: '/', label: '工作台', end: true },
]

function readRole(): Role {
  try {
    return localStorage.getItem(ROLE_KEY) === 'teacher' ? 'teacher' : 'student'
  } catch {
    return 'student'
  }
}

export default function App() {
  const navigate = useNavigate()
  const location = useLocation()
  const [health, setHealth] = useState<Health | null>(null)
  const [role, setRole] = useState<Role>(readRole)

  // 直接进入 /teacher 路由时，视为切到教师端（侧边栏导航随之切换）
  useEffect(() => {
    if (location.pathname === '/teacher' && role !== 'teacher') setRole('teacher')
  }, [location.pathname, role])

  useEffect(() => {
    getHealth()
      .then(setHealth)
      .catch(() => setHealth(null))
  }, [])

  const switchRole = (next: Role) => {
    setRole(next)
    try {
      localStorage.setItem(ROLE_KEY, next)
    } catch {
      /* 隐私模式下 localStorage 可能不可用，忽略即可 */
    }
    navigate(next === 'teacher' ? '/teacher' : '/')
  }

  const nav = role === 'teacher' ? TEACHER_NAV : STUDENT_NAV

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">卷</div>
          <div className="brand-text">
            <strong>智卷</strong>
            <span>AI Exam Engine</span>
          </div>
        </div>

        {/* 两端切换：学生端 / 教师端（演示环境，无真实登录） */}
        <div className="role-switch" role="tablist" aria-label="切换使用端">
          <button
            type="button"
            className={`role-btn${role === 'student' ? ' active' : ''}`}
            onClick={() => switchRole('student')}
          >
            学生端
          </button>
          <button
            type="button"
            className={`role-btn${role === 'teacher' ? ' active' : ''}`}
            onClick={() => switchRole('teacher')}
          >
            教师端
          </button>
        </div>

        <nav className="nav">
          {nav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
            >
              <span className="nav-dot" />
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div>
            模型 <b>{health?.model ?? '连接中…'}</b>
          </div>
          <div>
            状态{' '}
            <b style={{ color: health?.hasApiKey ? '#0f9d6e' : '#d83a3a' }}>
              {health ? (health.hasApiKey ? 'Key 已配置' : 'Key 未配置') : '—'}
            </b>
          </div>
          <div style={{ marginTop: 6 }}>
            {role === 'teacher' ? '演示环境：教师端无登录鉴权' : '出题 → 独立审题 → 教师人工审核'}
          </div>
        </div>
      </aside>

      <main className="main">
        <div className="main-inner">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/generate" element={<Generate />} />
            <Route path="/library" element={<Library />} />
            <Route path="/mistakes" element={<Mistakes />} />
            <Route path="/exam" element={<Exam />} />
            <Route path="/teacher" element={<Teacher />} />
            <Route path="/papers/:id" element={<PaperDetail />} />
            <Route path="/reports/:id" element={<Report />} />
          </Routes>
        </div>
      </main>
    </div>
  )
}
