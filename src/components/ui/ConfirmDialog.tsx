'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

interface Props {
    title: string;
    children: React.ReactNode;
    confirmLabel: string;
    /** Throw to keep the dialog open and show the error's message. */
    onConfirm: () => Promise<void>;
    onClose: () => void;
}

/** Asks before something that cannot be undone. */
export default function ConfirmDialog({ title, children, confirmLabel, onConfirm, onClose }: Props) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const dialogRef = useRef<HTMLDialogElement>(null);
    const id = useId();

    // A native modal dialog keeps keyboard focus inside and gives it back on closing
    useEffect(() => {
        const dialog = dialogRef.current;
        dialog?.showModal();
        return () => dialog?.close();
    }, []);

    const confirm = async () => {
        setBusy(true);
        setError('');
        try {
            await onConfirm();
        } catch (err) {
            setError(err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.');
            setBusy(false);
        }
    };

    return (
        <dialog ref={dialogRef} role="alertdialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}
            onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}
            onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget && !busy) onClose(); }}
            className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl p-0 backdrop:bg-black/70"
            style={{ background: '#101014', border: '1px solid var(--border-strong)', color: 'var(--text-primary)' }}>
            <div className="p-6">
                <h2 id={`${id}-title`} className="text-base font-semibold mb-2 break-words">{title}</h2>
                <div id={`${id}-text`} className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{children}</div>
                {error && <p role="alert" className="mt-4 text-sm" style={{ color: '#fca5a5' }}>{error}</p>}
                <div className="flex justify-end gap-2 mt-6">
                    <button onClick={onClose} disabled={busy} autoFocus
                        className="px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-50 hover:bg-white/5"
                        style={{ border: '1px solid var(--border-strong)' }}>Cancel</button>
                    <button onClick={confirm} disabled={busy}
                        className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-60 hover:brightness-110"
                        style={{ background: '#c92a3a' }}>
                        {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{confirmLabel}
                    </button>
                </div>
            </div>
        </dialog>
    );
}
