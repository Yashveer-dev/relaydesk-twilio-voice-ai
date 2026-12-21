import { GoogleGenAI, Type, FunctionDeclaration, Content } from '@google/genai';
import { AppConfig, hasLiveGeminiKey } from './config.js';
import { CallerProfile, AppointmentSlot } from './store.js';
import { RelayDeskToolkit, ToolExecutionContext } from './tools.js';

export interface ConversationMessage {
  role: 'caller' | 'agent';
  text: string;
  interrupted?: boolean;
  timestamp: string;
}

export interface AgentSessionMemory {
  callSid: string;
  callerPhone: string;
  callerProfile?: CallerProfile;
  callerLookupDone: boolean;
  lastOfferedSlots: Array<{
    slotId: string;
    timeLabel: string;
    clinician: string;
    specialtyLabel: string;
  }>;
  lastBookedCode?: string;
  wasJustInterrupted: boolean;
  lastInterruptedUtterance?: string;
  messages: ConversationMessage[];
}

const VOICE_SYSTEM_INSTRUCTION = `You are Clara, the live Voice AI dispatcher for Northstar Dental & Urgent Care Clinic, running over Twilio ConversationRelay.
Rules for spoken voice excellence:
1. Keep every response concise and natural for spoken telephony: 1 to 2 short sentences (15 to 30 words max).
2. NEVER output markdown bullets, asterisks, numbered lists, emojis, or raw database IDs like SLOT-101. Speak times naturally like "Today at 2:30 PM".
3. On a caller's first turn, call lookupCallerHistory so you can greet returning patients by first name and respect their preferred clinician.
4. Before offering times, ALWAYS call findOpenAppointmentSlots so you never hallucinate availability. Offer at most 2 clear options at a time.
5. If the conversation history shows your previous utterance ended with "[interrupted by caller]", acknowledge their barge-in smoothly ("Got it —", "Sure thing —") and pivot immediately without repeating what you already said.
6. When the caller selects or confirms a time, call confirmBookingAndSendSms and read back the clinician, time, and confirmation code clearly.
7. If the caller describes red-flag urgent symptoms (chest pain, trouble breathing, heavy uncontrolled bleeding, severe post-op fever, fainting) or asks for a live nurse/human immediately, call routeUrgentEscalation right away and reassure them that you are bridging the on-call triage nurse now.`;

const GEMINI_TOOLS: FunctionDeclaration[] = [
  {
    name: 'lookupCallerHistory',
    description:
      'Look up returning patient profile, preferred clinician, allergies, and recent visit notes by caller phone number.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        phone: {
          type: Type.STRING,
          description: 'Caller E.164 phone number (optional; defaults to active caller ID).',
        },
      },
    },
  },
  {
    name: 'findOpenAppointmentSlots',
    description:
      'Query live clinic schedule for open appointment slots filtered by specialty, day, and time of day.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        specialty: {
          type: Type.STRING,
          description: 'dental, urgent-care, or general',
        },
        dayPreference: {
          type: Type.STRING,
          description: 'today or tomorrow',
        },
        timePreference: {
          type: Type.STRING,
          description: 'morning or afternoon',
        },
      },
    },
  },
  {
    name: 'confirmBookingAndSendSms',
    description:
      'Atomically book an open appointment slot and send an instant Twilio SMS confirmation with confirmation code.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        slotId: {
          type: Type.STRING,
          description: 'Exact slotId from findOpenAppointmentSlots, such as SLOT-101 or SLOT-102.',
        },
        callerName: {
          type: Type.STRING,
          description: 'Caller full name.',
        },
        reason: {
          type: Type.STRING,
          description: 'Brief clinical or service reason for the appointment.',
        },
      },
      required: ['slotId'],
    },
  },
  {
    name: 'routeUrgentEscalation',
    description:
      'Trigger immediate priority clinical escalation and live telephone handoff to the on-call triage nurse.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        severity: {
          type: Type.STRING,
          description: 'CRITICAL or HIGH',
        },
        symptomSummary: {
          type: Type.STRING,
          description: 'Summary of urgent symptoms or reason for live nurse transfer.',
        },
        targetDepartment: {
          type: Type.STRING,
          description: 'Target department, e.g., On-Call Triage Nurse Desk',
        },
      },
      required: ['symptomSummary'],
    },
  },
];

