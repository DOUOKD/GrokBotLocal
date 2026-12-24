import React from 'react';

interface Props {
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: (error && error.message) || '界面渲染出现异常'
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    try {
      console.error('[GrokBot ErrorBoundary]', error, info);
    } catch (e) {}
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#f6f7f9',
          color: '#111827',
          padding: 24,
          fontFamily: 'system-ui, -apple-system, sans-serif'
        }}
      >
        <div
          style={{
            maxWidth: 460,
            width: '100%',
            background: '#fff',
            border: '1px solid #e5e7eb',
            borderRadius: 14,
            padding: 24,
            boxShadow: '0 8px 24px rgba(15, 23, 42, 0.08)'
          }}
        >
          <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>界面遇到意外错误</h2>
          <p style={{ margin: '0 0 14px', fontSize: 13, color: '#4b5563', lineHeight: 1.5 }}>
            本地数据与正在运行的任务未受影响，你可以尝试恢复视图或刷新界面。
          </p>
          <pre
            style={{
              margin: '0 0 16px',
              padding: '10px 12px',
              background: '#fef2f2',
              border: '1px solid #fecaca',
              borderRadius: 8,
              color: '#991b1b',
              fontSize: 12,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word'
            }}
          >
            {this.state.message}
          </pre>
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                border: '1px solid #d1d5db',
                background: '#fff',
                cursor: 'pointer',
                fontSize: 13
              }}
            >
              尝试恢复
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                border: 'none',
                background: '#111827',
                color: '#fff',
                cursor: 'pointer',
                fontSize: 13
              }}
            >
              刷新界面
            </button>
          </div>
        </div>
      </div>
    );
  }
}
