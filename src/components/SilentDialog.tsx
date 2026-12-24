import React, { useEffect, useState } from 'react';
import { FluidModal } from './NotionMotion';

interface ConfirmRequest {
  kind: 'confirm';
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

interface PromptRequest {
  kind: 'prompt';
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  resolve: (val: string | null) => void;
}

type DialogRequest = ConfirmRequest | PromptRequest;

type Listener = (req: DialogRequest) => void;
const listeners = new Set<Listener>();

export function silentConfirm(opts: {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (listeners.size === 0) {
      resolve(false);
      return;
    }
    const req: ConfirmRequest = {
      kind: 'confirm',
      title: opts.title || '确认操作',
      message: opts.message,
      confirmLabel: opts.confirmLabel || '确定',
      cancelLabel: opts.cancelLabel || '取消',
      danger: opts.danger,
      resolve
    };
    listeners.forEach((fn) => fn(req));
  });
}

export function silentPrompt(opts: {
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    if (listeners.size === 0) {
      resolve(null);
      return;
    }
    const req: PromptRequest = {
      kind: 'prompt',
      title: opts.title,
      message: opts.message,
      defaultValue: opts.defaultValue || '',
      placeholder: opts.placeholder || '',
      confirmLabel: opts.confirmLabel || '确定',
      cancelLabel: opts.cancelLabel || '取消',
      resolve
    };
    listeners.forEach((fn) => fn(req));
  });
}

export function SilentDialogHost() {
  const [req, setReq] = useState<DialogRequest | null>(null);
  const [inputVal, setInputVal] = useState('');

  useEffect(() => {
    const onReq: Listener = (next) => {
      setInputVal(next.kind === 'prompt' ? next.defaultValue || '' : '');
      setReq(next);
    };
    listeners.add(onReq);
    return () => {
      listeners.delete(onReq);
    };
  }, []);

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (req.kind === 'confirm') req.resolve(false);
        else req.resolve(null);
        setReq(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [req]);

  const closeCancel = () => {
    if (!req) return;
    if (req.kind === 'confirm') req.resolve(false);
    else req.resolve(null);
    setReq(null);
  };

  const accept = () => {
    if (!req) return;
    if (req.kind === 'confirm') {
      req.resolve(true);
    } else {
      const trimmed = inputVal.trim();
      req.resolve(trimmed || null);
    }
    setReq(null);
  };

  return (
    <FluidModal open={Boolean(req)}>
      {req ? (
        <div
          className="overlay silent-dialog-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeCancel();
          }}
        >
          <div className="modal small silent-dialog-modal" role="dialog" aria-modal="true">
            <div className="modal-head">
              <h3>{req.title}</h3>
              <button type="button" className="icon-btn small" onClick={closeCancel} aria-label="关闭">
                ×
              </button>
            </div>
            <div className="modal-body">
              {req.message ? <p className="silent-dialog-msg">{req.message}</p> : null}
              {req.kind === 'prompt' ? (
                <div className="field" style={{ marginTop: 8, marginBottom: 4 }}>
                  <input
                    autoFocus
                    value={inputVal}
                    placeholder={req.placeholder}
                    onChange={(e) => setInputVal(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        accept();
                      }
                    }}
                  />
                </div>
              ) : null}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn-ghost" onClick={closeCancel}>
                {req.cancelLabel}
              </button>
              <button
                type="button"
                className={req.kind === 'confirm' && req.danger ? 'btn danger' : 'btn-primary'}
                onClick={accept}
              >
                {req.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </FluidModal>
  );
}
