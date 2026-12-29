/**
 * AgentControl — the user's side of letting an AI agent operate the simulation
 * open in this tab: the question before it is turned on, and the bar that is
 * there for as long as it is.
 *
 * The connection itself lives in lib/automationBridge.ts. The menu row (Run >
 * Turn on AI agent) reaches this component through the editorCommands
 * registry.
 *
 * The request to replace the project is asked in the bar and not in the
 * message dialog: that one focuses its confirm button, and it would come up
 * under the hands of someone typing code, whose next Enter would accept.
 *
 * What the agent sends (keys, part ids) is only ever rendered as text, and the
 * code is never stored nor logged.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import {
  automationBridge,
  type AutomationActivity,
  type AutomationEndReason,
} from '../../lib/automationBridge';
import { registerEditorCommand } from '../../lib/editorCommands';
import { showConfirmDialog, useMessageDialogStore } from '../../store/useMessageDialogStore';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import './AgentControl.css';

/** Most commands take milliseconds; what they did stays readable for a while. */
const ACTIVITY_LINGER_MS = 800;
const COPY_NOTE_MS = 2000;
const CLOCK_TICK_MS = 15_000;

/** The ends that are not a fault. */
const EXPECTED_ENDS: ReadonlySet<AutomationEndReason> = new Set(['idle', 'max_age']);
/** The ends of a session that had a code, which the user may still hold. */
const HAD_CODE: ReadonlySet<AutomationEndReason> = new Set([
  'idle',
  'max_age',
  'connection_lost',
  'too_large',
]);

interface LoadRequest {
  answer: (allowed: boolean) => void;
}

