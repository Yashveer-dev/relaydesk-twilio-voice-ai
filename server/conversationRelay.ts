import { IncomingMessage } from 'node:http';
import { WebSocket } from 'ws';
import twilio from 'twilio';
import { AppConfig } from './config.js';
import { RelayDeskStore, normalizePhone } from './store.js';
import { HandoffDirective, RelayDeskToolkit } from './tools.js';
import { AgentSessionMemory, RelayDeskBrain } from './brain.js';

export interface TwilioSetupMessage {
  type: 'setup';
  sessionId: string;
  accountSid?: string;
  parentCallSid?: string;
  callSid: string;
  from: string;
  to: string;
  forwardedFrom?: string;
  callType?: string;
  callerName?: string;
  direction?: string;
  callStatus?: string;
  connectionType?: 'initial' | 'reconnect';
  reconnectAttempt?: number;
  customParameters?: Record<string, string>;
}

export interface TwilioPromptMessage {
  type: 'prompt';
  voicePrompt: string;
  lang?: string;
  last?: boolean;
  turnState?: 'start' | 'interim' | 'end';
}

export interface TwilioInterruptMessage {
  type: 'interrupt';
  utteranceUntilInterrupt: string;
  durationUntilInterruptMs: number;
}

export interface TwilioDtmfMessage {
  type: 'dtmf';
  digit: string;
}

export interface TwilioInfoMessage {
  type: 'info';
  name?: string;
  value?: unknown;
}

export interface TwilioErrorMessage {
  type: 'error';
  description: string;
}

export type TwilioInboundWsMessage =
  | TwilioSetupMessage
  | TwilioPromptMessage
  | TwilioInterruptMessage
  | TwilioDtmfMessage
  | TwilioInfoMessage
  | TwilioErrorMessage;

/**
 * Strict outbound messages allowed by Twilio ConversationRelay WebSocket contract.
 * Never attach unknown properties — Twilio rejects unknown fields with Error 64107.
 */
export type TwilioOutboundWsMessage =
  | {
      type: 'text';
      token: string;
      last: boolean;
      interruptible?: boolean;
      preemptible?: boolean;
      lang?: string;
    }
  | {
      type: 'end';
      handoffData?: string;
    }
  | {
      type: 'hints';
      hints: string;
    };

export interface ActiveCallView {
  callSid: string;
  sessionId: string;
  from: string;
  to: string;
  direction: string;
  status: 'ACTIVE' | 'SPEAKING' | 'INTERRUPTED' | 'HANDOFF' | 'ENDED';
  startedAt: string;
  lastLatencyMs: number;
  turnCount: number;
  interruptCount: number;
  transcript: Array<{
    id: string;
    role: 'caller' | 'agent' | 'system';
    text: string;
    droppedText?: string;
    interruptedAfterMs?: number;
    latencyMs?: number;
    timestamp: string;
  }>;
}

export class ConversationRelayHub {
  private config: AppConfig;
  private store: RelayDeskStore;
  private toolkit: RelayDeskToolkit;
  private brain: RelayDeskBrain;
  private dashboardClients: Set<WebSocket> = new Set();
  private sessionMemories: Map<string, AgentSessionMemory> = new Map();
  private activeCallViews: Map<string, ActiveCallView> = new Map();

  constructor(config: AppConfig, store: RelayDeskStore) {
    this.config = config;
    this.store = store;
    this.toolkit = new RelayDeskToolkit(config, store);
    this.brain = new RelayDeskBrain(config, this.toolkit);
  }

  public validateTwilioWsUpgrade(req: IncomingMessage): boolean {
    if (!this.config.twilioValidateSignature) {
      return true;
    }
    const signature = req.headers['x-twilio-signature'];
    if (typeof signature !== 'string' || !this.config.twilioAuthToken) {
      return false;
    }
    const wsUrl = `${this.config.publicBaseUrl.replace(/^http/, 'ws')}${req.url || '/ws/conversation-relay'}`;
    return twilio.validateRequest(this.config.twilioAuthToken, signature, wsUrl, {});
  }

