import React, { useLayoutEffect, useRef } from 'react';

// Native modal dialogs keep keyboard focus inside, restore it to the opener,
// and make the background inert for keyboard and assistive technology users.
export default function Dialog({ label, onClose, children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="workspace-dialog" aria-label={label}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === ref.current) onClose(); }}>
      {children}
    </dialog>
  );
}
