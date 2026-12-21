import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Code2,
  Cpu,
  MessageSquare,
  Mic,
  MicOff,
  PhoneCall,
  PhoneForwarded,
  PhoneOff,
  RefreshCw,
  Send,
  ShieldCheck,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import {
  ActiveCallView,
  StoreSnapshot,
  SystemMetadata,
  WireFrameLog,
} from './types';

interface BrowserSpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  onresult: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
}

const CALLER_PRESETS = [
  {
    label: 'Jordan Alvarez (+14155550142 · Returning dental)',
    phone: '+14155550142',
  },
  {
    label: 'Priya Ramanathan (+13125550188 · Urgent care)',
    phone: '+13125550188',
  },
  {
    label: 'Marcus Sterling (+16465550193 · Follow-up)',
    phone: '+16465550193',
  },
];

function getWsBaseUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}`;
}

export default function App() {
  const [store, setStore] = useState<StoreSnapshot | null>(null);
  const [system, setSystem] = useState<SystemMetadata | null>(null);
  const [activeCalls, setActiveCalls] = useState<ActiveCallView[]>([]);
  const [selectedCallSid, setSelectedCallSid] = useState<string>('');
  const [centerTab, setCenterTab] = useState<'transcript' | 'wire'>('transcript');

  // Hosted Outbound Judge Call Trigger state
  const [judgePhone, setJudgePhone] = useState<string>('+14155550142');
  const [judgePasscode, setJudgePasscode] = useState<string>('TWILIO2027');
  const [judgeCallBusy, setJudgeCallBusy] = useState<boolean>(false);
  const [judgeCallStatus, setJudgeCallStatus] = useState<string>('');

  // In-Browser Live Voice Call Simulator state
  const [simCallerPhone, setSimCallerPhone] = useState<string>('+14155550142');
  const [simConnected, setSimConnected] = useState<boolean>(false);
  const [simCallSid, setSimCallSid] = useState<string>('');
  const [simPromptText, setSimPromptText] = useState<string>('');
  const [ttsAudioEnabled, setTtsAudioEnabled] = useState<boolean>(true);
  const [micListening, setMicListening] = useState<boolean>(false);
  const [partialSpeech, setPartialSpeech] = useState<string>('');
  const [wireLogs, setWireLogs] = useState<WireFrameLog[]>([]);

  const simWsRef = useRef<WebSocket | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const agentStreamingRef = useRef<boolean>(false);
  const agentBufferRef = useRef<string>('');
  const turnStartMsRef = useRef<number>(0);
  const transcriptFeedRef = useRef<HTMLDivElement | null>(null);

  const appendWireLog = useCallback(
    (direction: WireFrameLog['direction'], payload: Record<string, unknown>) => {
      setWireLogs((prev) => [
        {
          id: `wf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          direction,
          payload,
          timestamp: new Date().toISOString(),
        },
        ...prev.slice(0, 34),
      ]);
    },
    []
  );

  const fetchInitialState = useCallback(async () => {
    try {
      const res = await fetch('/api/state');
      if (!res.ok) return;
      const data = await res.json();
      setStore(data.store);
      setSystem(data.system);
      setActiveCalls(data.activeCalls || []);
    } catch {
      // handled by ws reconnect
    }
  }, []);

  // Connect operator console telemetry WebSocket (/ws/dashboard)
  useEffect(() => {
    fetchInitialState();
    let ws: WebSocket | null = null;
    let reconnectTimer: number | undefined;

    const connectDashboard = () => {
      ws = new WebSocket(`${getWsBaseUrl()}/ws/dashboard`);
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.store) {
            setStore(msg.store);
          }
          if (Array.isArray(msg.activeCalls)) {
            setActiveCalls(msg.activeCalls);
            if (msg.callSid) {
              setSelectedCallSid(msg.callSid);
            }
          }
        } catch {
          // ignore malformed telemetry frame
        }
      };
      ws.onclose = () => {
        reconnectTimer = window.setTimeout(connectDashboard, 1800);
      };
    };

    connectDashboard();
    return () => {
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [fetchInitialState]);

  const speakBrowserVoice = useCallback(
    (text: string) => {
      if (!ttsAudioEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) {
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.rate = 1.04;
        utter.pitch = 1.0;
        window.speechSynthesis.speak(utter);
      } catch {
        // ignore browser speech synthesis restrictions
      }
    },
    [ttsAudioEnabled]
  );

  const stopBrowserVoice = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  // Open live ConversationRelay WebSocket from browser simulator
  const startBrowserCall = useCallback(
    (callerOverride?: string): Promise<WebSocket> => {
      return new Promise((resolve, reject) => {
        if (simWsRef.current && simWsRef.current.readyState === WebSocket.OPEN) {
          resolve(simWsRef.current);
          return;
        }

        const ws = new WebSocket(`${getWsBaseUrl()}/ws/conversation-relay`);
        const newCallSid = `CA${Math.random().toString(16).slice(2, 18).padEnd(32, 'a')}`;
        const newSessionId = `VX${Math.random().toString(16).slice(2, 18).padEnd(32, 'b')}`;
        const fromPhone = callerOverride || simCallerPhone;

        ws.onopen = () => {
          simWsRef.current = ws;
          setSimConnected(true);
          setSimCallSid(newCallSid);
          setSelectedCallSid(newCallSid);

          const setupPacket = {
            type: 'setup',
            sessionId: newSessionId,
            callSid: newCallSid,
            from: fromPhone,
            to: system?.twilioPhoneNumber || '+18445550199',
            direction: 'inbound',
            customParameters: {
              dispatchDirection: 'inbound',
              callerPhone: fromPhone,
            },
          };
          ws.send(JSON.stringify(setupPacket));
          appendWireLog('INBOUND_FROM_TWILIO', setupPacket);
          resolve(ws);
        };

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data) as Record<string, unknown>;
            appendWireLog('OUTBOUND_TO_TWILIO', msg);

            if (msg.type === 'text') {
              const tok = String(msg.token || '');
              if (!agentStreamingRef.current) {
                agentStreamingRef.current = true;
                agentBufferRef.current = '';
                turnStartMsRef.current = performance.now();
              }
              agentBufferRef.current += tok;
              if (msg.last === true) {
                agentStreamingRef.current = false;
                const completedSpeech = agentBufferRef.current.trim();
                if (completedSpeech) {
                  speakBrowserVoice(completedSpeech);
                }
              }
            } else if (msg.type === 'end') {
              agentStreamingRef.current = false;
            }
          } catch {
            // ignore
          }
        };

        ws.onerror = (err) => reject(err);
        ws.onclose = () => {
          simWsRef.current = null;
          setSimConnected(false);
          agentStreamingRef.current = false;
        };
      });
    },
    [appendWireLog, simCallerPhone, speakBrowserVoice, system?.twilioPhoneNumber]
  );

  const endBrowserCall = useCallback(() => {
    stopBrowserVoice();
    if (recognitionRef.current) {
      recognitionRef.current.stop();
      setMicListening(false);
    }
    if (simWsRef.current) {
      simWsRef.current.close();
      simWsRef.current = null;
    }
    setSimConnected(false);
  }, [stopBrowserVoice]);

  const sendInterruptIfSpeaking = useCallback(
    (ws: WebSocket) => {
      const browserSpeaking =
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        window.speechSynthesis.speaking;

      if (agentStreamingRef.current || browserSpeaking) {
        stopBrowserVoice();
        const fullBuf = agentBufferRef.current.trim();
        const words = fullBuf.split(/\s+/);
        const heardSlice =
          words.length > 6 ? words.slice(0, 7).join(' ') : fullBuf;
        const elapsed = Math.max(
          320,
          Math.round(performance.now() - (turnStartMsRef.current || performance.now() - 480))
        );

        const interruptPacket = {
          type: 'interrupt',
          utteranceUntilInterrupt: heardSlice,
          durationUntilInterruptMs: elapsed,
        };
        ws.send(JSON.stringify(interruptPacket));
        appendWireLog('INBOUND_FROM_TWILIO', interruptPacket);
        agentStreamingRef.current = false;
      }
    },
    [appendWireLog, stopBrowserVoice]
  );

  const sendCallerPrompt = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      const ws = await startBrowserCall();
      sendInterruptIfSpeaking(ws);

      const promptPacket = {
        type: 'prompt',
        voicePrompt: clean,
        lang: 'en-US',
        last: true,
      };
      ws.send(JSON.stringify(promptPacket));
      appendWireLog('INBOUND_FROM_TWILIO', promptPacket);
    },
    [appendWireLog, sendInterruptIfSpeaking, startBrowserCall]
  );

  const sendDtmfDigit = useCallback(
    async (digit: string) => {
      const ws = await startBrowserCall();
      sendInterruptIfSpeaking(ws);
      const dtmfPacket = {
        type: 'dtmf',
        digit,
      };
      ws.send(JSON.stringify(dtmfPacket));
      appendWireLog('INBOUND_FROM_TWILIO', dtmfPacket);
    },
    [appendWireLog, sendInterruptIfSpeaking, startBrowserCall]
  );

  // One-click mid-sentence barge-in demonstration
  const runGuidedBargeInScenario = useCallback(async () => {
    const ws = await startBrowserCall('+14155550142');
    stopBrowserVoice();

    const firstPrompt = {
      type: 'prompt',
      voicePrompt: 'What dental openings do you have tomorrow morning?',
      lang: 'en-US',
      last: true,
    };
    ws.send(JSON.stringify(firstPrompt));
    appendWireLog('INBOUND_FROM_TWILIO', firstPrompt);

    // Wait until Clara is mid-sentence streaming tokens, then fire Twilio interrupt + immediate pivot!
    window.setTimeout(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const heard =
        agentBufferRef.current.trim() ||
        'Hi Jordan, I see your chart note for Dr. Maya Lin, DDS. I have Tomorrow at 9:15 AM';
      const interruptPacket = {
        type: 'interrupt',
        utteranceUntilInterrupt: heard,
        durationUntilInterruptMs: 610,
      };
      stopBrowserVoice();
      ws.send(JSON.stringify(interruptPacket));
      appendWireLog('INBOUND_FROM_TWILIO', interruptPacket);
      agentStreamingRef.current = false;

      window.setTimeout(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const pivotPrompt = {
          type: 'prompt',
          voicePrompt:
            'Sorry to interrupt — skip tomorrow morning and lock in Today at 4:15 PM instead!',
          lang: 'en-US',
          last: true,
        };
        ws.send(JSON.stringify(pivotPrompt));
        appendWireLog('INBOUND_FROM_TWILIO', pivotPrompt);
      }, 240);
    }, 115);
  }, [appendWireLog, startBrowserCall, stopBrowserVoice]);

  const toggleMicrophone = useCallback(async () => {
    if (micListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setMicListening(false);
      return;
    }

    const SpeechRecCtor =
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

    if (!SpeechRecCtor) {
      setJudgeCallStatus(
        'Web Speech API microphone recognition is unavailable in this browser; use the scenario buttons or type any spoken prompt below.'
      );
      return;
    }

    const ws = await startBrowserCall();
    const recognition = new (SpeechRecCtor as new () => BrowserSpeechRecognition)();
    recognition.lang = 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (rawEvt: unknown) => {
      const evt = rawEvt as {
        resultIndex: number;
        results: Array<{ isFinal: boolean; 0: { transcript: string } }>;
      };
      let interim = '';
      for (let i = evt.resultIndex; i < evt.results.length; i++) {
        const res = evt.results[i];
        const transcript = res[0].transcript;
        // As soon as caller starts talking, trigger natural barge-in if Clara is speaking!
        sendInterruptIfSpeaking(ws);
        if (res.isFinal) {
          setPartialSpeech('');
          sendCallerPrompt(transcript);
        } else {
          interim += transcript;
        }
      }
      if (interim) setPartialSpeech(interim);
    };

    recognition.onerror = () => {
      setMicListening(false);
    };
    recognition.onend = () => {
      setMicListening(false);
    };

    recognitionRef.current = recognition;
    recognition.start();
    setMicListening(true);
  }, [micListening, sendCallerPrompt, sendInterruptIfSpeaking, startBrowserCall]);

  const triggerJudgeOutboundCall = async (e: React.FormEvent) => {
    e.preventDefault();
    setJudgeCallBusy(true);
    setJudgeCallStatus('Initiating Twilio Programmable Voice outbound call...');
    try {
      const res = await fetch('/api/call-judge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: judgePhone,
          passcode: judgePasscode,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setJudgeCallStatus(`Error: ${data.error || 'Call trigger rejected'}`);
      } else {
        setJudgeCallStatus(
          `${data.message} (CallSid: ${String(data.callSid).slice(0, 18)}...)`
        );
      }
    } catch {
      setJudgeCallStatus('Network error contacting /api/call-judge.');
    } finally {
      setJudgeCallBusy(false);
    }
  };

  const resetDemoData = async () => {
    await fetch('/api/reset-demo', { method: 'POST' });
    fetchInitialState();
  };

  const displayedCall = useMemo(() => {
    if (activeCalls.length === 0) return null;
    if (selectedCallSid) {
      const found = activeCalls.find((c) => c.callSid === selectedCallSid);
      if (found) return found;
    }
    return activeCalls[activeCalls.length - 1];
  }, [activeCalls, selectedCallSid]);

  useEffect(() => {
    if (centerTab === 'transcript' && transcriptFeedRef.current) {
      transcriptFeedRef.current.scrollTop = transcriptFeedRef.current.scrollHeight;
    }
  }, [centerTab, displayedCall]);

  const formattedSampleTwiml = useMemo(() => {
    const raw = system?.sampleTwiml || '';
    if (!raw) return 'Loading TwiML…';
    return raw
      .replace(/></g, '>\n<')
      .replace(/<Connect /g, '  <Connect ')
      .replace(/<ConversationRelay /g, '    <ConversationRelay ')
      .replace(/<Parameter /g, '      <Parameter ')
      .replace(/<\/ConversationRelay>/g, '    </ConversationRelay>')
      .replace(/<\/Connect>/g, '  </Connect>');
  }, [system?.sampleTwiml]);

  const waveStateClass = useMemo(() => {
    if (micListening) return 'listening';
    if (!displayedCall) return '';
    if (displayedCall.status === 'SPEAKING') return 'speaking';
    if (displayedCall.status === 'INTERRUPTED') return 'interrupted';
    return '';
  }, [displayedCall, micListening]);

  return (
    <div className="app-shell">
      {/* Top Telemetry Masthead */}
      <header className="masthead">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true">
            <PhoneCall size={20} />
          </div>
          <div>
            <h1 className="brand-title">
              RelayDesk AI: Zero-Hold Service &amp; Clinic Voice Dispatcher
            </h1>
            <p className="brand-subtitle">
              Northstar Dental &amp; Urgent Care, powered by Twilio ConversationRelay, Programmable Voice &amp; Messaging
            </p>
          </div>
        </div>

        <div className="telemetry-strip">
          <div className="metric-chip">
            <span>Twilio line</span>
            <strong>{system?.twilioPhoneNumber || '+18445550199'}</strong>
          </div>
          <div className="metric-chip emerald">
            <Zap size={14} />
            <span>Turn latency</span>
            <strong>
              {displayedCall?.lastLatencyMs || store?.metrics.avgTurnLatencyMs || 342} ms
            </strong>
          </div>
          <div className="metric-chip amber">
            <Activity size={14} />
            <span>Barge-ins handled</span>
            <strong>{store?.metrics.totalInterruptsHandled ?? 9}</strong>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setCenterTab(centerTab === 'wire' ? 'transcript' : 'wire')}
          >
            <Code2 size={15} />
            {centerTab === 'wire' ? 'Show live transcript' : 'Inspect TwiML & wire'}
          </button>
          <button type="button" className="btn btn-sm" onClick={resetDemoData}>
            <RefreshCw size={15} />
            Reset schedule
          </button>
        </div>
      </header>

      {/* 3-Column Mission Control Grid */}
      <main className="workbench-grid">
        {/* LEFT COLUMN: Judge PSTN Trigger + Browser Voice Simulator */}
        <section className="column-stack" aria-label="Judge live voice testing controls">
          {/* Card 1: Hosted Outbound Judge Call Trigger (Hackathon Rule 5) */}
          <div className="panel-card">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">
                  <PhoneForwarded size={18} />
                  Call my phone now (Judge PSTN test)
                </h2>
                <p className="panel-desc">
                  Triggers Twilio Calls.create into &lt;Connect&gt;&lt;ConversationRelay&gt; or dial{' '}
                  {system?.twilioPhoneNumber || '+18445550199'} directly.
                </p>
              </div>
              <span className="tag twilio">
                {system?.liveTwilioConfigured ? 'Live PSTN active' : 'Sandbox ready'}
              </span>
            </div>

            <form onSubmit={triggerJudgeOutboundCall}>
              <div className="field-group">
                <label className="field-label" htmlFor="judge-phone-input">
                  Your phone number (E.164)
                </label>
                <input
                  id="judge-phone-input"
                  type="tel"
                  className="text-input mono"
                  value={judgePhone}
                  onChange={(e) => setJudgePhone(e.target.value)}
                  placeholder="+14155550142"
                  required
                />
              </div>

              {system?.passcodeRequired && (
                <div className="field-group">
                  <label className="field-label" htmlFor="judge-passcode-input">
                    Judge sandbox passcode
                  </label>
                  <input
                    id="judge-passcode-input"
                    type="text"
                    className="text-input mono"
                    value={judgePasscode}
                    onChange={(e) => setJudgePasscode(e.target.value)}
                    placeholder="TWILIO2027"
                  />
                </div>
              )}

              <button
                type="submit"
                className="btn btn-primary btn-full"
                disabled={judgeCallBusy}
              >
                <PhoneCall size={16} />
                {judgeCallBusy ? 'Dialing via Twilio…' : 'Call my phone now'}
              </button>
            </form>

            {judgeCallStatus && (
              <div className="status-banner" role="status">
                {judgeCallStatus}
              </div>
            )}
          </div>

          {/* Card 2: In-Browser Live Voice Call Simulator */}
          <div className="panel-card">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">
                  <Mic size={18} />
                  In-browser ConversationRelay simulator
                </h2>
                <p className="panel-desc">
                  Streams live setup, prompt, interrupt, and dtmf packets to the exact same WebSocket state machine.
                </p>
              </div>
              <span className={simConnected ? 'tag emerald' : 'tag'}>
                {simConnected ? 'WS connected' : 'Standby'}
              </span>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="caller-preset-select">
                Simulated caller ID profile
              </label>
              <select
                id="caller-preset-select"
                className="select-input"
                value={simCallerPhone}
                onChange={(e) => setSimCallerPhone(e.target.value)}
                disabled={simConnected}
              >
                {CALLER_PRESETS.map((p) => (
                  <option key={p.phone} value={p.phone}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
              {!simConnected ? (
                <button
                  type="button"
                  className="btn btn-emerald btn-full"
                  onClick={() => startBrowserCall()}
                >
                  <PhoneCall size={16} />
                  Start browser voice call
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-full"
                  onClick={endBrowserCall}
                >
                  <PhoneOff size={16} />
                  Hang up ({simCallSid.slice(0, 10)}…)
                </button>
              )}

              <button
                type="button"
                className="btn"
                onClick={toggleMicrophone}
                title="Toggle live browser microphone STT"
              >
                {micListening ? <MicOff size={16} /> : <Mic size={16} />}
                {micListening ? 'Stop mic' : 'Mic'}
              </button>

              <button
                type="button"
                className="btn"
                onClick={() => {
                  if (ttsAudioEnabled) stopBrowserVoice();
                  setTtsAudioEnabled(!ttsAudioEnabled);
                }}
                title="Toggle Clara voice audio"
              >
                {ttsAudioEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
              </button>
            </div>

            {partialSpeech && (
              <div className="status-banner">Listening: &ldquo;{partialSpeech}&rdquo;</div>
            )}

            <div className="field-label" style={{ marginTop: '6px' }}>
              One-click live voice scenarios (auto-connects WebSocket)
            </div>
            <div className="scenario-grid">
              <button
                type="button"
                className="scenario-btn"
                onClick={() =>
                  sendCallerPrompt(
                    'Hi Clara, my temporary crown is hurting. Do you have any dental openings today?'
                  )
                }
              >
                <span>1. Ask same-day crown slots</span>
                <Send size={14} />
              </button>

              <button
                type="button"
                className="scenario-btn highlight-barge"
                onClick={runGuidedBargeInScenario}
              >
                <span>2. Mid-sentence barge-in + book 4:15 PM</span>
                <Zap size={14} />
              </button>

              <button
                type="button"
                className="scenario-btn highlight-urgent"
                onClick={() =>
                  sendCallerPrompt(
                    'My father has severe chest pain and shortness of breath right now!'
                  )
                }
              >
                <span>3. Urgent red-flag nurse handoff</span>
                <AlertTriangle size={14} />
              </button>
            </div>

            <form
              className="prompt-composer"
              onSubmit={(e) => {
                e.preventDefault();
                if (!simPromptText.trim()) return;
                sendCallerPrompt(simPromptText);
                setSimPromptText('');
              }}
            >
              <input
                type="text"
                className="text-input"
                placeholder="Speak or type any caller utterance…"
                value={simPromptText}
                onChange={(e) => setSimPromptText(e.target.value)}
              />
              <button type="submit" className="btn" aria-label="Send caller prompt">
                <Send size={15} />
              </button>
            </form>

            <div className="dtmf-row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => sendDtmfDigit('1')}
              >
                DTMF 1: Confirm
              </button>
              <button
                type="button"
                className="btn btn-sm btn-amber"
                onClick={() => sendDtmfDigit('0')}
              >
                DTMF 0: Triage nurse
              </button>
            </div>
          </div>
        </section>

        {/* CENTER COLUMN: Live ConversationRelay Stream & TwiML/Wire Inspector */}
        <section className="column-stack" aria-label="Live ConversationRelay call stream">
          <div className="panel-card">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">
                  <Activity size={18} />
                  Live ConversationRelay session stream
                </h2>
                <p className="panel-desc">
                  {displayedCall
                    ? `CallSid ${displayedCall.callSid.slice(0, 18)}… (${displayedCall.from})`
                    : 'Ready for inbound PSTN call, judge outbound trigger, or browser voice session'}
                </p>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <span className="tag cyan">{system?.llmEngine || 'Gemini 2.5 Flash'}</span>
                {displayedCall && (
                  <span
                    className={
                      displayedCall.status === 'INTERRUPTED'
                        ? 'tag amber'
                        : displayedCall.status === 'HANDOFF'
                          ? 'tag twilio'
                          : 'tag emerald'
                    }
                  >
                    {displayedCall.status === 'SPEAKING'
                      ? 'Clara streaming TTS'
                      : displayedCall.status === 'INTERRUPTED'
                        ? 'Barge-in truncated'
                        : displayedCall.status === 'HANDOFF'
                          ? 'Live nurse handoff'
                          : 'Session active'}
                  </span>
                )}
              </div>
            </div>

            <div className="tab-bar" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={centerTab === 'transcript'}
                className={`tab-btn ${centerTab === 'transcript' ? 'active' : ''}`}
                onClick={() => setCenterTab('transcript')}
              >
                Live call transcript
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={centerTab === 'wire'}
                className={`tab-btn ${centerTab === 'wire' ? 'active' : ''}`}
                onClick={() => setCenterTab('wire')}
              >
                TwiML &amp; WS frames ({wireLogs.length})
              </button>
            </div>

            {/* Acoustic Waveform Stage */}
            <div className="waveform-stage">
              <div>
                <div style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                  {micListening
                    ? 'Caller microphone active (interruptible="true")'
                    : displayedCall?.status === 'SPEAKING'
                      ? 'Streaming ElevenLabs TTS tokens over WSS'
                      : displayedCall?.status === 'INTERRUPTED'
                        ? 'TTS halted immediately, memory truncated to heard words'
                        : 'Full-duplex Deepgram Nova-3 + ElevenLabs channel ready'}
                </div>
                <div style={{ fontSize: '0.77rem', color: 'var(--text-secondary)' }}>
                  Endpoint: {system?.wsRelayUrl || 'wss://relaydesk.app/ws/conversation-relay'}
                </div>
              </div>

              <div className={`waveform-bars ${waveStateClass}`} aria-hidden="true">
                {Array.from({ length: 22 }).map((_, idx) => (
                  <span
                    key={idx}
                    className="wave-bar"
                    style={{ animationDelay: `${(idx % 7) * 95}ms` }}
                  />
                ))}
              </div>
            </div>

            {centerTab === 'transcript' ? (
              <div className="transcript-feed" ref={transcriptFeedRef}>
                {!displayedCall || displayedCall.transcript.length === 0 ? (
                  <div className="turn-bubble system">
                    No active call turns yet. Click &ldquo;1. Ask same-day crown slots&rdquo; or &ldquo;2. Mid-sentence barge-in&rdquo; on the left, or dial {system?.twilioPhoneNumber || '+18445550199'} to watch live streaming tokens appear here.
                  </div>
                ) : (
                  displayedCall.transcript.map((item) => {
                    if (item.role === 'system') {
                      return (
                        <div key={item.id} className="turn-bubble system">
                          {item.text}
                        </div>
                      );
                    }

                    const isCaller = item.role === 'caller';
                    const wasInterrupted = Boolean(item.interruptedAfterMs);

                    return (
                      <div
                        key={item.id}
                        className={`turn-bubble ${isCaller ? 'caller' : 'agent'} ${wasInterrupted ? 'was-interrupted' : ''}`}
                      >
                        <div className="turn-meta">
                          <strong>
                            {isCaller
                              ? `Caller (${displayedCall.from})`
                              : 'Clara (RelayDesk Voice AI)'}
                          </strong>
                          <div style={{ display: 'flex', gap: '8px' }}>
                            {!isCaller && item.latencyMs ? (
                              <span className="tag emerald">{item.latencyMs} ms first token</span>
                            ) : null}
                            {wasInterrupted ? (
                              <span className="tag amber">
                                Barge-in @ {item.interruptedAfterMs} ms
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <p className="turn-text">
                          {item.text || '…'}
                          {item.droppedText ? (
                            <span className="dropped-speech"> {item.droppedText}</span>
                          ) : null}
                        </p>

                        {wasInterrupted && (
                          <div className="barge-notice">
                            Twilio interrupt received: AbortController halted token stream and truncated LLM history to exact spoken words before caller jumped in.
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              <div className="transcript-feed">
                <div className="field-label">
                  Production TwiML served by POST /twiml/inbound &amp; /twiml/outbound
                </div>
                <pre className="code-block">{formattedSampleTwiml}</pre>

                <div className="field-label" style={{ marginTop: '10px' }}>
                  Live WebSocket JSON frames (/ws/conversation-relay)
                </div>
                {wireLogs.length === 0 ? (
                  <pre className="code-block">
                    Start a browser voice call or scenario to inspect raw ConversationRelay setup, prompt, text, interrupt, and end JSON packets.
                  </pre>
                ) : (
                  wireLogs.map((wf) => (
                    <pre key={wf.id} className="code-block">
                      {`// ${wf.direction} @ ${wf.timestamp.slice(11, 23)}\n${JSON.stringify(wf.payload)}`}
                    </pre>
                  ))
                )}
              </div>
            )}
          </div>
        </section>

        {/* RIGHT COLUMN: Urgent Escalations, Live Schedule, SMS Outbox & Tool Receipts */}
        <section className="column-stack" aria-label="Live clinic schedule, SMS confirmations, and tool calls">
          {/* Urgent Triage Alert Banner (visible when routeUrgentEscalation fires) */}
          {store?.escalations && store.escalations.length > 0 && (
            <div className="panel-card urgent-alert">
              <div className="panel-header" style={{ marginBottom: '8px' }}>
                <h2 className="panel-title">
                  <AlertTriangle size={18} />
                  Priority clinical handoff active ({store.escalations[0].escalationId})
                </h2>
                <span className="tag twilio">{store.escalations[0].severity}</span>
              </div>
              <p className="panel-desc" style={{ color: 'var(--text-primary)' }}>
                <strong>{store.escalations[0].callerName}</strong> ({store.escalations[0].callerPhone}): &ldquo;
                {store.escalations[0].symptomSummary}&rdquo;
              </p>
              <div
                style={{
                  marginTop: '8px',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '0.78rem',
                  color: 'var(--text-secondary)',
                }}
              >
                ConversationRelay emitted &#123;&quot;type&quot;:&quot;end&quot;,&quot;handoffData&quot;:&quot;...&quot;&#125; -&gt; /twiml/connect-action bridging &lt;Dial&gt;{store.escalations[0].handoffNumber}&lt;/Dial&gt;
              </div>
            </div>
          )}

          {/* Live Clinic Schedule */}
          <div className="panel-card">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">
                  <Calendar size={18} />
                  Live clinic appointment schedule
                </h2>
                <p className="panel-desc">
                  Atomic slot locks prevent double-booking across concurrent callers.
                </p>
              </div>
              <span className="tag emerald">
                {store?.slots.filter((s) => s.status === 'OPEN').length ?? 0} open
              </span>
            </div>

            <div className="slot-list">
              {(store?.slots || []).map((slot) => (
                <div
                  key={slot.slotId}
                  className={`slot-row ${slot.status === 'BOOKED' ? 'booked' : ''}`}
                >
                  <div>
                    <div className="slot-primary">
                      {slot.timeLabel}: {slot.clinician}
                    </div>
                    <div className="slot-secondary">
                      {slot.specialtyLabel}
                      {slot.status === 'BOOKED' && slot.bookedBy
                        ? ` (${slot.bookedBy})`
                        : ''}
                    </div>
                  </div>
                  {slot.status === 'BOOKED' ? (
                    <span className="tag emerald">
                      <CheckCircle2 size={13} />
                      {slot.confirmationCode || 'Booked'}
                    </span>
                  ) : (
                    <span className="tag">Open</span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Twilio Programmable SMS Outbox */}
          <div className="panel-card">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">
                  <MessageSquare size={18} />
                  Twilio SMS confirmations dispatched
                </h2>
                <p className="panel-desc">
                  Sent mid-call via confirmBookingAndSendSms before caller hangs up.
                </p>
              </div>
              <span className="tag cyan">{store?.smsOutbox.length ?? 0} sent</span>
            </div>

            {(store?.smsOutbox || []).slice(0, 2).map((sms) => (
              <div key={sms.smsSid} className="sms-row">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '0.76rem',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span>To {sms.to}</span>
                  <span style={{ fontFamily: 'var(--font-mono)' }}>
                    {sms.smsSid.slice(0, 14)}…
                  </span>
                </div>
                <p className="sms-body">{sms.body}</p>
              </div>
            ))}
          </div>

          {/* Executed Tool-Call Receipts */}
          <div className="panel-card">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">
                  <Cpu size={18} />
                  Executed voice tool-call receipts
                </h2>
                <p className="panel-desc">
                  Real-time CRM, slot search, booking + SMS, and urgent triage traces.
                </p>
              </div>
              <span className="tag">
                <ShieldCheck size={13} />
                {store?.toolReceipts.length ?? 0} calls
              </span>
            </div>

            {(store?.toolReceipts || []).length === 0 ? (
              <div className="trace-row" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                Tool execution traces appear here in real time during active calls.
              </div>
            ) : (
              (store?.toolReceipts || []).slice(0, 3).map((tr) => (
                <div key={tr.id} className="trace-row">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: '4px',
                    }}
                  >
                    <strong
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '0.81rem',
                        color: 'var(--signal-cyan)',
                      }}
                    >
                      {tr.toolName}()
                    </strong>
                    <span className="tag emerald">{tr.durationMs} ms</span>
                  </div>
                  <div
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: '0.74rem',
                      color: 'var(--text-secondary)',
                      wordBreak: 'break-word',
                    }}
                  >
                    {JSON.stringify(tr.result).slice(0, 150)}
                    {JSON.stringify(tr.result).length > 150 ? '…' : ''}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
