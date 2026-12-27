'use client'

import React from 'react'

interface ErrorBoundaryProps {
  children: React.ReactNode
  resetKey?: string | number
  onReset?: () => void
}

interface ErrorBoundaryState {
  hasError: boolean
  message: string
}

function sanitizeRenderError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const firstLine = raw.split(/\r?\n/)[0]?.trim() || ''
  if (!firstLine || /\bat\s+\S+\s*\(/.test(firstLine)) {
    return 'An unexpected error occurred while rendering this section.'
  }
  return firstLine.length > 220 ? firstLine.slice(0, 217) + '...' : firstLine
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = { hasError: false, message: '' }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: sanitizeRenderError(error),
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, message: '' })
    }
  }

  componentDidCatch(_error: Error, _info: React.ErrorInfo) {
    // Intentionally omit stack trace exposure in UI.
  }

  private handleReloadView = () => {
    this.setState({ hasError: false, message: '' })
    this.props.onReset?.()
  }

  private handleReloadPage = () => {
    if (typeof window !== 'undefined') {
      window.location.reload()
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <section
          role="alert"
          style={{
            backgroundColor: '#0B1630',
            border: '1px solid rgba(248, 113, 113, 0.32)',
            borderRadius: 16,
            padding: 24,
            color: '#F8FAFC',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            margin: '16px 0',
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: '#FCA5A5', textTransform: 'uppercase' }}>
            SECTION RECOVERY
          </div>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#F8FAFC' }}>
            Something went wrong in this section
          </h2>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: '#94A3B8' }}>
            {this.state.message}
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
            <button
              type="button"
              onClick={this.handleReloadView}
              style={{
                backgroundColor: '#2563EB',
                color: '#FFFFFF',
                border: '1px solid rgba(59, 130, 246, 0.6)',
                borderRadius: 10,
                padding: '9px 16px',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Reload View
            </button>
            <button
              type="button"
              onClick={this.handleReloadPage}
              style={{
                backgroundColor: 'rgba(148, 163, 184, 0.12)',
                color: '#CBD5E1',
                border: '1px solid rgba(148, 163, 184, 0.24)',
                borderRadius: 10,
                padding: '9px 16px',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Reload Page
            </button>
          </div>
        </section>
      )
    }

    return this.props.children
  }
}
