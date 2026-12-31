import { createContext, useContext, useEffect, useRef, useState } from 'react';

export const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

export function Dialog({ title, onClose, children, wide }) {
  const ref = useRef();
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} aria-labelledby="dialog-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2 id="dialog-title">{title}</h2>
      {children}
    </dialog>
  );
}

/** Formulaire modal : garde la saisie et affiche l'erreur sur place si l'envoi échoue. */
export function FormDialog({ title, submit, onSubmit, onClose, children, danger, disabled, wide }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(null);
  const send = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await onSubmit(); onClose(); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <Dialog title={title} onClose={onClose} wide={wide}>
      <form onSubmit={send}>
        {children}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>Annuler</button>
          <button className={danger ? 'danger solid' : 'primary'} disabled={busy || disabled}>{submit}</button>
        </div>
      </form>
    </Dialog>
  );
}

export function Field({ label, hint, children }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export function Empty({ title, children }) {
  return <div className="empty"><h2>{title}</h2>{children}</div>;
}