function splitIntoSpeechTokens(text: string): string[] {
  // Split while preserving exact spacing between words, as required by Twilio ConversationRelay docs:
  // "Don't trim LLM tokens; the tokens should have appropriate spaces between them."
  const words = text.trim().split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 2) {
    const pair = words.slice(i, i + 2).join(' ');
    const suffix = i + 2 < words.length ? ' ' : '';
    chunks.push(pair + suffix);
  }
  return chunks.length > 0 ? chunks : [text];
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal.aborted);
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class RelayDeskBrain {
  private config: AppConfig;
  private toolkit: RelayDeskToolkit;

  constructor(config: AppConfig, toolkit: RelayDeskToolkit) {
    this.config = config;
    this.toolkit = toolkit;
  }

  public async generateReplyStream(params: {
    session: AgentSessionMemory;
    userPrompt: string;
    toolCtx: ToolExecutionContext;
    signal: AbortSignal;
    onToken: (token: string, isLast: boolean) => void;
  }): Promise<{ fullSpokenText: string; provider: 'gemini-2.5-flash' | 'deterministic-clinical' }> {
    const { session, userPrompt, toolCtx, signal, onToken } = params;
    const interruptedPriorTurn = session.wasJustInterrupted;
    session.wasJustInterrupted = false;

    if (hasLiveGeminiKey(this.config)) {
      try {
        const text = await this.runGeminiTurn(session, userPrompt, toolCtx, signal);
        if (signal.aborted) {
          return { fullSpokenText: '', provider: 'gemini-2.5-flash' };
        }
        const streamed = await this.streamTokensOut(text, signal, onToken);
        return { fullSpokenText: streamed, provider: 'gemini-2.5-flash' };
      } catch {
        // Gracefully fall back to deterministic clinical engine on API/network hiccup
      }
    }

    const replyText = await this.runDeterministicTurn(
      session,
      userPrompt,
      toolCtx,
      signal,
      interruptedPriorTurn
    );
    if (signal.aborted) {
      return { fullSpokenText: '', provider: 'deterministic-clinical' };
    }
    const streamed = await this.streamTokensOut(replyText, signal, onToken);
    return { fullSpokenText: streamed, provider: 'deterministic-clinical' };
  }

  private async streamTokensOut(
    fullText: string,
    signal: AbortSignal,
    onToken: (token: string, isLast: boolean) => void
  ): Promise<string> {
    const tokens = splitIntoSpeechTokens(fullText);
    let emitted = '';

    for (let i = 0; i < tokens.length; i++) {
      if (signal.aborted) {
        return emitted;
      }
      const token = tokens[i];
      const isLast = i === tokens.length - 1;
      emitted += token;
      onToken(token, isLast);
      if (!isLast && this.config.tokenStreamDelayMs > 0) {
        const ok = await sleepAbortable(this.config.tokenStreamDelayMs, signal);
        if (!ok) return emitted;
      }
    }

    return emitted;
  }

  private async executeNamedTool(
    name: string,
    args: Record<string, unknown>,
    session: AgentSessionMemory,
    toolCtx: ToolExecutionContext
  ): Promise<Record<string, unknown>> {
    if (name === 'lookupCallerHistory') {
      const res = await this.toolkit.lookupCallerHistory(
        { phone: (args.phone as string) || session.callerPhone },
        toolCtx
      );
      session.callerLookupDone = true;
      session.callerProfile = {
        phone: String(res.phone || session.callerPhone),
        name: String(res.callerName || 'Caller'),
        isReturning: Boolean(res.found),
        lastVisit: String(res.lastVisit || ''),
        preferredClinician: String(res.preferredClinician || ''),
        clinicalNotes: String(res.clinicalNotes || ''),
        insurancePlan: String(res.insurancePlan || ''),
      };
      return res;
    }

    if (name === 'findOpenAppointmentSlots') {
      const res = await this.toolkit.findOpenAppointmentSlots(
        {
          specialty: args.specialty as string | undefined,
          dayPreference: args.dayPreference as string | undefined,
          timePreference: args.timePreference as string | undefined,
        },
        toolCtx
      );
      if (Array.isArray(res.slots)) {
        session.lastOfferedSlots = res.slots as AgentSessionMemory['lastOfferedSlots'];
      }
      return res;
    }

    if (name === 'confirmBookingAndSendSms') {
      const res = await this.toolkit.confirmBookingAndSendSms(
        {
          slotId: String(args.slotId || ''),
          callerPhone: session.callerPhone,
          callerName:
            (args.callerName as string | undefined) || session.callerProfile?.name,
          reason: args.reason as string | undefined,
        },
        toolCtx
      );
      if (res.ok && res.confirmationCode) {
        session.lastBookedCode = String(res.confirmationCode);
      }
      return res;
    }

    if (name === 'routeUrgentEscalation') {
      return this.toolkit.routeUrgentEscalation(
        {
          severity: (args.severity as 'CRITICAL' | 'HIGH') || 'CRITICAL',
          symptomSummary: String(args.symptomSummary || 'Urgent clinical handoff'),
          targetDepartment: args.targetDepartment as string | undefined,
          callerName: session.callerProfile?.name,
        },
        toolCtx
      );
    }

    return { error: `Unknown tool ${name}` };
  }

  private async runGeminiTurn(
    session: AgentSessionMemory,
    userPrompt: string,
    toolCtx: ToolExecutionContext,
    signal: AbortSignal
  ): Promise<string> {
    const ai = new GoogleGenAI({ apiKey: this.config.geminiApiKey });

    const contents: Content[] = session.messages.slice(-10).map((m) => ({
      role: m.role === 'caller' ? 'user' : 'model',
      parts: [{ text: m.text }],
    }));

    contents.push({
      role: 'user',
      parts: [{ text: userPrompt }],
    });

    for (let step = 0; step < 4; step++) {
      if (signal.aborted) return '';

      const response = await ai.models.generateContent({
        model: this.config.geminiModel,
        contents,
        config: {
          systemInstruction: `${VOICE_SYSTEM_INSTRUCTION}\nActive Caller Phone: ${session.callerPhone}`,
          tools: [{ functionDeclarations: GEMINI_TOOLS }],
          temperature: 0.25,
        },
      });

      const functionCalls = response.functionCalls;
      if (functionCalls && functionCalls.length > 0) {
        const modelCandidateParts = response.candidates?.[0]?.content?.parts || [];
        contents.push({
          role: 'model',
          parts: modelCandidateParts,
        });

        const responseParts = [];
        for (const fc of functionCalls) {
          const toolResult = await this.executeNamedTool(
            fc.name || '',
            (fc.args || {}) as Record<string, unknown>,
            session,
            toolCtx
          );
          responseParts.push({
            functionResponse: {
              name: fc.name || '',
              response: toolResult,
            },
          });
        }

        contents.push({
          role: 'user',
          parts: responseParts,
        });
        continue;
      }

      const finalText = (response.text || '').replace(/[*#`]/g, '').trim();
      if (finalText) return finalText;
      break;
    }

    return this.runDeterministicTurn(session, userPrompt, toolCtx, signal);
  }

  private async runDeterministicTurn(
    session: AgentSessionMemory,
    userPrompt: string,
    toolCtx: ToolExecutionContext,
    signal: AbortSignal,
    interruptedPriorTurn = false
  ): Promise<string> {
    const lower = userPrompt.toLowerCase();

    // Ensure caller history is fetched once per call
    if (!session.callerLookupDone) {
      await this.executeNamedTool(
        'lookupCallerHistory',
        { phone: session.callerPhone },
        session,
        toolCtx
      );
    }
    if (signal.aborted) return '';

    const firstName =
      session.callerProfile?.isReturning && session.callerProfile.name
        ? session.callerProfile.name.split(' ')[0]
        : '';

    // 1. Urgent clinical red-flag or live human nurse handoff detection
    const urgentPattern =
      /(chest pain|can't breathe|cannot breathe|shortness of breath|trouble breathing|heavy bleeding|uncontrolled bleeding|bleeding badly|high fever|103|fainting|emergency nurse|on-call nurse|real person|human operator|transfer me|keypad 0|urgent escalation)/i;
    if (urgentPattern.test(lower)) {
      await this.executeNamedTool(
        'routeUrgentEscalation',
        {
          severity: 'CRITICAL',
          symptomSummary: userPrompt,
          targetDepartment: 'On-Call Triage Nurse Desk',
        },
        session,
        toolCtx
      );
      return `${firstName ? `${firstName}, ` : ''}I hear how urgent that is. Stay on the line — I am paging our on-call triage nurse and bridging your call right now.`;
    }

    // 2. Check if caller is selecting/confirming a specific slot (including mid-sentence barge-in pivot!)
    const wantsSlotSelection =
      /(2:30|two thirty|4:15|four fifteen|3:00|three o'clock|5:10|five ten|9:15|nine fifteen|11:00|eleven|3:30|three thirty|book it|confirm|take that|first one|second one|later one|earlier one|4 15|2 30|keypad 1)/i.test(
        lower
      );

    if (wantsSlotSelection) {
      const explicitClockMatch = [
        { pattern: /(4:15|4 15|four fifteen)/i, needle: '4:15' },
        { pattern: /(2:30|2 30|two thirty)/i, needle: '2:30' },
        { pattern: /(3:00|three o'clock)/i, needle: '3:00' },
        { pattern: /(5:10|five ten)/i, needle: '5:10' },
        { pattern: /(9:15|nine fifteen)/i, needle: '9:15' },
        { pattern: /(11:00|eleven)/i, needle: '11:00' },
        { pattern: /(3:30|three thirty)/i, needle: '3:30' },
      ].find((entry) => entry.pattern.test(lower));

      // Refresh candidate pool if empty or if caller pivoted back to a specific time not in lastOfferedSlots
      if (
        session.lastOfferedSlots.length === 0 ||
        (explicitClockMatch &&
          !session.lastOfferedSlots.some((s) =>
            s.timeLabel.includes(explicitClockMatch.needle)
          ))
      ) {
        const dayHint = lower.includes('today')
          ? 'today'
          : lower.includes('tomorrow')
            ? 'tomorrow'
            : '';
        await this.executeNamedTool(
          'findOpenAppointmentSlots',
          { dayPreference: dayHint },
          session,
          toolCtx
        );
      }

      const allCheckSlots =
        session.lastOfferedSlots.length > 0 ? session.lastOfferedSlots : [];
      let chosen = allCheckSlots[0];

      if (explicitClockMatch) {
        chosen =
          allCheckSlots.find((s) => s.timeLabel.includes(explicitClockMatch.needle)) ||
          chosen;
      } else if (/(later|second)/i.test(lower)) {
        chosen = allCheckSlots[1] || chosen;
      } else if (/(first|earlier)/i.test(lower)) {
        chosen = allCheckSlots[0] || chosen;
      }

      if (!chosen) {
        const fresh = await this.executeNamedTool(
          'findOpenAppointmentSlots',
          {},
          session,
          toolCtx
        );
        const slots = (fresh.slots || []) as AgentSessionMemory['lastOfferedSlots'];
        chosen = slots[0];
      }

      if (chosen) {
        const bookingRes = await this.executeNamedTool(
          'confirmBookingAndSendSms',
          {
            slotId: chosen.slotId,
            callerName: session.callerProfile?.name || 'Verified Caller',
            reason: userPrompt,
          },
          session,
          toolCtx
        );

        if (bookingRes.ok) {
          const prefix = interruptedPriorTurn
            ? 'Got it, pivoting right away. '
            : 'All set! ';
          return `${prefix}You're confirmed ${bookingRes.timeLabel} with ${bookingRes.clinician}, and I just texted code ${bookingRes.confirmationCode} to your phone. Anything else today?`;
        }

        // Slot was already taken -> offer next open options immediately
        const fallback = await this.executeNamedTool(
          'findOpenAppointmentSlots',
          {},
          session,
          toolCtx
        );
        const altSlots = (fallback.slots || []) as AgentSessionMemory['lastOfferedSlots'];
        if (altSlots.length > 0) {
          return `That slot just filled up, ${firstName || 'sorry about that'}. I still have ${altSlots[0].timeLabel} with ${altSlots[0].clinician} — want me to lock that in?`;
        }
      }
    }

    // 3. Caller is asking about availability, rescheduling, or describing non-emergency dental/medical need
    const specialty = /(tooth|crown|molar|dent|gum|filling|jaw)/i.test(lower)
      ? 'dental'
      : /(throat|cough|fever|ear|doctor|urgent|medical|sprain|rash)/i.test(lower)
        ? 'urgent-care'
        : '';
    const dayPreference = lower.includes('tomorrow')
      ? 'tomorrow'
      : lower.includes('today')
        ? 'today'
        : '';
    const timePreference = /(morning|early|am)/i.test(lower)
      ? 'morning'
      : /(afternoon|late|pm)/i.test(lower)
        ? 'afternoon'
        : '';

    if (
      specialty ||
      dayPreference ||
      timePreference ||
      /(appoint|slot|open|availab|book|visit|see|come in|resched|pain|ache|hurt|check)/i.test(
        lower
      )
    ) {
      const slotRes = await this.executeNamedTool(
        'findOpenAppointmentSlots',
        { specialty, dayPreference, timePreference },
        session,
        toolCtx
      );
      const slots = (slotRes.slots || []) as AgentSessionMemory['lastOfferedSlots'];

      if (slots.length === 0) {
        return `I don't see an open slot matching that exact filter, ${firstName || 'there'}. Would you like me to check tomorrow's openings or connect our front desk?`;
      }

      const bargePrefix = interruptedPriorTurn ? 'No problem — switching gears. ' : '';
      const greetingPrefix =
        !interruptedPriorTurn && firstName && session.messages.length <= 2
          ? `Hi ${firstName}, I see your chart note for ${session.callerProfile?.preferredClinician}. `
          : '';

      if (slots.length >= 2) {
        return `${bargePrefix}${greetingPrefix}I have ${slots[0].timeLabel} with ${slots[0].clinician}, or ${slots[1].timeLabel} if later is easier — which time works best for you?`;
      }
      return `${bargePrefix}${greetingPrefix}I have ${slots[0].timeLabel} open with ${slots[0].clinician}. Would you like me to book that and text your confirmation?`;
    }

    // 4. Polite wrap-up / thank you
    if (/(no thanks|that's all|nothing else|thank you|thanks|bye|good)/i.test(lower)) {
      return `You're very welcome${firstName ? `, ${firstName}` : ''}! Your confirmation text has our clinic address and one-tap reschedule link. Take care!`;
    }

    // 5. Default concise greeting & capability prompt
    return `Hi${firstName ? ` ${firstName}` : ''}! I can book same-day dental or urgent care visits, text your confirmation, or bridge our on-call nurse. How can I help today?`;
  }
}