  public registerDashboardClient(ws: WebSocket): void {
    this.dashboardClients.add(ws);
    this.sendToDashboardClient(ws, {
      type: 'snapshot',
      store: this.store.getSnapshot(),
      activeCalls: Array.from(this.activeCallViews.values()),
    });

    ws.on('close', () => {
      this.dashboardClients.delete(ws);
    });
  }

  public broadcastDashboard(payload: Record<string, unknown>): void {
    const encoded = JSON.stringify(payload);
    for (const client of this.dashboardClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(encoded);
      }
    }
  }

  private sendToDashboardClient(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  public getActiveCalls(): ActiveCallView[] {
    return Array.from(this.activeCallViews.values());
  }

  private sendTwilioMessage(ws: WebSocket, msg: TwilioOutboundWsMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  public handleConversationRelayConnection(ws: WebSocket): void {
    let callSid = `CA-LOCAL-${Date.now()}`;
    let sessionId = `VX-LOCAL-${Date.now()}`;
    let callerPhone = '+14155550142';
    let activeAbort: AbortController | null = null;
    let currentStreamingUtterance = '';
    let currentAgentTurnId = '';

    const ensureSession = (incomingCallSid: string, rawFrom: string): AgentSessionMemory => {
      const normalized = normalizePhone(rawFrom);
      const existing = this.sessionMemories.get(incomingCallSid);
      if (existing) {
        return existing;
      }
      const created: AgentSessionMemory = {
        callSid: incomingCallSid,
        callerPhone: normalized,
        callerLookupDone: false,
        lastOfferedSlots: [],
        wasJustInterrupted: false,
        messages: [],
      };
      this.sessionMemories.set(incomingCallSid, created);
      return created;
    };

    const processCallerTurn = async (promptText: string, lang = 'en-US') => {
      const trimmed = (promptText || '').trim();
      if (!trimmed) return;

      // Cancel any previous in-flight generation before starting a new turn
      if (activeAbort) {
        activeAbort.abort();
      }
      const turnAbort = new AbortController();
      activeAbort = turnAbort;

      const session = ensureSession(callSid, callerPhone);
      const callView = this.activeCallViews.get(callSid);
      const nowIso = new Date().toISOString();

      session.messages.push({
        role: 'caller',
        text: trimmed,
        timestamp: nowIso,
      });

      if (callView) {
        callView.turnCount += 1;
        callView.status = 'SPEAKING';
        callView.transcript.push({
          id: `turn-c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'caller',
          text: trimmed,
          timestamp: nowIso,
        });
      }

      this.broadcastDashboard({
        type: 'caller_turn',
        callSid,
        text: trimmed,
        lang,
        timestamp: nowIso,
        activeCalls: this.getActiveCalls(),
      });

      const turnStartedAt = performance.now();
      let firstTokenRecorded = false;
      let firstTokenLatencyMs = 0;
      let pendingHandoff: HandoffDirective | null = null;
      currentStreamingUtterance = '';
      currentAgentTurnId = `turn-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      if (callView) {
        callView.transcript.push({
          id: currentAgentTurnId,
          role: 'agent',
          text: '',
          timestamp: new Date().toISOString(),
        });
      }

      await this.brain.generateReplyStream({
        session,
        userPrompt: trimmed,
        signal: turnAbort.signal,
        toolCtx: {
          callSid,
          callerPhone: session.callerPhone,
          onToolExecuted: (receipt) => {
            this.broadcastDashboard({
              type: 'tool_executed',
              callSid,
              receipt,
              store: this.store.getSnapshot(),
            });
          },
          onHandoffRequested: (directive) => {
            pendingHandoff = directive;
          },
        },
        onToken: (token, isLast) => {
          if (turnAbort.signal.aborted) return;

          if (!firstTokenRecorded) {
            firstTokenRecorded = true;
            firstTokenLatencyMs = Math.max(12, Math.round(performance.now() - turnStartedAt));
            this.store.recordTurnLatency(firstTokenLatencyMs);
            if (callView) {
              callView.lastLatencyMs = firstTokenLatencyMs;
            }
          }

          currentStreamingUtterance += token;

          // Update live agent bubble on operator console
          if (callView) {
            const entry = callView.transcript.find((t) => t.id === currentAgentTurnId);
            if (entry) {
              entry.text = currentStreamingUtterance;
              entry.latencyMs = firstTokenLatencyMs;
            }
            if (isLast) {
              callView.status = pendingHandoff ? 'HANDOFF' : 'ACTIVE';
            }
          }

          // Strictly formatted Twilio ConversationRelay text token packet
          this.sendTwilioMessage(ws, {
            type: 'text',
            token,
            last: isLast,
            interruptible: true,
            preemptible: false,
          });

          this.broadcastDashboard({
            type: 'agent_token',
            callSid,
            turnId: currentAgentTurnId,
            token,
            last: isLast,
            accumulatedText: currentStreamingUtterance,
            firstTokenLatencyMs,
            activeCalls: this.getActiveCalls(),
            store: isLast ? this.store.getSnapshot() : undefined,
          });
        },
      });

      if (!turnAbort.signal.aborted && currentStreamingUtterance.trim()) {
        session.messages.push({
          role: 'agent',
          text: currentStreamingUtterance.trim(),
          timestamp: new Date().toISOString(),
        });
      }

      if (!turnAbort.signal.aborted && pendingHandoff) {
        const handoffJson = JSON.stringify(pendingHandoff);
        this.sendTwilioMessage(ws, {
          type: 'end',
          handoffData: handoffJson,
        });

        if (callView) {
          callView.status = 'HANDOFF';
          callView.transcript.push({
            id: `sys-handoff-${Date.now()}`,
            role: 'system',
            text: `ConversationRelay END -> Handoff to ${(pendingHandoff as HandoffDirective).targetDepartment} (${(pendingHandoff as HandoffDirective).handoffNumber})`,
            timestamp: new Date().toISOString(),
          });
        }

        this.broadcastDashboard({
          type: 'call_handoff',
          callSid,
          handoffData: pendingHandoff,
          activeCalls: this.getActiveCalls(),
          store: this.store.getSnapshot(),
        });
      }
    };

    ws.on('message', async (rawBuffer) => {
      let msg: TwilioInboundWsMessage;
      try {
        msg = JSON.parse(rawBuffer.toString()) as TwilioInboundWsMessage;
      } catch {
        return;
      }

      if (msg.type === 'setup') {
        callSid = msg.callSid || callSid;
        sessionId = msg.sessionId || sessionId;
        callerPhone = normalizePhone(
          msg.customParameters?.callerPhone || msg.from || '+14155550142'
        );
        const isReconnect = msg.connectionType === 'reconnect';

        ensureSession(callSid, callerPhone);
        if (!isReconnect) {
          this.store.recordCallStarted();
        }

        const existingView = this.activeCallViews.get(callSid);
        const view: ActiveCallView = existingView || {
          callSid,
          sessionId,
          from: callerPhone,
          to: msg.to || this.config.twilioPhoneNumber,
          direction: msg.customParameters?.dispatchDirection || msg.direction || 'inbound',
          status: 'ACTIVE',
          startedAt: new Date().toISOString(),
          lastLatencyMs: 0,
          turnCount: 0,
          interruptCount: 0,
          transcript: [
            {
              id: `sys-setup-${Date.now()}`,
              role: 'system',
              text: isReconnect
                ? `ConversationRelay session reconnected (${sessionId})`
                : `ConversationRelay WebSocket established (${sessionId}) · ElevenLabs TTS + Deepgram Nova-3 STT`,
              timestamp: new Date().toISOString(),
            },
          ],
        };
        view.status = 'ACTIVE';
        this.activeCallViews.set(callSid, view);

        this.broadcastDashboard({
          type: 'call_setup',
          callSid,
          sessionId,
          from: callerPhone,
          to: view.to,
          direction: view.direction,
          connectionType: msg.connectionType || 'initial',
          activeCalls: this.getActiveCalls(),
          store: this.store.getSnapshot(),
        });
        return;
      }

      if (msg.type === 'prompt') {
        if (msg.last === false) {
          this.broadcastDashboard({
            type: 'caller_partial',
            callSid,
            text: msg.voicePrompt || '',
            turnState: msg.turnState || 'interim',
          });
          return;
        }
        await processCallerTurn(msg.voicePrompt, msg.lang || 'en-US');
        return;
      }

      if (msg.type === 'interrupt') {
        // 1. Immediately halt any active token streaming
        if (activeAbort) {
          activeAbort.abort();
          activeAbort = null;
        }

        this.store.recordInterrupt();
        const heardText = (msg.utteranceUntilInterrupt || '').trim();
        const fullAttempted = currentStreamingUtterance.trim();
        const droppedText =
          heardText && fullAttempted.startsWith(heardText)
            ? fullAttempted.slice(heardText.length).trim()
            : fullAttempted !== heardText
              ? fullAttempted
              : '';

        const session = ensureSession(callSid, callerPhone);
        session.wasJustInterrupted = true;
        session.lastInterruptedUtterance = heardText;

        // Truncate or record exact heard utterance in LLM memory so context matches caller reality
        const truncatedHistoryEntry = heardText
          ? `${heardText} [interrupted by caller]`
          : '[interrupted by caller]';

        const lastMsg = session.messages[session.messages.length - 1];
        if (lastMsg && lastMsg.role === 'agent') {
          lastMsg.text = truncatedHistoryEntry;
          lastMsg.interrupted = true;
        } else {
          session.messages.push({
            role: 'agent',
            text: truncatedHistoryEntry,
            interrupted: true,
            timestamp: new Date().toISOString(),
          });
        }

        const callView = this.activeCallViews.get(callSid);
        if (callView) {
          callView.status = 'INTERRUPTED';
          callView.interruptCount += 1;
          const activeEntry = currentAgentTurnId
            ? callView.transcript.find((t) => t.id === currentAgentTurnId)
            : [...callView.transcript].reverse().find((t) => t.role === 'agent');
          if (activeEntry) {
            activeEntry.text = heardText || activeEntry.text;
            activeEntry.droppedText = droppedText || 'remaining TTS playback cancelled';
            activeEntry.interruptedAfterMs = msg.durationUntilInterruptMs;
          }
        }

        this.broadcastDashboard({
          type: 'barge_in',
          callSid,
          utteranceUntilInterrupt: heardText,
          unspokenDroppedText: droppedText,
          durationUntilInterruptMs: msg.durationUntilInterruptMs,
          activeCalls: this.getActiveCalls(),
          store: this.store.getSnapshot(),
        });
        return;
      }

      if (msg.type === 'dtmf') {
        this.broadcastDashboard({
          type: 'dtmf_received',
          callSid,
          digit: msg.digit,
        });

        if (msg.digit === '0') {
          await processCallerTurn(
            'Keypad 0 pressed: urgent escalation to live on-call triage nurse immediately.'
          );
        } else if (msg.digit === '1') {
          await processCallerTurn('Keypad 1 pressed: confirm and book the first offered slot.');
        }
        return;
      }

      if (msg.type === 'error' || msg.type === 'info') {
        this.broadcastDashboard({
          type: 'protocol_event',
          callSid,
          event: msg,
        });
      }
    });

    ws.on('close', () => {
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
      const view = this.activeCallViews.get(callSid);
      if (view && view.status !== 'HANDOFF') {
        view.status = 'ENDED';
      }
      this.broadcastDashboard({
        type: 'call_closed',
        callSid,
        activeCalls: this.getActiveCalls(),
      });
    });
  }
}