function Spinner() {
  return (
    <svg
      className="agent-bar__spinner"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}

const focusRunMenu = () => document.querySelector<HTMLElement>('[data-menu="run"]')?.focus();

/** Over plain HTTP the clipboard API is missing, and the old command does it. */
async function copyText(text: string, field: HTMLInputElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Missing or refused.
  }
  if (!field) return false;
  field.focus();
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

export const AgentControl = () => {
  const { t } = useTranslation();
  const state = useSyncExternalStore(automationBridge.subscribe, automationBridge.getState);
  const isOn = state.status === 'on';

  /** What the bar says the agent does; outlives the command a little. */
  const [activity, setActivity] = useState<AutomationActivity | null>(null);
  /** A command has come: the user has found where the code goes. */
  const [used, setUsed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [request, setRequest] = useState<LoadRequest | null>(null);
  const [copyNote, setCopyNote] = useState<'copied' | 'manual' | null>(null);

  const barRef = useRef<HTMLElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const againRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  const asking = useRef(false);
  /** The control the user pressed is going away: the next one takes the focus. */
  const moveFocus = useRef(false);

  // Leaving the editor turns it off, and takes back a question left open.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (asking.current) useMessageDialogStore.getState().close(false);
      automationBridge.disable();
    };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopTimer = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const off = automationBridge.subscribe(() => {
      const next = automationBridge.getState();
      setNow(Date.now());
      if (next.status !== 'on') {
        stopTimer();
        setActivity(null);
        setUsed(false);
      } else if (next.activity) {
        stopTimer();
        setActivity(next.activity);
        setUsed(true);
      } else {
        timer ??= setTimeout(() => {
          timer = undefined;
          setActivity(null);
        }, ACTIVITY_LINGER_MS);
      }
    });
    return () => {
      off();
      stopTimer();
    };
  }, []);

  useEffect(() => {
    if (!isOn) return;
    const id = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(id);
  }, [isOn]);

  useEffect(() => {
    if (!copyNote) return;
    const id = setTimeout(() => setCopyNote(null), COPY_NOTE_MS);
    return () => clearTimeout(id);
  }, [copyNote]);

  // After every render, since the control may take a while to appear: the code
  // comes from the server. By then the user may be typing somewhere else.
  useEffect(() => {
    if (!moveFocus.current) return;
    const target = copyRef.current ?? againRef.current;
    if (!target) return;
    moveFocus.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || barRef.current?.contains(active)) target.focus();
  });

  const confirmLoad = useCallback(
    (signal: AbortSignal) =>
      new Promise<boolean>((resolve) => {
        if (signal.aborted) {
          resolve(false);
          return;
        }
        // Without an answer in time the command is over, and nothing is replaced.
        const onAbort = () => entry.answer(false);
        const entry: LoadRequest = {
          answer: (allowed) => {
            signal.removeEventListener('abort', onAbort);
            setRequest((current) => (current === entry ? null : current));
            resolve(allowed);
          },
        };
        signal.addEventListener('abort', onAbort);
        setRequest(entry);
      }),
    [],
  );

  const turnOn = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    const confirmed = await showConfirmDialog(t('editor.agent.confirmMessage'), {
      title: t('editor.agent.confirmTitle'),
      confirmLabel: t('editor.agent.confirm'),
      cancelLabel: t('editor.agent.cancel'),
    });
    asking.current = false;
    if (!mounted.current) return;
    if (confirmed) {
      moveFocus.current = true;
      automationBridge.enable({ confirmLoad });
    } else if (againRef.current) {
      againRef.current.focus();
    } else {
      focusRunMenu();
    }
  }, [t, confirmLoad]);

  const turnOff = useCallback(() => {
    moveFocus.current = false;
    automationBridge.disable();
    focusRunMenu();
  }, []);

  useEffect(
    () =>
      registerEditorCommand('sim.agentControl', () => {
        const { status } = automationBridge.getState();
        if (status === 'on' || status === 'connecting') turnOff();
        else void turnOn();
      }),
    [turnOn, turnOff],
  );

  if (state.status === 'off') return null;

  const copy = async (code: string) => {
    const copied = await copyText(code, codeRef.current);
    // Failing that, the code stays selected for the user's own Ctrl+C.
    if (copied && document.activeElement === codeRef.current) copyRef.current?.focus();
    setCopyNote(copied ? 'copied' : 'manual');
  };
  const answer = (allowed: boolean) => {
    moveFocus.current = true;
    request?.answer(allowed);
  };

  const offButton = (
    <Button type="button" variant="secondary" size="sm" onClick={turnOff}>
      {t('editor.agent.off')}
    </Button>
  );

  let signal: ReactNode;
  let text: ReactNode;
  let controls: ReactNode;

  if (state.status === 'ended') {
    const { reason } = state;
    signal = EXPECTED_ENDS.has(reason) ? (
      <span className="agent-bar__signal">
        <span className="status-dot stopped" />
      </span>
    ) : (
      <CircleAlert size={16} className="agent-bar__alert" aria-hidden />
    );
    text = (
      <>
        <span className="agent-bar__title">{t(`editor.agent.ended.${reason}`)}</span>
        {HAD_CODE.has(reason) && (
          <span className="agent-bar__hint">{t('editor.agent.codeExpired')}</span>
        )}
      </>
    );
    controls = (
      <>
        <Button ref={againRef} type="button" size="sm" onClick={() => void turnOn()}>
          {t('editor.agent.again')}
        </Button>
        <button
          type="button"
          className="agent-bar__dismiss"
          onClick={turnOff}
          title={t('editor.agent.dismiss')}
          aria-label={t('editor.agent.dismiss')}
        >
          ×
        </button>
      </>
    );
  } else if (state.status === 'connecting') {
    signal = (
      <span className="agent-bar__signal">
        <Spinner />
      </span>
    );
    text = <span className="agent-bar__title">{t('editor.agent.connecting')}</span>;
    controls = offButton;
  } else if (request) {
    signal = <CircleAlert size={16} className="agent-bar__alert" aria-hidden />;
    text = (
      <>
        <span className="agent-bar__title">{t('editor.agent.request')}</span>
        <span className="agent-bar__detail">{t('editor.agent.requestDetail')}</span>
      </>
    );
    controls = (
      <>
        <Button type="button" variant="secondary" size="sm" onClick={() => answer(false)}>
          {t('editor.agent.refuse')}
        </Button>
        <Button type="button" size="sm" onClick={() => answer(true)}>
          {t('editor.agent.allow')}
        </Button>
      </>
    );
  } else {
    const { code } = state;
    const left = Math.min(state.idleExpiresAt, state.expiresAt) - now;
    const minutes = Math.max(1, Math.ceil(left / 60_000));
    signal = (
      <span className="agent-bar__signal">
        {activity ? <Spinner /> : <span className="status-dot running" />}
      </span>
    );
    text = (
      <>
        <span className="agent-bar__title">
          {activity
            ? t(`editor.agent.doing.${activity.kind}`, { detail: activity.detail ?? '' })
            : t('editor.agent.on')}
        </span>
        {!used && <span className="agent-bar__hint">{t('editor.agent.paste')}</span>}
      </>
    );
    controls = (
      <>
        <span className="agent-bar__time" title={t('editor.agent.validHint')}>
          {t('editor.agent.validFor', { minutes })}
        </span>
        <Input
          ref={codeRef}
          readOnly
          value={code}
          aria-label={t('editor.agent.code')}
          autoComplete="off"
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
        />
        <Button
          ref={copyRef}
          type="button"
          size="sm"
          className="agent-bar__copy"
          onClick={() => void copy(code)}
        >
          {copyNote === 'copied'
            ? t('editor.agent.copied')
            : copyNote === 'manual'
              ? t('editor.agent.copyManually')
              : t('editor.agent.copy')}
        </Button>
        {offButton}
      </>
    );
  }

  const isRequest = isOn && request !== null;
  return (
    <section
      ref={barRef}
      className={`agent-bar${isRequest ? ' agent-bar--request' : ''}`}
      aria-label={t('editor.agent.region')}
    >
      {signal}
      <div className="agent-bar__text" role={isRequest ? 'alert' : 'status'}>
        {text}
      </div>
      {controls}
    </section>
  );
};
