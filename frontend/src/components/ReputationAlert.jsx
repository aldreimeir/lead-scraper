// The spam-rate warning pop-up. It shows on any page (the Reputation page shows it inline instead)
// when Google's spam rate is closing in on 0.1%, or the app's own early signs are up: a reply calling
// an email spam, or a jump in opt-outs. Dismissing it hides that warning until something changes.
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { post } from '../api.js';
import { Button, Modal, Status } from './ui.jsx';

export default function ReputationAlert({ alert, onDone }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [hidden, setHidden] = useState(null);
  if (!alert || hidden === alert.key || pathname.startsWith('/reputation')) return null;
  const dismiss = async () => {
    setHidden(alert.key);
    await post('/reputation/alert/dismiss', { key: alert.key }).catch(() => {});
    onDone?.();
  };
  const open = async () => {
    await dismiss();
    navigate('/reputation');
  };
  const state = alert.paused
    ? { tone: 'err', text: 'Sending is paused' }
    : alert.careful ? { tone: 'warn', text: 'Careful mode is on' } : { tone: 'warn', text: 'Worth a look' };
  return (
    <Modal
      open
      onClose={dismiss}
      title={alert.title}
      subtitle={alert.sender ? `Spam-rate warning for ${alert.sender}` : 'Spam-rate warning'}
      footer={(
        <>
          <Button onClick={dismiss}>Dismiss</Button>
          <Button variant="primary" onClick={open}>Open Reputation</Button>
        </>
      )}
    >
      <Status tone={state.tone}>{state.text}</Status>
      <p className="mt-3 text-[13.5px] leading-relaxed text-cream-300">{alert.message}</p>
    </Modal>
  );
}
