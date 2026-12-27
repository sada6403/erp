'use client'

import type { CSSProperties } from 'react'

type BadgeTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

const TONE_MAP: Record<BadgeTone, { bg: string; border: string; color: string }> = {
  success: {
    bg: 'rgba(16, 185, 129, 0.14)',
    border: 'rgba(52, 211, 153, 0.35)',
    color: '#34D399',
  },
  warning: {
    bg: 'rgba(251, 191, 36, 0.14)',
    border: 'rgba(251, 191, 36, 0.35)',
    color: '#FBBF24',
  },
  danger: {
    bg: 'rgba(248, 113, 113, 0.14)',
    border: 'rgba(248, 113, 113, 0.35)',
    color: '#FCA5A5',
  },
  info: {
    bg: 'rgba(56, 189, 248, 0.14)',
    border: 'rgba(56, 189, 248, 0.35)',
    color: '#38BDF8',
  },
  neutral: {
    bg: 'rgba(148, 163, 184, 0.12)',
    border: 'rgba(148, 163, 184, 0.25)',
    color: '#CBD5E1',
  },
}

export function inferTone(status: string | null | undefined): BadgeTone {
  const s = String(status || '').toLowerCase()
  if (
    s.includes('critical') ||
    s.includes('cancel') ||
    s.includes('fail') ||
    s.includes('reject') ||
    s.includes('overdue') ||
    s.includes('missing') ||
    s.includes('suspend') ||
    s.includes('inactive')
  ) {
    return 'danger'
  }
  if (
    s.includes('pending') ||
    s.includes('wait') ||
    s.includes('high') ||
    s.includes('call') ||
    s.includes('review') ||
    s.includes('waiv')
  ) {
    return 'warning'
  }
  if (
    s.includes('deliver') ||
    s.includes('confirm') ||
    s.includes('complet') ||
    s.includes('approv') ||
    s.includes('active') ||
    s.includes('paid') ||
    s.includes('verified') ||
    s.includes('winner') ||
    s.includes('gps ok') ||
    s.includes('vip')
  ) {
    return 'success'
  }
  if (
    s.includes('medium') ||
    s.includes('regular') ||
    s.includes('new') ||
    s.includes('agent') ||
    s.includes('staff') ||
    s.includes('customer')
  ) {
    return 'info'
  }
  return 'neutral'
}

export function StatusBadge({
  label,
  tone,
}: {
  label: string | null | undefined
  tone?: BadgeTone
}) {
  const text = label ? String(label).replace(/_/g, ' ') : '—'
  const resolved = TONE_MAP[tone || inferTone(text)]
  const style: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '3px 10px',
    borderRadius: '9999px',
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: '0.02em',
    textTransform: 'capitalize',
    whiteSpace: 'nowrap',
    background: resolved.bg,
    border: `1px solid ${resolved.border}`,
    color: resolved.color,
  }
  return <span style={style}>{text}</span>
}

export const actionButtonStyle: CSSProperties = {
  border: '1px solid var(--border-subtle)',
  background: 'rgba(255, 255, 255, 0.05)',
  color: 'var(--text-primary)',
  padding: '7px 14px',
  borderRadius: 'var(--radius-sm)',
  fontSize: 12,
  fontWeight: 600,
}

export const primaryButtonStyle: CSSProperties = {
  border: '1px solid rgba(59, 130, 246, 0.4)',
  background: 'var(--blue-600)',
  color: '#fff',
  padding: '7px 14px',
  borderRadius: 'var(--radius-sm)',
  fontSize: 12,
  fontWeight: 600,
}
